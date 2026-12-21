"""Persistent loopback-only clean-room devnet for the research frontend.

Unlike ``keeper.local_anvil``, this command deliberately stays alive after deployment so the
read-only frontend can query the independently implemented contracts. It never accepts a remote
RPC URL and Anvil's generated signing material is suppressed from the evidence directory.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import time
from pathlib import Path
from typing import Any

from keeper.local_anvil import (
    GENESIS_TIMESTAMP,
    LOCAL_ADMIN,
    LocalAnvilE2E,
    _atomic_json,
    build_deployment_manifest,
    collect_attestations,
)
from keeper.rpc import HttpJsonRpcClient


RESEARCH_CHAIN_ID = 8_453


def wait_for_rpc(rpc: HttpJsonRpcClient, process: subprocess.Popen[Any], chain_id: int) -> None:
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Anvil exited before its RPC became ready")
        try:
            if int(rpc.request("eth_chainId", []), 16) == chain_id:
                return
        except Exception:
            pass
        time.sleep(0.05)
    raise TimeoutError("research Anvil RPC did not become ready")


def devnet_status(
    *, rpc_url: str, pid: int, chain_id: int, deployment: dict[str, str], running: bool
) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "classification": "LOCAL-CLEANROOM/RESEARCH-DEVNET",
        "chainId": chain_id,
        "rpcUrl": rpc_url,
        "pid": pid,
        "running": running,
        "contracts": deployment,
    }


def run(args: argparse.Namespace) -> int:
    repo_root = Path(args.repo_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    rpc_url = f"http://127.0.0.1:{args.port}"
    log_path = output_dir / "anvil.log"

    with log_path.open("w", encoding="utf-8") as anvil_log:
        process = subprocess.Popen(
            [
                str(Path(args.anvil).resolve()),
                "--host",
                "127.0.0.1",
                "--port",
                str(args.port),
                "--chain-id",
                str(args.chain_id),
                "--timestamp",
                str(GENESIS_TIMESTAMP),
                "--auto-impersonate",
                "--silent",
                "--gas-limit",
                "1000000000",
            ],
            cwd=repo_root,
            stdout=anvil_log,
            stderr=subprocess.STDOUT,
            text=True,
        )

        deployment: dict[str, str] = {}
        try:
            rpc = HttpJsonRpcClient(rpc_url, timeout_sec=2)
            runner = LocalAnvilE2E(
                repo_root,
                output_dir,
                anvil_path=Path(args.anvil),
                forge_path=Path(args.forge),
            )
            wait_for_rpc(rpc, process, args.chain_id)
            rpc.request("anvil_setBalance", [LOCAL_ADMIN, hex(10_000 * 10**18)])
            deployment, _ = runner._deploy(rpc_url)
            attestations = collect_attestations(rpc, deployment)
            manifest = build_deployment_manifest(
                rpc, rpc_url, deployment, attestations, chain_id=args.chain_id
            )
            manifest["preview"] = {
                "classification": "SYNTHETIC-LOCAL",
                "quoteActor": manifest["roles"]["admin"],
                "persistentTransactionsDisabled": True,
                "vaultPairSeed": {
                    "classification": "SYNTHETIC-LOCAL",
                    "underlyingRawUnits": "1000000",
                    "perpRawUnits": "1000000",
                    "method": "LOCAL_FIXTURE_DONATION",
                },
            }
            _atomic_json(output_dir / "deployment.json", manifest)
            _atomic_json(
                output_dir / "status.json",
                devnet_status(
                    rpc_url=rpc_url,
                    pid=process.pid,
                    chain_id=args.chain_id,
                    deployment=deployment,
                    running=True,
                ),
            )
            print(
                json.dumps(
                    {
                        "status": "ready",
                        "rpcUrl": rpc_url,
                        "manifest": str(output_dir / "deployment.json"),
                        "pid": process.pid,
                    },
                    sort_keys=True,
                ),
                flush=True,
            )
            while process.poll() is None:
                time.sleep(0.5)
            raise RuntimeError(f"Anvil exited unexpectedly with code {process.returncode}")
        except KeyboardInterrupt:
            return 0
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            if deployment:
                _atomic_json(
                    output_dir / "status.json",
                    devnet_status(
                        rpc_url=rpc_url,
                        pid=process.pid,
                        chain_id=args.chain_id,
                        deployment=deployment,
                        running=False,
                    ),
                )


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description="Run a persistent loopback-only clean-room research devnet")
    result.add_argument("--repo-root", default=".")
    result.add_argument("--output-dir", default=".keeper/research-devnet")
    result.add_argument("--port", type=int, default=8545)
    result.add_argument("--chain-id", type=int, default=RESEARCH_CHAIN_ID)
    result.add_argument("--anvil", default="/Users/mac/.foundry/bin/anvil")
    result.add_argument("--forge", default="/Users/mac/.foundry/bin/forge")
    return result


def main(argv: list[str] | None = None) -> int:
    return run(parser().parse_args(argv))


if __name__ == "__main__":
    raise SystemExit(main())
