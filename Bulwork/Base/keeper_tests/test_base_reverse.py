"""Paired-direction balance, budget and receipt checks. No live chain is used."""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from keeper.base_inventory import _encode, plan_mint, plan_order, plan_redeem
from keeper.base_maker import BaseMaker
from keeper.rpc import RpcResponseError
from keeper.settlement import inventory_redeem_summary
from keeper_tests.test_base_inventory import InventoryRPC, MARKET, addr


class ReverseRPC(InventoryRPC):
    rate = 800
    max_fill = 1000000
    url = "http://127.0.0.1:8545"
    sends = 0
    floor = 792

    def __init__(self):
        super().__init__()
        self.responses.update({
            "0xf37e531a": (6,5,0,0,5,6,792000000,1000000),
            "0x2e719f5d": (1100000,80000*10**18,0,99*10**16,10**8,10**8,0,0,0,0),
            "0x2704dae5": (5*10**15,), "0xae476d7b": (1,0,2000*10**18,0),
            "0x23c7cd0b": (),
        })

    def request(self, method, args):
        if method == "web3_clientVersion":
            return "anvil/test"
        if method == "eth_sendTransaction":
            self.sends += 1
            raise TimeoutError("unknown submission")
        if method == "eth_call":
            data = args[0]["data"]
            key = data[:10]
            if key in ("0xb6466384", "0xf5381e90", "0x5f767347"):
                assert args[1] == "0x91" and args[0]["from"] == MARKET.keeper
                self.calls.append(data)
                n = int(data[-64:], 16)
                if key == "0xb6466384":
                    assert data[10:-64] == _encode(6,5)
                    return "0x"+_encode(n*self.rate)
                if key == "0xf5381e90":
                    assert data[10:-128] == _encode(6,5)
                    lot = min(self.max_fill, int(data[-128:-64],16))
                    return "0x"+_encode(lot, lot*self.rate)
                return "0x"+_encode(5,6,self.floor*n,n)
        return super().request(method, args)


