from __future__ import annotations

import argparse
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any

from .local_anvil import LocalAnvilE2E, _atomic_json


ACCEPTANCE_CHAIN_ID = 31_337
LIFECYCLE_TESTS = (
    "test/FullProtocolDeploymentLifecycle.t.sol",
    "test/FullProtocolThreeVaultLifecycle.t.sol",
    "test/OperationalStatefulInvariant.t.sol",
)
FRONTEND_CHECKS = (
    ("protocol-wallet", "protocol-wallet-check", "local-protocol-wallet-lifecycle.json"),
    ("router-dex", "router-dex-check", "local-router-dex-lifecycle.json"),
    ("direct-vault", "direct-vault-wallet-check", "local-direct-vault-wallet-matrix.json"),
)


def _run_logged(
    command: list[str],
    *,
    cwd: Path,
    log_path: Path,
    env: dict[str, str] | None = None,
    timeout: int = 1_800,
) -> dict[str, Any]:
    started = time.monotonic()
    completed = subprocess.run(
        command,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=timeout,
        check=False,
    )
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text(completed.stdout, encoding="utf-8")
    if completed.returncode != 0:
        raise RuntimeError(
            f"command failed ({completed.returncode}): {' '.join(command)}; see {log_path}"
        )
    return {
        "command": command,
        "durationSec": round(time.monotonic() - started, 3),
        "log": str(log_path),
        "status": "PASS",
    }


def _read_report(path: Path) -> dict[str, Any]:
    report = json.loads(path.read_text(encoding="utf-8"))
    if report.get("classification") != "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION":
        raise AssertionError(f"unexpected evidence classification in {path}")
    if report.get("chainId") != ACCEPTANCE_CHAIN_ID:
        raise AssertionError(f"unexpected chain ID in {path}")
    return report


def run_frontend_checks(
    repo_root: Path,
    output_dir: Path,
    rpc_url: str,
    manifest_path: Path,
    *,
    npm_path: str = "npm",
) -> dict[str, Any]:
    frontend_root = repo_root / "frontend"
    evidence_dir = output_dir / "frontend-evidence"
    evidence_dir.mkdir(parents=True, exist_ok=True)
    environment = os.environ.copy()
    environment.update(
        {
            "FRONTEND_DEPLOYMENT_MANIFEST": str(manifest_path),
            "FRONTEND_RPC_URL": rpc_url,
            "FRONTEND_EVIDENCE_DIR": str(evidence_dir),
            "FRONTEND_EXPECTED_CHAIN_ID": str(ACCEPTANCE_CHAIN_ID),
        }
    )

    checks: list[dict[str, Any]] = []
    reports: dict[str, dict[str, Any]] = {}
    for name, npm_script, report_name in FRONTEND_CHECKS:
        checks.append(
            _run_logged(
                [npm_path, "run", npm_script],
                cwd=frontend_root,
                log_path=output_dir / "logs" / f"frontend-{name}.log",
                env=environment,
            )
        )
        reports[name] = _read_report(evidence_dir / report_name)

    transaction_counts = {
        "protocolWallet": reports["protocol-wallet"]["transactionCount"],
        "routerDex": len(reports["router-dex"]["browser"]["sentTransactions"]),
        "directVault": len(reports["direct-vault"]["sentTransactions"]),
    }
    swaps = reports["router-dex"]["browser"]["sentTransactions"]
    operations = [tx["selector"] for tx in swaps if tx["selector"] != "0x095ea7b3"]
    expected_operations = [
        "0xce999bb0", "0xbc944eae", "0x04d4c70c", "0x1666f5e8",
        "0x13297e55", "0x62c73c62", "0x13297e55", "0x62c73c62",
    ]
    if operations != expected_operations:
        raise AssertionError(f"unexpected router operations: {operations}")
    # The protected JR in-kind withdrawal adds exactly one approval for the notes.
    direct = reports["direct-vault"]["sentTransactions"]
    jr = [i for i, tx in enumerate(direct) if tx["selector"] == "0x3b0b8ad8"]
    if len(jr) != 1 or jr[0] == 0 or direct[jr[0]-1]["selector"] != "0x095ea7b3":
        raise AssertionError("protected junior withdrawal or its note approval missing")
    wallet = reports["protocol-wallet"]["transactions"]
    if [tx["selector"] for tx in wallet] != [
        "0x095ea7b3", "0x095ea7b3", "0xe2bbb158", "0x095ea7b3", "0x3b0b8ad8",
    ]:
        raise AssertionError("unexpected protocol wallet actions")
    expected = {"protocolWallet": 5, "routerDex": 14, "directVault": 15}
    if transaction_counts != expected:
        raise AssertionError(f"unexpected frontend transaction matrix: {transaction_counts}")

    return {
        "classification": "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION",
        "status": "PASS",
        "chainId": ACCEPTANCE_CHAIN_ID,
        "checks": checks,
        "transactionCounts": transaction_counts,
        "totalTransactions": sum(transaction_counts.values()),
        "evidenceDir": str(evidence_dir),
    }


