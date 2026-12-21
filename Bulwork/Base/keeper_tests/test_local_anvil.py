from __future__ import annotations

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

from keeper.local_anvil import (
    FULL_ADDRESS_KEYS,
    PROXY_KEYS,
    LocalAnvilE2E,
    build_deployment_manifest,
    parse_deployment_log,
    require_loopback_rpc,
    write_keeper_config,
)

from keeper_tests.helpers import CONTROLLER, JUNIOR, SENIOR, USD


class LocalAnvilUnitTests(unittest.TestCase):
    def test_deployment_log_parser_and_private_generated_config(self) -> None:
        log = """
        controller 0x0000000000000000000000000000000000001001
        jrVault: 0x0000000000000000000000000000000000001002
        srVault 0x0000000000000000000000000000000000001003
        usdVault 0x0000000000000000000000000000000000001004
        """
        addresses = parse_deployment_log(log)
        self.assertEqual(addresses["controller"], CONTROLLER)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "keeper.json"
            write_keeper_config(
                path,
                rpc_urls=["http://127.0.0.1:8545"],
                submit_rpc_url=None,
                addresses=addresses,
                state_file=Path(directory) / "state.json",
                live=False,
                chain_id=8453,
            )
            config = json.loads(path.read_text())
            self.assertEqual(config["chainId"], 8453)
            self.assertEqual(config["contracts"]["juniorVault"], JUNIOR)
            self.assertEqual(config["contracts"]["seniorVault"], SENIOR)
            self.assertEqual(config["contracts"]["usdVault"], USD)
            self.assertNotIn("privateKey", path.read_text())
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_non_loopback_rpc_is_rejected(self) -> None:
        require_loopback_rpc("http://127.0.0.1:8545")
        require_loopback_rpc("http://[::1]:8545")
        with self.assertRaisesRegex(ValueError, "loopback"):
            require_loopback_rpc("https://mainnet.base.org")

    def test_missing_address_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "usdVault"):
            parse_deployment_log(
                f"controller {CONTROLLER}\njrVault {JUNIOR}\nsrVault {SENIOR}\n"
            )

    def test_full_deployment_manifest_records_every_identity_and_wiring_group(self) -> None:
        addresses = {
            key: f"0x{index:040x}" for index, key in enumerate(FULL_ADDRESS_KEYS, start=1)
        }
        implementation = "0x000000000000000000000000000000000000f00d"

        class ManifestRpc:
            def request(self, method: str, params: list[object]) -> object:
                if method == "eth_blockNumber":
                    return "0x2a"
                if method == "eth_getBlockByNumber":
                    return {"number": "0x2a", "hash": "0x" + "ab" * 32, "timestamp": "0x64"}
                if method == "eth_getCode":
                    return "0x60006000"
                if method == "eth_getProof":
                    return {"codeHash": "0x" + "12" * 32}
                if method == "eth_getStorageAt":
                    return "0x" + "00" * 12 + implementation[2:]
                raise AssertionError(f"unexpected RPC method {method} {params}")

        attestations = {
            "controller": {
                "proxyCodeHash": "0x" + "12" * 32,
                "implementation": implementation,
                "implementationCodeHash": "0x" + "12" * 32,
            }
        }
        manifest = build_deployment_manifest(
            ManifestRpc(), "http://127.0.0.1:8545", addresses, attestations, chain_id=8453
        )
        self.assertEqual(manifest["schemaVersion"], 2)
        self.assertEqual(manifest["chainId"], 8453)
        self.assertEqual(set(manifest["contracts"]), set(FULL_ADDRESS_KEYS))
        self.assertEqual(set(manifest["identities"]), set(FULL_ADDRESS_KEYS))
        self.assertTrue(all(manifest["identities"][key]["kind"] == "proxy" for key in PROXY_KEYS))
        self.assertEqual(
            manifest["wiring"]["controller"]["canonicalBalancer"], addresses["canonicalBalancer"]
        )
        self.assertEqual(
            manifest["wiring"]["bondSystem"]["fixedTermBonds"],
            [{"senior": addresses["firstBondSr"], "junior": addresses["firstBondJr"]}],
        )
        self.assertEqual(manifest["wiring"]["routing"]["pairRouter"], addresses["pairRouter"])


@unittest.skipUnless(os.environ.get("RUN_KEEPER_ANVIL_E2E") == "1", "set RUN_KEEPER_ANVIL_E2E=1")
class LocalAnvilIntegrationTest(unittest.TestCase):
    def test_complete_local_keeper_lifecycle(self) -> None:
        repo = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            result = LocalAnvilE2E(
                repo, output,
                anvil_path=Path(shutil.which("anvil") or "/Users/mac/.foundry/bin/anvil"),
                forge_path=Path(shutil.which("forge") or "/Users/mac/.foundry/bin/forge"),
            ).run()
            deployment = json.loads((output / "deployment.json").read_text())
            self.assertEqual(set(deployment["attestations"]), {"controller", "juniorVault", "seniorVault", "usdVault"})
            self.assertEqual(set(deployment["identities"]), set(FULL_ADDRESS_KEYS))
            self.assertEqual(deployment["schemaVersion"], 2)
            health = json.loads((output / "keeper.live.health.json").read_text())
            self.assertEqual(health["status"], "healthy")
            self.assertFalse(health["pendingSubmission"])
            self.assertEqual(health["lastHardErrorCount"], 0)
            self.assertEqual(health["alertCounts"], {})
            metrics = (output / "keeper.live.metrics.prom").read_text()
            self.assertIn('event="submitted"} 4', metrics)
            self.assertIn('event="receipt_confirmed"} 4', metrics)
            events = [json.loads(line) for line in (output / "keeper-events.jsonl").read_text().splitlines()]
            snapshots = [event for event in events if event.get("event") == "snapshot"]
            self.assertTrue(any(len(event.get("verifiedAttestations", {})) == 4 for event in snapshots))
            self.assertFalse((output / "keeper.live.alerts.jsonl").exists())
        self.assertEqual(result.dry_run_task, "controller_rebalance")
        self.assertTrue(result.idle_after_rebalance)
        self.assertGreaterEqual(result.rpc_failovers, 1)
        self.assertEqual(
            [entry["task"] for entry in result.submitted],
            ["controller_rebalance", "controller_upkeep", "controller_upkeep", "controller_rollover"],
        )


if __name__ == "__main__":
    unittest.main()