class ReversePlannerTest(unittest.TestCase):
    def setUp(self):
        self.rpc = ReverseRPC()
        self.manifest = dict(chainId=31337,classification="LOCAL-CLEANROOM/BASE",roles=dict(keeper=addr(2)),
                             contracts=dict(usdVault=addr(3),dexStrategy=addr(4),usd=addr(5),
                                            underlying=addr(6), underlyingOracle=addr(8),dexPool=addr(7)))

    def plan(self, limit=900000000):
        return plan_order(self.rpc, MARKET, limit_usdc=limit)

    def test_direction_and_exact_preflight(self):
        p = self.plan()
        self.assertEqual(p, plan_redeem(self.rpc, MARKET, limit_usdc=900000000))
        self.assertIsNone(plan_mint(self.rpc, MARKET, limit_usdc=900000000))
        self.assertEqual(p["direction"], "redeem")
        self.assertEqual(p["calldata"], "0x23c7cd0b"+_encode(42,1000000,800000000,556))
        self.assertEqual(p["budgetUsdc"], 1005026*800)
        self.assertIn(p["calldata"], self.rpc.calls)

    def test_reread_floor_for_limited_liquidity(self):
        self.rpc.max_fill = 500000
        p = self.plan()
        self.assertEqual((p["minUsdc"],p["receivedUsdc"]), (396000000,400000000))
        self.assertIn("0x5f767347"+_encode(500000),self.rpc.calls)
        self.rpc.max_fill = 250000
        self.assertIsNone(self.plan())

    def test_minimum_and_favorable_execution_limit(self):
        self.assertIsNone(self.plan(249999999))
        self.rpc.rate = 850
        p = self.plan(500000000)
        self.assertLessEqual(p["budgetUsdc"],500000000)
        self.assertEqual(p["underlyingSats"],500000000//850)
        self.assertEqual(p["budgetUsdc"],p["receivedUsdc"])

    def test_session_limit_and_fee_rounding(self):
        self.rpc.responses["0xae476d7b"] = (1,0,400*10**18,0)
        p = self.plan()
        self.assertEqual((p["underlyingSats"],p["budgetUsdc"]),(497500,400000000))
        self.rpc.responses["0x2704dae5"] = (10**18,)
        self.assertIsNone(self.plan())

    def test_conflicting_signals_or_wrong_assets(self):
        self.rpc.responses["0xf37e531a"] = (6,5,100,1000,5,6,800000000,1000000)
        self.assertIsNone(self.plan())
        self.rpc.responses["0xf37e531a"] = (6,5,0,0,6,5,800000000,1000000)
        with self.assertRaisesRegex(ValueError,"reverse inventory assets"):
            self.plan()

    def test_wrong_price_session_and_health_do_not_submit(self):
        self.rpc.rate = 791
        self.assertIsNone(self.plan())
        self.rpc.rate = 800
        self.rpc.responses["0xae476d7b"] = (1,1,1000*10**18,0)
        self.assertIsNone(self.plan())
        self.rpc.responses["0xae476d7b"] = (1,0,1000*10**18,0)
        self.rpc.responses["0xe4020804"] = (0,)
        self.assertIsNone(self.plan())
        self.assertFalse(any(c.startswith("0x23c7cd0b") for c in self.rpc.calls))

    def test_reorg(self):
        self.rpc.reorg = True
        with self.assertRaisesRegex(ValueError, "replaced"):
            self.plan()

    def test_temporary_revert_then_rescan(self):
        class Blocked(ReverseRPC):
            code = "0xf0b62b3b"

            def request(self, method, args):
                if self.code and method == "eth_call" and args[0]["data"].startswith("0x23c7cd0b"):
                    raise RpcResponseError(3, "execution reverted", self.code)
                return super().request(method, args)

        rpc = Blocked()
        worker = BaseMaker(rpc,self.manifest,MARKET.inventory,900000000)
        self.assertEqual(worker.tick()["status"], "deferred")
        rpc.code = "0xffffffff"
        with self.assertRaises(RpcResponseError):
            worker.tick()
        rpc.code = None
        self.assertEqual(worker.tick()["plan"]["direction"],"redeem")
        self.assertEqual((worker.remaining,worker.pending,rpc.sends),(900000000,None,0))

    def test_preview_and_lost_ack(self):
        worker = BaseMaker(self.rpc, self.manifest, MARKET.inventory, 900000000)
        self.assertEqual(worker.tick()["plan"]["direction"], "redeem")
        self.assertEqual((worker.remaining,self.rpc.sends), (900000000,0))
        worker = BaseMaker(self.rpc, self.manifest, MARKET.inventory, 900000000, execute_local=True)
        with self.assertRaises(TimeoutError):
            worker.tick()
        with self.assertRaisesRegex(RuntimeError,"unresolved"):
            worker.tick()
        self.assertEqual((worker.pending,self.rpc.sends), (42,1))


class ReverseSettlementTest(unittest.TestCase):
    def setUp(self):
        d = json.loads((Path(__file__).parents[1]/"evidence"/"base-reverse-local.json").read_text())
        self.c, self.inv, self.r = d["contracts"], d["inventory"], d["receipt"]

    def verify(self, receipt):
        return inventory_redeem_summary(receipt, self.c, self.inv, self.r["transactionHash"], self.r["blockHash"],
                                        venue=self.c["dexStrategy"], pool=self.c["dexPool"])

    def test_local_receipt(self):
        summary = self.verify(self.r)
        self.assertEqual(summary["nonce"],1)
        self.assertGreater(summary["receivedUsdc"],0)
        self.assertGreater(summary["srBurned"],0)

    def test_changed_proceeds_or_missing_completion(self):
        for mode in ("amount","missing","duplicate","removed","reorder","wrong-block","failure"):
            r = deepcopy(self.r)
            end = r["logs"][-1]
            if mode == "amount":
                end["data"] = end["data"][:-64]+_encode(1)
            elif mode == "missing":
                r["logs"].pop()
            elif mode == "duplicate":
                r["logs"].append(end)
            elif mode == "removed":
                end["removed"] = True
            elif mode == "reorder":
                end["logIndex"] = "0x0"
            elif mode == "wrong-block":
                r["blockHash"] = "0x"+"00"*32
            else:
                r["status"] = "0x0"
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                self.verify(r)