def run(args: argparse.Namespace) -> dict[str, Any]:
    repo_root = Path(args.repo_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    forge_path = str(Path(args.forge).resolve())

    lifecycle_results = []
    for test_path in LIFECYCLE_TESTS:
        lifecycle_results.append(
            _run_logged(
                [forge_path, "test", "--offline", "--match-path", test_path, "-vv"],
                cwd=repo_root,
                log_path=output_dir / "logs" / f"{Path(test_path).stem}.log",
            )
        )

    def post_deploy(rpc_url: str, manifest_path: Path) -> dict[str, Any]:
        return run_frontend_checks(
            repo_root,
            output_dir,
            rpc_url,
            manifest_path,
            npm_path=args.npm,
        )

    runner = LocalAnvilE2E(
        repo_root,
        output_dir,
        anvil_path=Path(args.anvil),
        forge_path=Path(args.forge),
        chain_id=ACCEPTANCE_CHAIN_ID,
        post_deploy_hook=post_deploy,
    )
    local_result = runner.run()
    # A source archive has no Git identity. Do not attribute the rehearsal
    # to an unrelated parent checkout, or hide errors in an actual checkout.
    repository_head = None
    if (repo_root / ".git").exists():
        repository_head = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=repo_root, text=True
        ).strip()
    report = {
        "schemaVersion": 1,
        "classification": "LOCAL-CLEANROOM/BNB-DESIGN/FULL-SYSTEM-REHEARSAL",
        "status": "PASS",
        "repositoryHead": repository_head,
        "chainId": ACCEPTANCE_CHAIN_ID,
        "lifecycleTests": lifecycle_results,
        "deploymentComponents": len(local_result.deployment),
        "frontend": local_result.product_checks,
        "keeper": {
            "dryRunTask": local_result.dry_run_task,
            "submitted": local_result.submitted,
            "idleAfterRebalance": local_result.idle_after_rebalance,
            "rpcFailovers": local_result.rpc_failovers,
        },
        "safetyBoundary": {
            "loopbackOnly": True,
            "privateKeysRead": 0,
            "signaturesRequested": 0,
            "publicTransactions": 0,
        },
    }
    _atomic_json(output_dir / "full-system-acceptance.json", report)
    return report


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description="Run the full clean-room release rehearsal on one ephemeral local deployment"
    )
    result.add_argument("--repo-root", default=".")
    result.add_argument("--output-dir", default=".keeper/full-system-acceptance")
    result.add_argument("--anvil", default="/Users/mac/.foundry/bin/anvil")
    result.add_argument("--forge", default="/Users/mac/.foundry/bin/forge")
    result.add_argument("--npm", default="npm")
    return result


def main(argv: list[str] | None = None) -> int:
    report = run(parser().parse_args(argv))
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
