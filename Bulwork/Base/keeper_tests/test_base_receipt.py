import tempfile
import unittest
from pathlib import Path
from keeper.base_vault import direct_rebalance_event, EVENT, USD_EVENT
from keeper.engine import KeeperEngine
from keeper.state import KeeperState
from keeper_tests.helpers import FakeRpc, JUNIOR, USD, config

BLOCK = "0x" + "1a" * 32
TX = "0x" + "2a" * 32


def receipt(usd=True):
    vault = USD if usd else JUNIOR
    words = [10**18, 44911 * 10**18, 250 * 10**18, 1] if usd else [10**18, 100000, 0]
    identity = {"transactionHash": TX, "blockNumber": "0x64", "blockHash": BLOCK}
    event = dict(identity, address=vault, topics=[USD_EVENT if usd else EVENT],
                 data="0x" + "".join(f"{v:064x}" for v in words))
    return dict(identity, status="0x1", to=vault, logs=[event])


class TestBaseReceipt(unittest.TestCase):
    def test_two_different_event_units(self):
        sr = direct_rebalance_event(receipt(), USD, TX, usd=True)
        self.assertEqual(sr["usdValueWad"], str(250 * 10**18))
        self.assertEqual(sr["underlyingPriceWad"], str(44911 * 10**18))
        jr = direct_rebalance_event(receipt(False), JUNIOR, TX, usd=False)
        self.assertEqual(jr["underlyingAmount"], "100000")
        self.assertEqual(jr["direction"], "redeem")
        self.assertIsNone(direct_rebalance_event(receipt(False), JUNIOR, TX, usd=True))

    def test_missing_duplicate_removed_and_wrong_event_rejected(self):
        r = receipt()
        event = r["logs"][0]
        for logs in ([], [event, event], [dict(event, removed=True)], [dict(event, address=JUNIOR)],
                     [dict(event, transactionHash=BLOCK)], [dict(event, blockHash=TX)], [dict(event, data="0x")],
                     [dict(event, data=event["data"][:-1] + "2")]):
            self.assertIsNone(direct_rebalance_event(dict(r, logs=logs), USD, TX, usd=True))

    def test_receipt_must_be_canonical_before_clearing_lock(self):
        for r, block, status in [(receipt(), TX, "receipt_pending"), (receipt(), BLOCK, "receipt_confirmed"),
                                 (dict(receipt(), logs=[]), BLOCK, "submission_blocked")]:
            with tempfile.TemporaryDirectory() as d:
                cfg = config(Path(d), contracts={"usdVault": USD}, live=True)
                state = KeeperState(cfg.state_file)
                state.set_pending(USD, dict(target=USD, txHash=TX, task="usd_vault_rebalance", status="pending"))
                rpc = FakeRpc({"eth_getTransactionReceipt": r, "eth_blockNumber": "0x65",
                               "eth_getBlockByNumber": {"number": "0x64", "hash": block}})
                engine = KeeperEngine(cfg, rpc, state, submit_rpc=FakeRpc({}), allow_broadcast=True)
                self.assertEqual(engine.run_cycle()["status"], status)
                self.assertEqual(bool(state.pending), status != "receipt_confirmed")
                self.assertFalse(engine.submit_rpc.calls)


class TestBaseInventorySettlement(unittest.TestCase):
    def test_two_real_base_mints_net_after_return(self):
        import json
        from keeper.settlement import inventory_mint_summary
        data = json.loads((Path(__file__).resolve().parents[1] / "evidence/base-usd-settlements.json").read_text())
        results = []
        for receipt in data["receipts"]:
            def check(r):
                return inventory_mint_summary(r, data["contracts"], data["inventory"], receipt["transactionHash"], receipt["blockHash"])
            s = check(receipt)
            results.append((s["grossUsdc"],s["returnedUsdc"],s["netUsdc"],s["underlyingSats"],s["srFee"]))
            with self.assertRaises(ValueError):
                check(dict(receipt, logs=receipt["logs"]*2))
            with self.assertRaises(ValueError):
                check(dict(receipt, blockHash=TX))
        self.assertEqual(sorted(results),[(372166252,3317389,368848863,819271,0),
                                          (738912637,5800883,733111754,1625616,0)])
