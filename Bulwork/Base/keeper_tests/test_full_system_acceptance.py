from __future__ import annotations

import argparse
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

from keeper.full_system_acceptance import ACCEPTANCE_CHAIN_ID, run


@unittest.skipUnless(
    os.environ.get("RUN_FULL_SYSTEM_ACCEPTANCE") == "1",
    "set RUN_FULL_SYSTEM_ACCEPTANCE=1",
)
class FullSystemAcceptanceIntegrationTest(unittest.TestCase):
    def test_fresh_deployment_frontend_keeper_and_full_exit_rehearsal(self) -> None:
        repo = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            report = run(
                argparse.Namespace(
                    repo_root=str(repo),
                    output_dir=directory,
                    anvil=shutil.which("anvil") or "/Users/mac/.foundry/bin/anvil",
                    forge=shutil.which("forge") or "/Users/mac/.foundry/bin/forge",
                    npm="npm",
                )
            )
            stored = json.loads(
                (Path(directory) / "full-system-acceptance.json").read_text(encoding="utf-8")
            )
        self.assertEqual(report, stored)
        self.assertEqual(report["status"], "PASS")
        self.assertEqual(report["chainId"], ACCEPTANCE_CHAIN_ID)
        self.assertEqual(report["deploymentComponents"], 24)
        # Both wallet flows guard the JR exit with one exact note approval.
        self.assertEqual(report["frontend"]["transactionCounts"]["protocolWallet"], 5)
        self.assertEqual(report["frontend"]["transactionCounts"]["directVault"], 15)
        self.assertEqual(report["frontend"]["totalTransactions"], 34)
        self.assertEqual(
            [entry["task"] for entry in report["keeper"]["submitted"]],
            ["controller_rebalance", "controller_upkeep", "controller_upkeep", "controller_rollover"],
        )
        self.assertEqual(report["safetyBoundary"]["publicTransactions"], 0)


if __name__ == "__main__":
    unittest.main()
