from __future__ import annotations

import argparse
import ipaddress
import json
import os
import re
import socket
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

from .config import load_config
from .attestation import observe_contract_identity
from .engine import KeeperEngine
from .observability import KeeperObserver
from .rpc import HttpJsonRpcClient, RpcPool
from .signer import ExternalSignerClient
from .state import KeeperState


LOCAL_ADMIN = "0x00000000000000000000000000000000000A11cE"
CHAIN_ID = 31_337
GENESIS_TIMESTAMP = 1_800_000_000
NEXT_ISSUE_TIMESTAMP = 1_800_558_000
FIRST_STALE_TIMESTAMP = 1_801_767_600
ADDRESS_KEYS = ("controller", "jrVault", "srVault", "usdVault")
FULL_ADDRESS_KEYS = (
    "underlying",
    "underlyingOracle",
    "usd",
    "usdOracle",
    "manager",
    "issuer",
    "controller",
    "feePolicy",
    "canonicalBalancer",
    "rolloverPlanGuard",
    "genesisSeeder",
    "perpSr",
    "perpJr",
    "firstBondSr",
    "firstBondJr",
    "jrVault",
    "srVault",
    "usdVault",
    "usdRouter",
    "underlyingRouter",
    "pairRouter",
    "dexPool",
    "dexStrategy",
    "inventory",
)
PROXY_KEYS = frozenset({"manager", "issuer", "controller", "feePolicy", "jrVault", "srVault", "usdVault"})
ADDRESS_RE = re.compile(
    rf"\b({'|'.join(FULL_ADDRESS_KEYS)})\s*:?[ \t]+(0x[0-9a-fA-F]{{40}})\b"
)
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def require_loopback_rpc(url: str) -> None:
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("local E2E RPC must be an HTTP(S) loopback URL")
    try:
        address = ipaddress.ip_address(parsed.hostname)
    except ValueError as exc:
        raise ValueError("local E2E RPC must use a literal loopback IP") from exc
    if not address.is_loopback:
        raise ValueError("local E2E refuses every non-loopback RPC")


def parse_deployment_log(output: str) -> dict[str, str]:
    clean = ANSI_RE.sub("", output)
    addresses = {match.group(1): match.group(2) for match in ADDRESS_RE.finditer(clean)}
    missing = sorted(set(ADDRESS_KEYS) - set(addresses))
    if missing:
        raise ValueError("deployment output is missing addresses: " + ", ".join(missing))
    return addresses


def _atomic_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def write_keeper_config(
    path: Path,
    *,
    rpc_urls: list[str],
    submit_rpc_url: str | None,
    addresses: dict[str, str | None],
    state_file: Path,
    live: bool,
    deployment_id: str = "local-anvil-e2e",
    submission_mode: str | None = None,
    attestations: dict[str, dict[str, str]] | None = None,
    chain_id: int = CHAIN_ID,
) -> None:
    for url in rpc_urls:
        require_loopback_rpc(url)
    if submit_rpc_url:
        require_loopback_rpc(submit_rpc_url)
    contracts = {
        "controller": addresses.get("controller"),
        "juniorVault": addresses.get("juniorVault") or addresses.get("jrVault"),
        "seniorVault": addresses.get("seniorVault") or addresses.get("srVault"),
        "usdVault": addresses.get("usdVault"),
    }
    _atomic_json(
        path,
        {
            "schemaVersion": 1,
            "chainId": chain_id,
            "readRpcUrls": rpc_urls,
            "submitRpcUrl": submit_rpc_url,
            "submissionMode": submission_mode or ("local-unlocked" if submit_rpc_url else "disabled"),
            "from": LOCAL_ADMIN,
            "contracts": contracts,
            "deployment": {"id": deployment_id, "attestations": attestations or {}},
            "stateFile": str(state_file),
            "observability": {
                "healthFile": str(path.parent / f"{path.stem}.health.json"),
                "metricsFile": str(path.parent / f"{path.stem}.metrics.prom"),
                "alertsFile": str(path.parent / f"{path.stem}.alerts.jsonl"),
                "alertCooldownSec": 0,
                "pendingWarningSec": 60,
                "pendingCriticalSec": 300,
            },
            "live": live,
            "pollIntervalSec": 0,
            "confirmations": 1,
            "gasMultiplierBps": 12_000,
            "maxGas": 15_000_000,
            "rpcTimeoutSec": 2,
            "readRpcAttempts": max(2, len(rpc_urls)),
            "retryBaseDelaySec": 0.01,
        },
    )


