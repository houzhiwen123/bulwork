"""Budgeted Base two-way worker. Broadcast is available only on local Anvil."""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
import time

from .maker_ledger import MakerLedger
from .base_inventory import Market, plan_order, _address
from .local_anvil import require_loopback_rpc
from .rpc import HttpJsonRpcClient, RpcResponseError
from .settlement import inventory_mint_summary, inventory_redeem_summary


class BaseMaker:
    def __init__(self, rpc, manifest, inventory, limit_usdc, *, execute_local=False, state_path=None):
        if type(limit_usdc) is not int or not 0 < limit_usdc < 2**256:
            raise ValueError("positive raw USDC session limit required")
        self.rpc = rpc
        self.local = execute_local
        self.c = dict(manifest['contracts'])
        self.remaining = limit_usdc
        self.pending = None
        self.last = None
        c = self.c
        self.oracle = _address(c.get("underlyingOracle"))
        self.market = Market(manifest['chainId'], inventory, manifest['roles']['keeper'],
                             c['usdVault'], c['dexStrategy'], c['usd'], c['underlying'])
        if self.local:
            if not manifest['classification'].startswith("LOCAL-CLEANROOM") or not c.get("dexPool"):
                raise ValueError("local inventory manifest required")
            self._local_only()
        self.ledger = MakerLedger(state_path,self) if execute_local and state_path is not None else None

    def _local_only(self):
        require_loopback_rpc(self.rpc.url)
        call = self.rpc.request
        if (self.market.chain != 31337 or call('eth_chainId', []) != '0x7a69'
                or not call('web3_clientVersion', []).lower().startswith('anvil')):
            raise ValueError("local Anvil required")

    def tick(self):
        if self.ledger is None:
            return self._tick()
        self._local_only()
        with self.ledger.locked(self):
            if self.pending is not None:
                return self.ledger.resolve(self)
            return self._tick()

    def _price(self, tag):
        tx = {"to": self.oracle, "from": self.market.keeper, "data": "0x27c17194"}
        try:
            value = self.rpc.request("eth_call", [tx, tag])
        except RpcResponseError as exc:
            # InvalidPrice, legacy ZeroPrice, SequencerDown. Fail closed on unknown errors.
            if exc.revert_data in {"0x00bfc921", "0x4dfba023", "0x032b3d00"}:
                return 0
            raise
        if not isinstance(value, str) or not re.fullmatch(r"0x[0-9a-fA-F]{64}", value):
            raise ValueError("invalid BTC oracle response")
        return int(value, 16)

    def _tick(self):
        if self.pending is not None:
            raise RuntimeError("unresolved order, reconcile locally before restart")
        if not self.remaining:
            return {"status": "budget_exhausted"}
        m = self.market
        call = self.rpc.request
        if int(call("eth_chainId", []), 16) != m.chain:
            raise ValueError("unexpected network")
        head = call("eth_getBlockByNumber", ["latest", False])
        price = self._price(head["number"])
        if not price:
            return {"status": "deferred", "reason": "btc_price_unavailable"}
        try:
            plan = plan_order(self.rpc, m, limit_usdc=self.remaining)
        except RpcResponseError as exc:
            # An inactive session or fee limit is a temporary no-trade.
            # Only handle known simulation reverts before any submission.
            code = (exc.revert_data or "")[:10]
            if exc.revert_data in {"0x00bfc921", "0x4dfba023", "0x032b3d00"}:
                return {"status": "deferred", "reason": "btc_price_unavailable"}
            if code in {"0xf0b62b3b", "0x00219cf1"}:
                return {"status": "deferred", "reason": code}
            raise
        if plan is None:
            return {"status": "idle"}
        if plan["blockHash"] != head["hash"] or plan["blockNumber"] != head["number"]:
            return {"status": "deferred", "reason": "quote_moved"}
        if not self.local:
            return {"status": "preview", "plan": plan}
        self._local_only()
        if self.last is not None and plan["nonce"] != self.last + 1:
            raise ValueError("unexpected inventory nonce, rescan required")
        if not 0 < plan["budgetUsdc"] <= self.remaining:
            raise ValueError("session budget exceeded")
        tx = {'from': plan['sender'], 'to': plan['target'], 'data': plan['calldata'], 'gas': '0x989680'}
        quote_block = call("eth_getBlockByNumber", [plan["blockNumber"], False])
        if not quote_block or quote_block["hash"] != plan["blockHash"]:
            raise ValueError("quote block replaced before submission")
        tip = call("eth_getBlockByNumber", ["latest", False])
        current = self._price(tip["number"])
        if not current:
            return {"status": "deferred", "reason": "btc_price_unavailable"}
        if current != price or tip["hash"] != plan["blockHash"]:
            return {"status": "deferred", "reason": "quote_moved"}
        # Never repeat submission on an ambiguous transport or receipt failure.
        if self.ledger:
            self.ledger.prepare(plan,tx)
        self.pending = plan["nonce"]
        h = call('eth_sendTransaction', [tx])
        if self.ledger:
            self.ledger.submitted(h)
        receipt = call('eth_getTransactionReceipt', [h])
        if receipt is None:
            # The local browser harness disables automining. Mine the existing
            # transaction once, without re-sending it or advancing a public chain.
            call('evm_mine', [])
            receipt = call('eth_getTransactionReceipt', [h])
        if self.ledger:
            return self.ledger.resolve(self)
        if not receipt:
            raise RuntimeError("check pending local receipt before restart")
        block = call('eth_getBlockByNumber', [receipt['blockNumber'], False])
        return self._settle(plan,h,receipt,block['hash'])

    def _settle(self,plan,h,receipt,block_hash):
        m=self.market
        reverse = plan["direction"] == "redeem"
        summarize = inventory_redeem_summary if reverse else inventory_mint_summary
        result = summarize(receipt, self.c, m.inventory, h, block_hash,
                           venue=m.venue, pool=self.c["dexPool"])
        fields = ("nonce", "receivedUsdc", "underlyingSats") if reverse else (
            "grossUsdc", "returnedUsdc", "netUsdc", "underlyingSats")
        if any(result[k] != plan[k] for k in fields):
            raise ValueError("settlement differs from simulated plan")
        self.remaining -= plan["budgetUsdc"]
        self.last, self.pending = self.pending, None
        return {"status": "settled", "direction": plan["direction"], "nonce": self.last, "txHash": h,
                "remainingUsdc": self.remaining, "settlement": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("inventory")
    parser.add_argument("--limit-usdc-raw", type=int, required=True)
    parser.add_argument("--execute-local", action="store_true")
    parser.add_argument("--cycles", type=int, default=1)
    parser.add_argument("--interval", type=int, default=15)
    args = parser.parse_args()
    if args.cycles < 1 or args.interval < 1:
        parser.error("positive cycles and interval required")
    manifest = json.loads(args.manifest.read_text())
    # Stable path per manifest directory and inventory. Do not start a new
    # budget when the worker process is restarted or its flags change.
    if not re.fullmatch("0x[0-9a-fA-F]{40}",args.inventory):
        parser.error("invalid inventory address")
    state_path=args.manifest.resolve().parent / ".base-maker" / (args.inventory.lower()+".json")
    worker = BaseMaker(HttpJsonRpcClient(manifest['rpcUrl']), manifest, args.inventory,
                       args.limit_usdc_raw, execute_local=args.execute_local, state_path=state_path)
    for i in range(args.cycles):
        if i:
            time.sleep(args.interval)
        result = worker.tick()
        print(json.dumps(result, sort_keys=True), flush=True)
        if not worker.remaining:
            break


if __name__ == "__main__":
    main()
