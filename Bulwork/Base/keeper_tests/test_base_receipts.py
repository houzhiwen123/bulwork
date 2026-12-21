"""Offline tests of the pinned Base settlement audit, separate from trading."""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from keeper.base_receipts import reconcile
from keeper.settlement import OP_FEES, TRANSFER, USD_EVENT

EVIDENCE = Path(__file__).resolve().parents[1] / "evidence"
SAMPLES = json.loads((EVIDENCE / "base72-receipts.json").read_text())
CONTRACTS = json.loads((EVIDENCE / "base-pair-execution-vectors.json").read_text())["contracts"]


class BaseReceiptTest(unittest.TestCase):
    def setUp(self):
        self.rc = deepcopy(SAMPLES["usd-redeem-usdc-first"]["receipt"])

    def verify(self):
        return reconcile(self.rc, CONTRACTS, self.rc["transactionHash"], self.rc["blockHash"])

    def test_all_seven_paths(self):
        self.assertEqual(len(SAMPLES), 7)
        for name, sample in SAMPLES.items():
            with self.subTest(name=name):
                self.rc = sample["receipt"]
                row = self.verify()
                self.assertEqual(row, sample["expected"])
                self.assertEqual(row["gross"] - row["fee"], row["net"])
                if name.startswith("usd-"):
                    logs = [l for l in self.rc["logs"] if l["address"] == CONTRACTS["usd"]
                            and l["topics"][0] == TRANSFER]
                    net = sum(int(l["data"], 16) * (int(l["topics"][2], 16) == int(CONTRACTS["usdVault"], 16))
                              - int(l["data"], 16) * (int(l["topics"][1], 16) == int(CONTRACTS["usdVault"], 16)) for l in logs)
                    self.assertEqual(net, row["deltaUsdc"])
                    self.assertGreater(row["extraUsdc"], 0)

    def test_rebate_is_not_the_primary_amount(self):
        baseline = self.verify()
        self.rc["logs"] = [l for l in self.rc["logs"] if int(l["logIndex"], 16) <=
                           next(int(m["logIndex"], 16) for m in self.rc["logs"] if m["topics"][0] == USD_EVENT)]
        no_extra = self.verify()
        self.assertEqual(no_extra["deltaUsdc"], baseline["primaryUsdc"])
        self.assertEqual(no_extra["extraUsdc"], 0)

    def test_wrong_fee_amount(self):
        next(l for l in self.rc["logs"] if l["topics"][0] == OP_FEES)["data"] = "0x" + format(1, "064x") + "0"*64
        with self.assertRaises(ValueError):
            self.verify()

    def test_direction_or_value_wrong(self):
        for index in (2, 3):
            self.setUp()
            event = next(l for l in self.rc["logs"] if l["topics"][0] == USD_EVENT)
            start = 2 + 64*index
            event["data"] = event["data"][:start] + format(1, "064x") + event["data"][start+64:]
            with self.assertRaises(ValueError):
                self.verify()

    def test_no_foreign_or_duplicate_entries(self):
        for field, value in (("blockHash", "0x"+"ab"*32), ("transactionHash", "0x"+"aa"*32),
                             ("removed", True), ("logIndex", self.rc["logs"][0]["logIndex"])):
            self.setUp()
            self.rc["logs"][1][field] = value
            with self.assertRaises(ValueError):
                self.verify()

    def test_wrong_destination(self):
        cash = [l for l in self.rc["logs"] if l["address"] == CONTRACTS["usd"] and
                int(l["topics"][2], 16) == int(CONTRACTS["usdVault"], 16)]
        cash[-1]["topics"][1] = "0x" + "0"*24 + "ab"*20
        with self.assertRaises(ValueError):
            self.verify()

    def test_doubled_refund(self):
        extra = deepcopy([l for l in self.rc["logs"] if l["address"] == CONTRACTS["usd"] and
                          int(l["topics"][2], 16) == int(CONTRACTS["usdVault"], 16)][-1])
        extra["logIndex"] = hex(int(self.rc["logs"][-1]["logIndex"], 16) + 1)
        self.rc["logs"].append(extra)
        with self.assertRaises(ValueError):
            self.verify()
