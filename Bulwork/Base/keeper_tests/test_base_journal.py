from pathlib import Path
import json
import tempfile
import unittest

from keeper.base_maker import BaseMaker
from keeper_tests.test_base_inventory import InventoryRPC, addr


class LostAck(InventoryRPC):
    url = "http://127.0.0.1:8545"
    sends = 0
    found = False
    bad = False
    tx_hash = "0x"+"33"*32
    end = "0x"+"44"*32

    def request(self, method, args):
        if method=="web3_clientVersion":
            return "anvil/v1"
        if method=="eth_getBlockByNumber":
            if args[0]=="0x0":
                return dict(number="0x0",hash="0x"+"22"*32)
            if args[0]=="0x92":
                return dict(number="0x92",hash=self.end,transactions=[self.tx] if self.found else [])
        if method=="eth_getTransactionCount":
            return "0x2"
        if method=="eth_blockNumber":
            return "0x92"
        if method=="eth_sendTransaction":
            self.sends+=1
            self.tx=dict(args[0],hash=self.tx_hash,input=args[0]["data"],value="0x0",
                         blockNumber="0x92",blockHash=self.end)
            raise TimeoutError("lost response")
        if method=="eth_getTransactionReceipt":
            return dict(status="0x0",logs=[],transactionHash=self.tx_hash,blockHash=self.end,blockNumber="0x92")
        if method=="eth_getTransactionByHash":
            return dict(self.tx,input="0x" if self.bad else self.tx["input"])
        if method=="eth_call" and args[1]=="0x92":
            return hex(42)
        return super().request(method,args)


class DurableMakerTest(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.path=Path(t.name)/"journal.json"
        self.rpc=LostAck()
        self.manifest=dict(chainId=31337, classification="LOCAL-CLEANROOM/BASE", roles=dict(keeper=addr(2)),
                           contracts=dict(usdVault=addr(3),dexStrategy=addr(4),usd=addr(5),
                                          underlying=addr(6), underlyingOracle=addr(8),dexPool=addr(7)))

    def worker(self,budget=850_000_000):
        return BaseMaker(self.rpc,self.manifest,addr(1),budget,execute_local=True,state_path=self.path)

    def lose(self):
        with self.assertRaises(TimeoutError):
            self.worker().tick()
        self.assertEqual(self.rpc.sends,1)

    def test_restart_without_hash_stays_pending_and_does_not_resubmit(self):
        self.lose()
        for _ in range(2):
            self.assertEqual(self.worker().tick()["status"],"pending")
        self.assertEqual(self.rpc.sends,1)

    def test_mined_revert_clears_only_after_receipt_and_nonce_agree(self):
        self.lose()
        self.rpc.found=True
        self.assertEqual(self.worker().tick()["status"],"reverted")
        worker=self.worker()
        self.assertIsNone(worker.pending)
        self.assertEqual(worker.remaining,850_000_000)
        self.assertEqual(self.rpc.sends,1)

    def test_mismatched_call_never_clears(self):
        self.lose()
        self.rpc.bad=self.rpc.found=True
        with self.assertRaisesRegex(ValueError,"does not match"):
            self.worker().tick()
        self.assertEqual(self.worker().pending,42)
        self.assertEqual(self.rpc.sends,1)

    def test_competing_worker_cannot_send(self):
        worker=self.worker()
        other=self.worker()
        with worker.ledger.locked(worker):
            with self.assertRaisesRegex(RuntimeError,"active"):
                other.tick()
        self.assertEqual(self.rpc.sends,0)

    def test_changed_budget_or_contract_rejected(self):
        self.worker()
        with self.assertRaisesRegex(ValueError,"budget changed"):
            self.worker(900_000_000)
        self.manifest["contracts"]["usdVault"]=addr(17)
        with self.assertRaises(ValueError):
            self.worker()

    def test_corrupt_or_missing_journal_must_not_reset_budget(self):
        self.worker()
        self.path.write_text('{"')
        with self.assertRaises(json.JSONDecodeError):
            self.worker()
        self.path.unlink()
        with self.assertRaisesRegex(RuntimeError,"missing"):
            self.worker()

    def test_replaced_settlement_stops_before_planning(self):
        self.lose()
        self.rpc.found=True
        self.worker().tick()
        self.rpc.end="0x"+"ff"*32
        with self.assertRaisesRegex(RuntimeError,"replaced"):
            self.worker()
        self.assertEqual(self.rpc.sends,1)
