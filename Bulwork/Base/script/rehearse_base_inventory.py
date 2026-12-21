"""Exercise the fixed authorized Base path on disposable local Anvil only."""
import json
import tempfile
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from keeper.base_inventory import Market, plan_mint, plan_order, plan_redeem, _encode
from keeper.local_anvil import require_loopback_rpc
from keeper.rpc import HttpJsonRpcClient, RpcResponseError
from keeper.base_maker import BaseMaker


def run(*, senior_sats=3_500_000, reverse_budget=None):
    manifest = json.loads(Path(os.environ['FRONTEND_DEPLOYMENT_MANIFEST']).read_text())
    address = os.environ['BASE_LOCAL_INVENTORY_ADDRESS']
    url = manifest['rpcUrl']
    require_loopback_rpc(url)
    if manifest['chainId'] != 31337 or not manifest['classification'].startswith('LOCAL-CLEANROOM'):
        raise ValueError('requires an isolated local deployment')
    rpc = HttpJsonRpcClient(url)
    call = rpc.request
    if call('eth_chainId', []) != '0x7a69' or not call('web3_clientVersion', []).lower().startswith('anvil'):
        raise ValueError('local Anvil required')
    c = manifest['contracts']
    m = Market(31337, address, manifest['roles']['keeper'], c['usdVault'], c['dexStrategy'], c['usd'], c['underlying'])
    snapshot = call('evm_snapshot', [])
    try:
        if plan_mint(rpc,m,limit_usdc=249_999_999) is not None:
            raise AssertionError('a sub-minimum trade was proposed')
        budget = 10_000_000_000
        if reverse_budget is not None:
            budget = plan_mint(rpc,m,limit_usdc=budget)["budgetUsdc"] + reverse_budget
        # Lose the acknowledgement after mining. A fresh worker must find
        # the exact transaction by sender nonce, without a second send.
        with tempfile.TemporaryDirectory() as scratch:
            journal = Path(scratch)/"inventory.json"
            def restart(client=rpc):
                return BaseMaker(client, manifest, address, budget, execute_local=True, state_path=journal)

            class Disconnect:
                def __init__(self, stage):
                    self.stage = stage
                    self.url = rpc.url
                    self.sends = 0
                def request(self, method, args):
                    result = call(method, args)
                    if method == "eth_sendTransaction":
                        self.sends += 1
                        call("anvil_mine", [1])
                    if self.stage == method:
                        raise TimeoutError("simulated connection loss")
                    return result

            def interrupted(stage):
                client=Disconnect(stage)
                try:
                    restart(client).tick()
                except TimeoutError as exc:
                    assert str(exc)=="simulated connection loss"
                else:
                    raise AssertionError("expected dropped response")
                assert client.sends==1
                worker=restart()
                assert worker.pending is not None
                nonce=call("eth_getTransactionCount",[m.keeper,"latest"])
                result=worker.tick()
                assert call("eth_getTransactionCount",[m.keeper,"latest"])==nonce
                assert result["status"]=="settled" and worker.pending is None
                worker=restart()
                assert worker.last==result["nonce"] and worker.remaining==result["remainingUsdc"]
                print("PASS durable inventory recovery",stage,worker.last,worker.remaining)
                return worker,result

            worker,result=interrupted("eth_sendTransaction")
            if result["status"] != "settled":
                raise AssertionError("expected a local inventory fill")
            print("FORWARD_RECEIPT", json.dumps({"receipt":call("eth_getTransactionReceipt",[result["txHash"]])},sort_keys=True))
            print('PASS Base local inventory mint', json.dumps(result['settlement'], sort_keys=True))
            followup = worker.tick()
            if followup["status"] != "idle":
                raise AssertionError("unexpected second inventory fill")
            print('PASS Base local inventory rescan idle, one fill, nonce', worker.last)
            # Generate genuine senior demand and let a new 8-hour session open.
            admin = manifest["roles"]["admin"]

            def send(to, data):
                tx = dict(to=to, data=data, gas="0x989680")
                tx["from"] = admin
                call("eth_call", [tx, "latest"])
                h = call("eth_sendTransaction", [tx])
                call("anvil_mine", [1])
                if call("eth_getTransactionReceipt", [h])["status"] != "0x1":
                    raise AssertionError("local setup failed")

            def balance(token, who):
                return int(call("eth_call", [dict(to=token, data="0x70a08231"+_encode(int(who,16))),"latest"]),16)

            def positions():
                return tuple(balance(c[t], account) for account in (c["usdVault"], address)
                             for t in ("usd", "underlying", "perpSr"))

            n = senior_sats
            send(c["underlying"],"0x40c10f19"+_encode(int(admin,16),n))
            send(c["underlying"],"0x095ea7b3"+_encode(int(c["controller"],16),n))
            send(c["controller"],"0x00a9fae0"+_encode(n,0,1,0))
            if plan_order(rpc,m,limit_usdc=worker.remaining) is not None:
                raise AssertionError("same-session reversal")
            call("evm_increaseTime",[28801])
            call("anvil_mine",[1])
            preview = plan_redeem(rpc,m,limit_usdc=worker.remaining)
            if not preview or preview["nonce"] != 1 or plan_mint(rpc,m,limit_usdc=worker.remaining):
                raise AssertionError("expected only the reverse direction")
            before = positions()

            def must_reject(data, sender=m.keeper):
                try:
                    call("eth_call",[{"from":sender,"to":address,"data":data},"latest"])
                except RpcResponseError as e:
                    if "revert" not in str(e).lower():
                        raise
                    return
                raise AssertionError("unexpected order accepted")

            data = preview["calldata"]
            must_reject(data, c["usdVault"])
            must_reject(data[:-64]+_encode(1))
            must_reject(data[:-128]+_encode(preview["receivedUsdc"]+1,preview["deadline"]))
            checkpoint = call("evm_snapshot", [])
            try:
                send(c["dexPool"], "0x5bd8bf51"+_encode(preview["underlyingSats"]//2))
                must_reject(data, m.keeper)
                tx = {"from":m.keeper, "to":address, "data":data, "gas":"0x989680"}
                failed = call("eth_sendTransaction", [tx])
                call("anvil_mine", [1])
                revert_receipt = call("eth_getTransactionReceipt", [failed])
                nonce = int(call("eth_call", [dict(to=address, data="0xaffed0e0"),"latest"]),16)
                if (revert_receipt["status"]!="0x0" or revert_receipt["logs"] or
                        nonce != preview["nonce"] or before != positions()):
                    raise AssertionError("partial fill changed balances or nonce")
                print("PASS partial reverse fill reverted with unchanged nonce and balances")
            finally:
                if not call("evm_revert", [checkpoint]):
                    raise RuntimeError("partial-fill checkpoint restore failed")
            if before != positions():
                raise AssertionError("unexpected balance change")
            remaining = worker.remaining
            worker,result=interrupted("eth_getTransactionReceipt")
            if result.get("direction") != "redeem" or result["nonce"] != 1:
                raise AssertionError("reverse order was not settled")
            receipt = call("eth_getTransactionReceipt",[result["txHash"]])
            print("REVERSE_RECEIPT",json.dumps({"receipt":receipt, "inventory":address, "contracts":c},sort_keys=True))
            after = positions()
            summary = result["settlement"]
            if (after[0]-before[0] != summary["receivedUsdc"] or after[1]-before[1] != summary["idleSats"]
                    or before[2]-after[2] != summary["srBurned"] or after[3:] != before[3:]
                    or remaining-worker.remaining != preview["budgetUsdc"]):
                raise AssertionError("reverse balance delta mismatch")
            must_reject(data)
            print("PASS Base local inventory redeem",json.dumps(summary,sort_keys=True))
            print("PASS ordered mint and redeem, token amounts reconciled, replay rejected")
    finally:
        if not call('evm_revert',[snapshot]):
            raise RuntimeError('snapshot restore failed')


if __name__ == '__main__':
    run()