def collect_attestations(rpc: HttpJsonRpcClient, addresses: dict[str, str]) -> dict[str, dict[str, str]]:
    block_tag = rpc.request("eth_blockNumber", [])
    key_map = {
        "controller": "controller",
        "juniorVault": "jrVault",
        "seniorVault": "srVault",
        "usdVault": "usdVault",
    }
    attestations: dict[str, dict[str, str]] = {}
    for config_key, deployment_key in key_map.items():
        proxy = addresses[deployment_key]
        observed = observe_contract_identity(rpc, proxy, block_tag)
        attestations[config_key] = {
            "proxyCodeHash": observed.proxy_code_hash,
            "implementation": observed.implementation,
            "implementationCodeHash": observed.implementation_code_hash,
        }
    return attestations


def collect_deployment_identities(rpc: HttpJsonRpcClient, addresses: dict[str, str]) -> dict[str, dict[str, Any]]:
    missing = sorted(set(FULL_ADDRESS_KEYS) - set(addresses))
    if missing:
        raise ValueError("full deployment output is missing addresses: " + ", ".join(missing))
    block_tag = rpc.request("eth_blockNumber", [])
    identities: dict[str, dict[str, Any]] = {}
    for key in FULL_ADDRESS_KEYS:
        address = addresses[key]
        code = rpc.request("eth_getCode", [address, block_tag])
        if not isinstance(code, str) or code in ("0x", "0x0") or not re.fullmatch(r"0x[0-9a-fA-F]+", code):
            raise RuntimeError(f"{key} has no runtime code")
        proof = rpc.request("eth_getProof", [address, [], block_tag])
        code_hash = proof.get("codeHash") if isinstance(proof, dict) else None
        if not isinstance(code_hash, str) or not re.fullmatch(r"0x[0-9a-fA-F]{64}", code_hash):
            raise RuntimeError(f"{key} returned an invalid codehash")
        identity: dict[str, Any] = {
            "address": address.lower(),
            "kind": "contract",
            "runtimeCodeHash": code_hash.lower(),
            "runtimeCodeBytes": max((len(code) - 2) // 2, 0),
        }
        if key in PROXY_KEYS:
            observed = observe_contract_identity(rpc, address, block_tag, proxy_code=code, key=key)
            identity.update(
                {
                    "kind": "proxy",
                    "implementation": observed.implementation,
                    "implementationCodeHash": observed.implementation_code_hash,
                    "implementationCodeBytes": observed.implementation_code_bytes,
                }
            )
        identities[key] = identity
    return identities


def build_deployment_manifest(
    rpc: HttpJsonRpcClient,
    rpc_url: str,
    addresses: dict[str, str],
    attestations: dict[str, dict[str, str]],
    chain_id: int = CHAIN_ID,
) -> dict[str, Any]:
    block_tag = rpc.request("eth_blockNumber", [])
    block = rpc.request("eth_getBlockByNumber", [block_tag, False])
    if not isinstance(block, dict) or block.get("number") != block_tag:
        raise RuntimeError("deployment manifest block is inconsistent")
    return {
        "schemaVersion": 2,
        "classification": "LOCAL-CLEANROOM/BNB-DESIGN",
        "chainId": chain_id,
        "rpcUrl": rpc_url,
        "blockNumber": int(block_tag, 16),
        "blockHash": str(block.get("hash", "")).lower(),
        "blockTimestamp": int(str(block.get("timestamp", "0x0")), 16),
        "roles": {"admin": LOCAL_ADMIN, "keeper": LOCAL_ADMIN},
        "contracts": addresses,
        "identities": collect_deployment_identities(rpc, addresses),
        "wiring": {
            "bondSystem": {
                "underlying": addresses["underlying"],
                "underlyingOracle": addresses["underlyingOracle"],
                "manager": addresses["manager"],
                "issuer": addresses["issuer"],
                "firstBondSr": addresses["firstBondSr"],
                "firstBondJr": addresses["firstBondJr"],
                "fixedTermBonds": [
                    {"senior": addresses["firstBondSr"], "junior": addresses["firstBondJr"]}
                ],
            },
            "controller": {
                "underlying": addresses["underlying"],
                "perpSr": addresses["perpSr"],
                "perpJr": addresses["perpJr"],
                "feePolicy": addresses["feePolicy"],
                "planner": addresses["rolloverPlanGuard"],
                "canonicalBalancer": addresses["canonicalBalancer"],
                "issuer": addresses["issuer"],
            },
            "vaults": {
                "usdVault": addresses["usdVault"],
                "juniorVault": addresses["jrVault"],
                "seniorVault": addresses["srVault"],
                "usd": addresses["usd"],
                "usdOracle": addresses["usdOracle"],
                "dexStrategy": addresses["dexStrategy"],
                "inventory": addresses["inventory"],
            },
            "routing": {
                "usdRouter": addresses["usdRouter"],
                "underlyingRouter": addresses["underlyingRouter"],
                "pairRouter": addresses["pairRouter"],
                "dexPool": addresses["dexPool"],
            },
        },
        "attestations": attestations,
    }


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


@dataclass
class LocalAnvilResult:
    deployment: dict[str, str]
    dry_run_task: str
    submitted: list[dict[str, str]]
    idle_after_rebalance: bool
    rpc_failovers: int
    chain_id: int = CHAIN_ID
    product_checks: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "classification": "LOCAL-CLEANROOM/BNB-DESIGN",
            "chainId": self.chain_id,
            "deployment": self.deployment,
            "dryRunTask": self.dry_run_task,
            "submitted": self.submitted,
            "idleAfterRebalance": self.idle_after_rebalance,
            "rpcFailovers": self.rpc_failovers,
            "productChecks": self.product_checks,
        }


