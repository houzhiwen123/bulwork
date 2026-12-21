import json
import hashlib
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

from keeper.base_vault import CODE_HASH, MULTICALL, decode_result, envelope, rebalance_event, route
from keeper.config import parse_config
from keeper.engine import KeeperEngine
from keeper.model import NO_OP, default_tasks
from keeper.signer import ExternalSignerClient, SignerBoundaryError
from keeper.state import KeeperState
from keeper_tests.helpers import CALLER, JUNIOR, SENIOR, FakeRpc, config, snapshot_responses


ROOT = Path(__file__).resolve().parents[1]
SAMPLES = json.loads((ROOT/"evidence/base-keeper-execution-vectors.json").read_text())


def result(ok, raw=""):
    return "0x"+"".join(f"{w:064x}" for w in [32,1,32,int(ok),64,len(raw)//2])+raw.ljust((len(raw)+63)//64*64,"0")


class BaseVaultTest(unittest.TestCase):
    def test_all_historical_vault_envelopes(self):
        records = json.loads((ROOT/"evidence/underlying-perp-vault-rebalance-history.json").read_text())["records"]
        expected = json.loads((ROOT/"evidence/base-keeper-calldata-sha256.json").read_text())
        self.assertEqual(len(records),70)
        self.assertEqual(set(expected),{r["transactionHash"] for r in records})
        wrapped = 0
        for r in records:
            key = "juniorVault" if r["side"] == "junior" else "seniorVault"
            contracts = {key:r["vault"]}
            task, = default_tasks(contracts)
            use_mc = r["to"] == MULTICALL
            target, data = route(task,contracts,use_mc)
            self.assertEqual(target,r["to"])
            self.assertEqual(hashlib.sha256(bytes.fromhex(data[2:])).hexdigest(),expected[r["transactionHash"]])
            if use_mc:
                wrapped += 1
                tx = r["transactionHash"]
                log = dict(address=r["vault"],topics=r["topics"],data=r["data"])
                event = rebalance_event(dict(to=target,transactionHash=tx,logs=[log]),r["vault"],tx)
                self.assertEqual(event["direction"],"mint" if r["isMintingPerp"] else "redeem")
                self.assertEqual(event["drBefore"],r["drBefore"])
                self.assertEqual(event["underlyingAmount"],r["underlyingAmount"])
        self.assertEqual(wrapped,68)

    def test_real_rebalance_inputs_and_events(self):
        for i, vector in enumerate(SAMPLES):
            vault = vector["event"]["address"]
            contracts = {"juniorVault" if i == 1 else "seniorVault":vault}
            task, = default_tasks(contracts)
            self.assertEqual(route(task, contracts, i != 1),(vector["to"],vector["data"]))
            if i != 1:
                receipt = {"transactionHash":vector["hash"], "to":MULTICALL,"logs":[vector["event"]]}
                details = rebalance_event(receipt,vault,vector["hash"])
                self.assertGreater(int(details["underlyingAmount"]),0)
                self.assertIsNone(rebalance_event(receipt,JUNIOR,vector["hash"]))
                self.assertIsNone(rebalance_event(receipt,vault,"0x"+"cc"*32))
                self.assertIsNone(rebalance_event(dict(receipt,logs=[]),vault,vector["hash"]))

    def test_requires_base_and_an_active_underlying_vault(self):
        d = dict(schemaVersion=1,chainId=8453,contracts={"seniorVault":SENIOR},readRpcUrls=["https://read.invalid"],
                 baseVaultMulticall=True,**{"from":CALLER})
        self.assertTrue(parse_config(d).base_vault_multicall)
        for bad in [dict(baseVaultMulticall="false"),dict(chainId=1),dict(contracts={"usdVault":SENIOR})]:
            with self.assertRaises(ValueError):
                parse_config({**d, **bad})

    def engine(self, inner, live=False):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        cfg = replace(config(Path(directory.name),contracts={"seniorVault":SENIOR},live=live),base_vault_multicall=True)
        rpc = FakeRpc(dict(snapshot_responses(calls=[inner]),eth_getProof={"codeHash":CODE_HASH}))
        submit = FakeRpc({"eth_sendTransaction":SAMPLES[0]["hash"]})
        return KeeperEngine(cfg,rpc,KeeperState(cfg.state_file),submit_rpc=submit,allow_broadcast=live)

    def test_inner_business_revert_does_not_trigger_submission(self):
        for inner,expected in [(result(False,NO_OP[2:]),"idle"),(result(False,"11223344"),"blocked"),
                               ("0x","blocked"),(result(True,"12345678"),"blocked")]:
            engine=self.engine(inner,True)
            self.assertEqual(engine.run_cycle()["status"],expected)
            self.assertEqual(engine.submit_rpc.calls,[])
        self.assertEqual(decode_result(result(True)),(True,"0x"))

    def test_unknown_multicall_code_blocks_dispatch(self):
        engine=self.engine(result(True),True)
        engine.read_rpc.responses["eth_getProof"]={"codeHash":"0x"+"00"*32}
        with self.assertRaisesRegex(RuntimeError,"identity mismatch"):
            engine.run_cycle()
        self.assertFalse(engine.submit_rpc.calls)

    def test_dry_run_and_confirmed_event_or_ambiguous(self):
        dry=self.engine(result(True))
        self.assertEqual(dry.run_cycle()["status"],"dry_run")
        self.assertFalse(dry.submit_rpc.calls)
        for verified in [False,True]:
            engine=self.engine(result(True),True)
            self.assertEqual(engine.run_cycle()["status"],"submitted")
            call=engine.submit_rpc.calls[0][1][0]
            self.assertEqual((call["to"],call["data"]),(MULTICALL,envelope(SENIOR)))
            logs=[dict(SAMPLES[0]["event"],address=SENIOR)] if verified else []
            engine.read_rpc.responses["eth_getTransactionReceipt"]={
                "transactionHash":SAMPLES[0]["hash"],"status":"0x1","blockNumber":"0x64","to":MULTICALL,"logs":logs}
            reconciled=engine.run_cycle()
            self.assertEqual(reconciled["status"],"receipt_confirmed" if verified else "submission_blocked")
            if verified:
                self.assertEqual(reconciled["event"]["rebalance"]["direction"],"mint")
            else:
                self.assertEqual(engine.run_cycle()["status"],"submission_blocked")
            self.assertEqual(len(engine.submit_rpc.calls),1)

    def test_signer_only_permits_one_exact_pinned_envelope(self):
        rpc=FakeRpc({"eth_chainId":"0x2105","eth_getTransactionCount":"0x0","eth_sendTransaction":"ok"})
        client=ExternalSignerClient(rpc,CALLER,"managed-rpc",base_vaults=(SENIOR,))
        def send(data):
            return client.request("eth_sendTransaction",[{"from":CALLER,"to":MULTICALL,"gas":"0x80","data":data}])
        with self.assertRaises(SignerBoundaryError):
            send(envelope(SENIOR))
        client.preflight(8453)
        self.assertEqual(send(envelope(SENIOR)),"ok")
        for bad in [envelope(JUNIOR),envelope(SENIOR)+"00",envelope(SENIOR).replace("7d7c2a1c","00000000"),"0x82ad56cb"]:
            with self.assertRaises(SignerBoundaryError):
                send(bad)
