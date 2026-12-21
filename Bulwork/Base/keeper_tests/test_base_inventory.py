from copy import deepcopy
from dataclasses import replace
import json
from pathlib import Path
import unittest

from keeper.base_inventory import Market, plan_mint, _encode
from keeper.settlement import inventory_mint_summary


def addr(i):
    return "0x"+f"{i:040x}"


MARKET = Market(31337,*(addr(i) for i in range(1,7)))


class InventoryRPC:
    def __init__(self):
        self.h = "0x"+"23"*32
        self.reorg = False
        self.calls = []
        self.responses = {
            "0x27c17194": (80000*10**18,),
            "0xaced1661":(2,), "0xfbfa77cf":(3,), "0xa270a737":(4,),
            "0x3db7cbb5":(4,), "0xd63a6ccd":(5,), "0x6f307dc3":(6,),
            "0xb64230ba":(1,), "0xe4020804":(1,),
            "0xf37e531a":(6,5,1000000,808000000,5,6,0,0),
            "0xae476d7b":(0,0,803000000*10**12,0), "0x048e1399":(1200000000,),
            "0x9ce558dd":(250*10**18,), "0x4ef8e2d2":(1,), "0xaffed0e0":(42,), "0xa7343d53":(),
        }

    def request(self, method, args):
        if method=="eth_chainId":
            return hex(MARKET.chain)
        if method=="eth_getBlockByNumber":
            if args[0]!="latest" and self.reorg:
                return {"hash":"0x"+"10"*32}
            return {"number":"0x91","timestamp":"0x100","hash":self.h}
        assert method=="eth_call" and args[1]=="0x91" and args[0]["from"]==MARKET.keeper
        data = args[0]["data"]
        self.calls.append(data)
        if data[:10]=="0x31d32a99":
            lot=int(data[-64:],16)
            return "0x"+_encode(*self.responses.get(data[:10], (6,5,lot,lot*808)))
        if data[:10]=="0xb6466384":
            return "0x"+_encode(int(data[-64:],16)//800)
        return "0x"+_encode(*self.responses[data[:10]])


class InventoryPlannerTest(unittest.TestCase):
    def test_actual_budget_and_minimal_spend_checked_at_one_block(self):
        rpc = InventoryRPC()
        result = plan_mint(rpc,MARKET,limit_usdc=900000000)
        self.assertEqual(result["grossUsdc"],803000000)
        self.assertEqual(result["netUsdc"],800000000)
        self.assertEqual(result["returnedUsdc"],3000000)
        self.assertEqual(result["calldata"],"0xa7343d53"+_encode(42,803000000,800000000,1000000,556))
        self.assertEqual(rpc.calls[-1],result["calldata"])

    def test_quote_is_recalculated_for_limited_order(self):
        rpc = InventoryRPC()
        rpc.responses["0x31d32a99"] = (6, 5, 500000, 400000000)
        plan = plan_mint(rpc, MARKET, limit_usdc=400000777)
        self.assertEqual((plan["grossUsdc"], plan["underlyingSats"]), (400000000, 500000))
        self.assertIn("0x31d32a99"+_encode(500000),rpc.calls)

    def test_wrong_buy_terms_and_unfillable_bounds(self):
        rpc=InventoryRPC()
        rpc.responses["0x31d32a99"]=(5, 6, 500000, 400000000)
        with self.assertRaisesRegex(ValueError,"unexpected buy terms"):
            plan_mint(rpc, MARKET, limit_usdc=400000000)
        rpc.responses["0x31d32a99"]=(6, 5, 500000, 399999999)
        self.assertIsNone(plan_mint(rpc, MARKET, limit_usdc=400000000))
        self.assertFalse(any(call.startswith("0xa7343d53") for call in rpc.calls))

    def test_operator_limit_and_below_minimum(self):
        self.assertIsNone(plan_mint(InventoryRPC(),MARKET,limit_usdc=249999999))
        plan=plan_mint(InventoryRPC(),MARKET,limit_usdc=250000000)
        self.assertEqual((plan["underlyingSats"],plan["grossUsdc"]),(312500,250000000))

    def test_reorg_and_wrong_contract_rejected(self):
        rpc=InventoryRPC()
        rpc.reorg=True
        with self.assertRaisesRegex(ValueError,"replaced"):
            plan_mint(rpc,MARKET,limit_usdc=900000000)
        with self.assertRaisesRegex(ValueError,"dependencies"):
            plan_mint(rpc,replace(MARKET,venue=addr(8)),limit_usdc=900000000)

    def test_wrong_direction_unhealthy_or_inactive_order(self):
        for key,value in [("0xe4020804",(0,)),("0xae476d7b",(1,0,10**25,100)),
                          ("0xf37e531a",(6,5,0,0,5,6,100,200)),("0x4ef8e2d2",(0,))]:
            rpc=InventoryRPC()
            rpc.responses[key]=value
            self.assertIsNone(plan_mint(rpc,MARKET,limit_usdc=900000000))
            self.assertFalse(any(x.startswith("0xa7343d53") for x in rpc.calls))

    def test_no_signing_or_call_on_unregistered_inventory(self):
        rpc=InventoryRPC()
        rpc.responses["0xb64230ba"]=(0,)
        with self.assertRaisesRegex(ValueError,"not authorized"):
            plan_mint(rpc,MARKET,limit_usdc=900000000)

    def test_public_fills_net_amounts_and_event_order(self):
        fixture=json.loads((Path(__file__).resolve().parents[1]/"evidence/base-usd-settlements.json").read_text())
        for receipt in fixture["receipts"]:
            def verify(r):
                return inventory_mint_summary(r,fixture["contracts"],fixture["inventory"],
                        receipt["transactionHash"],receipt["blockHash"],venue=fixture["settlement"])
            result=verify(receipt)
            self.assertEqual(result["netUsdc"]+result["returnedUsdc"],result["grossUsdc"])
            for index in (1,2,3,8):
                r=deepcopy(receipt)
                r["logs"][index]["data"]="0x"+_encode(int(r["logs"][index]["data"],16)+1)
                with self.assertRaises(ValueError):
                    verify(r)
            r=deepcopy(receipt)
            x,y=r["logs"][0],r["logs"][3]
            x["logIndex"],y["logIndex"]=y["logIndex"],x["logIndex"]
            with self.assertRaises(ValueError):
                verify(r)


class MakerWorkerTest(unittest.TestCase):
    def setUp(self):
        self.manifest = dict(chainId=31337, classification="LOCAL-CLEANROOM/BASE", roles=dict(keeper=addr(2)),
                             contracts=dict(usdVault=addr(3), dexStrategy=addr(4), usd=addr(5),
                                            underlying=addr(6), underlyingOracle=addr(8), dexPool=addr(7)))

    def test_default_preview_and_session_cap(self):
        from keeper.base_maker import BaseMaker
        worker = BaseMaker(InventoryRPC(), self.manifest, addr(1), 250_000_000)
        self.assertEqual(worker.tick()["status"], "preview")
        self.assertEqual(worker.tick()["plan"]["grossUsdc"], 250_000_000)
        self.assertIsNone(worker.pending)
        self.assertEqual(worker.remaining, 250_000_000)

    def test_invalid_feed_is_temporary_and_does_not_consume_budget(self):
        from keeper.base_maker import BaseMaker
        from keeper.rpc import RpcResponseError

        class Feed(InventoryRPC):
            error = None

            def request(self, method, args):
                if method == "eth_call" and args[0]["data"] == "0x27c17194" and self.error:
                    raise RpcResponseError(3, "execution reverted", self.error)
                return super().request(method, args)

        rpc = Feed()
        worker = BaseMaker(rpc, self.manifest, addr(1), 250_000_000)
        rpc.responses["0x27c17194"] = (0,)
        for rpc.error in (None, "0x00bfc921", "0x032b3d00", "0x4dfba023"):
            self.assertEqual(worker.tick(), {"status": "deferred", "reason": "btc_price_unavailable"})
            self.assertEqual((worker.pending, worker.remaining), (None, 250_000_000))
        rpc.error = "0xdeadbeef"
        with self.assertRaises(RpcResponseError):
            worker.tick()
        rpc.error = None
        rpc.responses["0x27c17194"] = (91_000*10**18,)
        self.assertEqual(worker.tick()["status"], "preview")

    def test_price_change_before_send_abandons_order(self):
        from keeper.base_maker import BaseMaker

        class Changed(InventoryRPC):
            url = "http://127.0.0.1:8545"

            def request(self, method, args):
                if method == "web3_clientVersion":
                    return "anvil/test"
                if method == "eth_call" and args[0]["data"] == "0x27c17194" and self.calls:
                    return "0x" + _encode(self.after)
                return super().request(method, args)

        for value, reason in [(0, "btc_price_unavailable"), (1, "quote_moved")]:
            rpc = Changed()
            rpc.after = value
            worker = BaseMaker(rpc, self.manifest, addr(1), 250_000_000, execute_local=True)
            self.assertEqual(worker.tick(), {"status": "deferred", "reason": reason})
            self.assertEqual((worker.pending, worker.remaining), (None, 250_000_000))

    def test_local_only_guard(self):
        from keeper.base_maker import BaseMaker
        rpc = InventoryRPC()
        rpc.url = "https://rpc.invalid"
        with self.assertRaisesRegex(ValueError, "loopback"):
            BaseMaker(rpc, self.manifest, addr(1), 250_000_000, execute_local=True)
        rpc.url = "http://127.0.0.1:8545"
        with self.assertRaisesRegex(ValueError, "Anvil"):
            BaseMaker(rpc, dict(self.manifest, chainId=8453), addr(1), 250_000_000, execute_local=True)
        self.assertEqual(rpc.calls, [])

    def test_ambiguous_transport_is_never_retried(self):
        from keeper.base_maker import BaseMaker

        class LostAck(InventoryRPC):
            url = "http://127.0.0.1:8545"
            sends = 0

            def request(self, method, args):
                if method == "web3_clientVersion":
                    return "anvil/test"
                if method == "eth_sendTransaction":
                    self.sends += 1
                    raise TimeoutError("lost acknowledgement")
                return super().request(method, args)

        rpc = LostAck()
        worker = BaseMaker(rpc, self.manifest, addr(1), 850_000_000, execute_local=True)
        with self.assertRaises(TimeoutError):
            worker.tick()
        with self.assertRaisesRegex(RuntimeError, "unresolved"):
            worker.tick()
        self.assertEqual((worker.pending, rpc.sends), (42, 1))