class LocalAnvilE2E:
    def __init__(
        self,
        repo_root: Path,
        output_dir: Path,
        *,
        anvil_path: Path = Path("/Users/mac/.foundry/bin/anvil"),
        forge_path: Path = Path("/Users/mac/.foundry/bin/forge"),
        deployment_timeout_sec: int = 1_800,
        chain_id: int = CHAIN_ID,
        post_deploy_hook: Callable[[str, Path], dict[str, Any]] | None = None,
    ):
        self.repo_root = repo_root.resolve()
        self.output_dir = output_dir.resolve()
        self.anvil_path = anvil_path
        self.forge_path = forge_path
        self.deployment_timeout_sec = deployment_timeout_sec
        self.chain_id = chain_id
        self.post_deploy_hook = post_deploy_hook

    def _wait_for_rpc(self, rpc: HttpJsonRpcClient, process: subprocess.Popen[Any]) -> None:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError("Anvil exited before its RPC became ready")
            try:
                if int(rpc.request("eth_chainId", []), 16) == self.chain_id:
                    return
            except Exception:
                time.sleep(0.05)
        raise TimeoutError("Anvil RPC did not become ready")

    @staticmethod
    def _set_timestamp(rpc: HttpJsonRpcClient, timestamp: int) -> None:
        rpc.request("evm_setNextBlockTimestamp", [timestamp])
        rpc.request("evm_mine", [])

    @staticmethod
    def _engine(config_path: Path, events: list[dict[str, Any]], *, allow_broadcast: bool) -> KeeperEngine:
        config = load_config(config_path)
        observer = KeeperObserver(config, stream=events.append)
        clients = [HttpJsonRpcClient(url, config.rpc_timeout_sec) for url in config.read_rpc_urls]
        pool = RpcPool(
            clients,
            on_failover=lambda attempt: events.append(
                {"event": "rpc_failover", "endpoint": attempt.endpoint, "error": attempt.error}
            ),
            max_attempts=config.read_rpc_attempts,
            base_backoff_sec=config.retry_base_delay_sec,
        )
        submitter = None
        if config.submit_rpc_url:
            transport = HttpJsonRpcClient(config.submit_rpc_url, config.rpc_timeout_sec)
            submitter = ExternalSignerClient(transport, config.from_address, config.submission_mode)
            observer.emit(submitter.preflight(config.chain_id).to_event(config.submission_mode))
        return KeeperEngine(
            config,
            pool,
            KeeperState(config.state_file),
            submit_rpc=submitter,
            allow_broadcast=allow_broadcast,
            emit=observer.emit,
        )

    @staticmethod
    def _submit_and_confirm(engine: KeeperEngine, expected_task: str) -> dict[str, str]:
        submitted = engine.run_cycle()
        if submitted["status"] != "submitted" or submitted["event"].get("task") != expected_task:
            raise AssertionError(f"expected {expected_task} submission, got {submitted}")
        for _ in range(5):
            confirmation = engine.run_cycle()
            if confirmation["status"] == "receipt_confirmed":
                return {"task": expected_task, "txHash": submitted["event"]["txHash"]}
            if confirmation["status"] != "receipt_pending":
                raise AssertionError(f"unexpected confirmation result: {confirmation}")
            time.sleep(0.05)
        raise AssertionError(f"receipt did not confirm for {expected_task}")

    def _deploy(self, rpc_url: str) -> tuple[dict[str, str], str]:
        command = [
            str(self.forge_path),
            "script",
            "script/DeployGenesisLocal.s.sol:DeployGenesisLocal",
            "--rpc-url",
            rpc_url,
            "--broadcast",
            "--unlocked",
            "--sender",
            LOCAL_ADMIN,
            "-vv",
        ]
        environment = os.environ.copy()
        # Some developer shells export a catch-all HTTP proxy without a
        # loopback exception.  Forge honours those variables, which would send
        # this explicitly local RPC through the proxy and produce a misleading
        # HTTP 502.  Keep the E2E's transport boundary local as well as its URL.
        environment["NO_PROXY"] = "127.0.0.1,localhost"
        environment["no_proxy"] = "127.0.0.1,localhost"
        completed = subprocess.run(
            command,
            cwd=self.repo_root,
            env=environment,
            text=True,
            capture_output=True,
            timeout=self.deployment_timeout_sec,
            check=False,
        )
        output = completed.stdout + completed.stderr
        (self.output_dir / "forge-deployment.log").write_text(output, encoding="utf-8")
        if completed.returncode != 0:
            raise RuntimeError(f"local deployment failed with exit code {completed.returncode}")
        return parse_deployment_log(output), output

    def run(self) -> LocalAnvilResult:
        self.output_dir.mkdir(parents=True, exist_ok=True)
        rpc_port = _free_port()
        bad_port = _free_port()
        rpc_url = f"http://127.0.0.1:{rpc_port}"
        bad_rpc_url = f"http://127.0.0.1:{bad_port}"
        require_loopback_rpc(rpc_url)
        anvil_log_path = self.output_dir / "anvil.log"
        with anvil_log_path.open("w", encoding="utf-8") as anvil_log:
            process = subprocess.Popen(
                [
                    str(self.anvil_path),
                    "--port",
                    str(rpc_port),
                    "--chain-id",
                    str(self.chain_id),
                    "--timestamp",
                    str(GENESIS_TIMESTAMP),
                    "--auto-impersonate",
                    # The harness never consumes an Anvil signing key.  Keep
                    # the autogenerated mnemonic/private-key banner out of the
                    # evidence directory as an additional safety boundary.
                    "--silent",
                    "--gas-limit",
                    "1000000000",
                ],
                cwd=self.repo_root,
                stdout=anvil_log,
                stderr=subprocess.STDOUT,
                text=True,
            )
            try:
                rpc = HttpJsonRpcClient(rpc_url, 2)
                self._wait_for_rpc(rpc, process)
                rpc.request("anvil_setBalance", [LOCAL_ADMIN, hex(10_000 * 10**18)])
                deployment, _ = self._deploy(rpc_url)
                attestations = collect_attestations(rpc, deployment)
                manifest_path = self.output_dir / "deployment.json"
                manifest = build_deployment_manifest(
                    rpc, rpc_url, deployment, attestations, chain_id=self.chain_id
                )
                _atomic_json(manifest_path, manifest)
                product_checks = None
                if self.post_deploy_hook is not None:
                    product_checks = self.post_deploy_hook(rpc_url, manifest_path)
                    _atomic_json(self.output_dir / "product-checks.json", product_checks)

                dry_config_path = self.output_dir / "keeper.dry.json"
                live_config_path = self.output_dir / "keeper.live.json"
                dry_state_path = self.output_dir / "dry-state.json"
                live_state_path = self.output_dir / "live-state.json"
                controller_state_path = self.output_dir / "controller-only-state.json"
                # Every invocation creates a new ephemeral chain.  A prior
                # interrupted run's single-flight hash cannot be reconciled on
                # that new chain, so reset only this harness's generated state.
                for state_path in (dry_state_path, live_state_path, controller_state_path):
                    _atomic_json(state_path, {"schemaVersion": 1, "pending": {}})
                write_keeper_config(
                    dry_config_path,
                    rpc_urls=[bad_rpc_url, rpc_url],
                    submit_rpc_url=None,
                    addresses=deployment,
                    state_file=dry_state_path,
                    live=False,
                    attestations=attestations,
                    chain_id=self.chain_id,
                )
                write_keeper_config(
                    live_config_path,
                    rpc_urls=[rpc_url],
                    submit_rpc_url=rpc_url,
                    addresses=deployment,
                    state_file=live_state_path,
                    live=True,
                    attestations=attestations,
                    chain_id=self.chain_id,
                )

                events: list[dict[str, Any]] = []
                dry_engine = self._engine(dry_config_path, events, allow_broadcast=False)
                dry = dry_engine.run_cycle()
                dry_task = dry["event"].get("executableTask")
                if dry_task != "controller_rebalance":
                    raise AssertionError(f"expected genesis controller_rebalance, got {dry_task}")

                live_engine = self._engine(live_config_path, events, allow_broadcast=True)
                submitted = [self._submit_and_confirm(live_engine, "controller_rebalance")]

                controller_only_path = self.output_dir / "keeper.controller-only.json"
                write_keeper_config(
                    controller_only_path,
                    rpc_urls=[rpc_url],
                    submit_rpc_url=None,
                    addresses={
                        "controller": deployment["controller"],
                        "juniorVault": None,
                        "seniorVault": None,
                        "usdVault": None,
                    },
                    state_file=controller_state_path,
                    live=False,
                    attestations={"controller": attestations["controller"]},
                    chain_id=self.chain_id,
                )
                controller_idle = self._engine(controller_only_path, events, allow_broadcast=False).run_cycle()
                idle_after_rebalance = controller_idle["event"].get("executableTask") is None
                if not idle_after_rebalance:
                    raise AssertionError("Controller should be idle immediately after rebalance")

                self._set_timestamp(rpc, NEXT_ISSUE_TIMESTAMP)
                submitted.append(self._submit_and_confirm(live_engine, "controller_upkeep"))

                self._set_timestamp(rpc, FIRST_STALE_TIMESTAMP)
                submitted.append(self._submit_and_confirm(live_engine, "controller_upkeep"))
                submitted.append(self._submit_and_confirm(live_engine, "controller_rollover"))

                result = LocalAnvilResult(
                    deployment=deployment,
                    dry_run_task=dry_task,
                    submitted=submitted,
                    idle_after_rebalance=idle_after_rebalance,
                    rpc_failovers=sum(1 for event in events if event.get("event") == "rpc_failover"),
                    chain_id=self.chain_id,
                    product_checks=product_checks,
                )
                _atomic_json(self.output_dir / "result.json", result.to_dict())
                with (self.output_dir / "keeper-events.jsonl").open("w", encoding="utf-8") as handle:
                    for event in events:
                        handle.write(json.dumps(event, separators=(",", ":"), sort_keys=True) + "\n")
                return result
            finally:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Run the clean-room Keeper against an ephemeral local Anvil")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--output-dir", default=".keeper/anvil-e2e")
    parser.add_argument("--anvil", default="/Users/mac/.foundry/bin/anvil")
    parser.add_argument("--forge", default="/Users/mac/.foundry/bin/forge")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    runner = LocalAnvilE2E(
        Path(args.repo_root),
        Path(args.output_dir),
        anvil_path=Path(args.anvil),
        forge_path=Path(args.forge),
    )
    result = runner.run()
    print(json.dumps(result.to_dict(), indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
