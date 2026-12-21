from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from .full_system_acceptance import run as run_full_system_acceptance
from .local_anvil import _atomic_json
from .soak import run_soak as run_keeper_soak


DEFAULT_SEEDS = (20261201, 20261202, 20261203)
DEFAULT_INVARIANT_RUNS = 256
DEFAULT_INVARIANT_DEPTH = 128
DEFAULT_KEEPER_CYCLES = 10_000
DEFAULT_ACCEPTANCE_REPETITIONS = 2

INVARIANT_PATH = "test/FullProtocolStatefulInvariant.t.sol"
FAULT_SUITES = (
    "test/UnderlyingPerpVaultRealIntegration.t.sol",
    "test/UsdVaultRebalanceExecution.t.sol",
    "test/PairRouter.t.sol",
)

_INVARIANT_ROW = re.compile(
    r"^\|\s*(?P<contract>[^|]+?)\s*\|\s*(?P<selector>[^|]+?)\s*\|\s*"
    r"(?P<calls>\d+)\s*\|\s*(?P<reverts>\d+)\s*\|\s*(?P<discards>\d+)\s*\|$"
)


def parse_invariant_stats(output: str, handler: str = "FullProtocolStatefulHandler") -> dict[str, Any]:
    actions: dict[str, dict[str, int]] = {}
    for line in output.splitlines():
        match = _INVARIANT_ROW.match(line.strip())
        if match is None or match.group("contract").strip() != handler:
            continue
        selector = match.group("selector").strip()
        actions[selector] = {
            "calls": int(match.group("calls")),
            "reverts": int(match.group("reverts")),
            "discards": int(match.group("discards")),
        }
    if not actions:
        raise AssertionError(f"no invariant call rows found for {handler}")
    return {
        "handler": handler,
        "actions": dict(sorted(actions.items())),
        "totalCalls": sum(entry["calls"] for entry in actions.values()),
        "totalReverts": sum(entry["reverts"] for entry in actions.values()),
        "totalDiscards": sum(entry["discards"] for entry in actions.values()),
    }


def _run_logged(
    command: list[str],
    *,
    cwd: Path,
    log_path: Path,
    env: dict[str, str] | None = None,
    timeout: int = 7_200,
) -> dict[str, Any]:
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
    return {"status": "PASS", "command": command, "log": str(log_path)}


def _run_fault_suites(repo_root: Path, output_dir: Path, forge: str) -> list[dict[str, Any]]:
    results = []
    for path in FAULT_SUITES:
        results.append(
            _run_logged(
                [forge, "test", "--offline", "--match-path", path, "-vv"],
                cwd=repo_root,
                log_path=output_dir / "logs" / f"fault-{Path(path).stem}.log",
            )
        )
    return results


def _reused_forge_result(log_path: Path) -> dict[str, Any]:
    output = log_path.read_text(encoding="utf-8")
    if "Suite result: ok." not in output or "0 failed" not in output:
        raise AssertionError(f"cannot reuse unsuccessful Forge log {log_path}")
    return {"status": "PASS", "command": [], "log": str(log_path), "reused": True}


def _run_or_reuse_fault_suites(
    repo_root: Path, output_dir: Path, forge: str, reuse_existing: bool
) -> list[dict[str, Any]]:
    if not reuse_existing:
        return _run_fault_suites(repo_root, output_dir, forge)
    log_paths = [output_dir / "logs" / f"fault-{Path(path).stem}.log" for path in FAULT_SUITES]
    if all(path.exists() for path in log_paths):
        return [_reused_forge_result(path) for path in log_paths]
    return _run_fault_suites(repo_root, output_dir, forge)


def _run_invariants(
    repo_root: Path,
    output_dir: Path,
    forge: str,
    seeds: tuple[int, ...],
    runs: int,
    depth: int,
    reuse_existing: bool,
) -> list[dict[str, Any]]:
    results = []
    for seed in seeds:
        environment = os.environ.copy()
        environment.update(
            {
                "FOUNDRY_INVARIANT_RUNS": str(runs),
                "FOUNDRY_INVARIANT_DEPTH": str(depth),
                "FOUNDRY_FUZZ_SEED": str(seed),
            }
        )
        log_path = output_dir / "logs" / f"protocol-invariant-{seed}.log"
        if reuse_existing and log_path.exists():
            command_result = _reused_forge_result(log_path)
        else:
            command_result = _run_logged(
                [forge, "test", "--offline", "--match-path", INVARIANT_PATH, "-vv"],
                cwd=repo_root,
                log_path=log_path,
                env=environment,
            )
        stats = parse_invariant_stats(log_path.read_text(encoding="utf-8"))
        expected_calls = runs * depth
        if stats["totalCalls"] != expected_calls:
            raise AssertionError(
                f"seed {seed}: expected {expected_calls} invariant calls, got {stats['totalCalls']}"
            )
        results.append({"seed": seed, "runs": runs, "depth": depth, **command_result, **stats})
    return results


def _run_keeper_soaks(
    output_dir: Path, seeds: tuple[int, ...], cycles: int, reuse_existing: bool
) -> list[dict[str, Any]]:
    results = []
    for seed in seeds:
        result_path = output_dir / "keeper" / f"{seed}.json"
        if reuse_existing and result_path.exists():
            result = json.loads(result_path.read_text(encoding="utf-8"))
            if result.get("cyclesRequested") != cycles:
                raise AssertionError(f"Keeper soak cycle mismatch in {result_path}")
        else:
            result = run_keeper_soak(cycles, seed, output_dir / "keeper" / str(seed))
        if not result["passed"]:
            raise AssertionError(f"Keeper soak failed for seed {seed}")
        _atomic_json(result_path, result)
        results.append(result)
    return results


def _run_acceptance_repetitions(
    repo_root: Path,
    output_dir: Path,
    repetitions: int,
    *,
    anvil: str,
    forge: str,
    npm: str,
    reuse_existing: bool,
) -> list[dict[str, Any]]:
    results = []
    for index in range(repetitions):
        repetition_dir = output_dir / "acceptance" / str(index + 1)
        result_path = repetition_dir / "full-system-acceptance.json"
        if reuse_existing and result_path.exists():
            result = json.loads(result_path.read_text(encoding="utf-8"))
        else:
            result = run_full_system_acceptance(
                argparse.Namespace(
                    repo_root=str(repo_root),
                    output_dir=str(repetition_dir),
                    anvil=anvil,
                    forge=forge,
                    npm=npm,
                )
            )
        if result["status"] != "PASS":
            raise AssertionError(f"acceptance repetition {index + 1} failed")
        results.append(result)
    return results


def run(args: argparse.Namespace) -> dict[str, Any]:
    repo_root = Path(args.repo_root).resolve()
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    seeds = tuple(args.seed)
    if not seeds:
        raise ValueError("at least one deterministic seed is required")
    if args.invariant_runs < 1 or args.invariant_depth < 1:
        raise ValueError("invariant runs and depth must be positive")
    if args.keeper_cycles < 100:
        raise ValueError("Keeper soak cycles must be at least 100")
    if args.acceptance_repetitions < 0:
        raise ValueError("acceptance repetitions cannot be negative")

    forge = str(Path(args.forge).resolve())
    fault_suites = _run_or_reuse_fault_suites(
        repo_root, output_dir, forge, args.reuse_existing
    )
    invariant_results = _run_invariants(
        repo_root,
        output_dir,
        forge,
        seeds,
        args.invariant_runs,
        args.invariant_depth,
        args.reuse_existing,
    )
    keeper_results = _run_keeper_soaks(
        output_dir, seeds, args.keeper_cycles, args.reuse_existing
    )
    acceptance_results = _run_acceptance_repetitions(
        repo_root,
        output_dir,
        args.acceptance_repetitions,
        anvil=args.anvil,
        forge=args.forge,
        npm=args.npm,
        reuse_existing=args.reuse_existing,
    )

    repository_head = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=repo_root, text=True
    ).strip()
    report = {
        "schemaVersion": 1,
        "classification": "LOCAL-CLEANROOM/BNB-DESIGN/LONG-DURATION-SOAK",
        "status": "PASS",
        "repositoryHead": repository_head,
        "worktreeState": "UNCOMMITTED-SOAK-HARNESS",
        "seeds": list(seeds),
        "faultSuites": fault_suites,
        "protocolInvariant": {
            "runsPerSeed": args.invariant_runs,
            "depthPerRun": args.invariant_depth,
            "totalCalls": sum(result["totalCalls"] for result in invariant_results),
            "totalReverts": sum(result["totalReverts"] for result in invariant_results),
            "totalDiscards": sum(result["totalDiscards"] for result in invariant_results),
            "results": invariant_results,
        },
        "keeper": {
            "cyclesPerSeed": args.keeper_cycles,
            "totalCycles": args.keeper_cycles * len(seeds),
            "sendAttempts": sum(result["main"]["sendAttempts"] for result in keeper_results),
            "confirmed": sum(result["main"]["confirmed"] for result in keeper_results),
            "reverted": sum(result["main"]["reverted"] for result in keeper_results),
            "rpcFailovers": sum(result["main"]["rpcFailovers"] for result in keeper_results),
            "restarts": sum(result["main"]["restarts"] for result in keeper_results),
            "results": keeper_results,
        },
        "fullSystemAcceptance": {
            "repetitions": args.acceptance_repetitions,
            "frontendTransactions": sum(
                result["frontend"]["totalTransactions"] for result in acceptance_results
            ),
            "keeperTransactions": sum(
                len(result["keeper"]["submitted"]) for result in acceptance_results
            ),
            "results": acceptance_results,
        },
        "safetyBoundary": {
            "loopbackOnly": True,
            "privateKeysRead": 0,
            "signaturesRequested": 0,
            "publicTransactions": 0,
            "targetConfirmed": False,
        },
    }
    _atomic_json(output_dir / "release-soak.json", report)
    return report


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description="Run deterministic protocol, Keeper and full-stack release soak campaigns"
    )
    result.add_argument("--repo-root", default=".")
    result.add_argument("--output-dir", default=".keeper/release-soak")
    result.add_argument("--seed", type=int, action="append", default=None)
    result.add_argument("--invariant-runs", type=int, default=DEFAULT_INVARIANT_RUNS)
    result.add_argument("--invariant-depth", type=int, default=DEFAULT_INVARIANT_DEPTH)
    result.add_argument("--keeper-cycles", type=int, default=DEFAULT_KEEPER_CYCLES)
    result.add_argument(
        "--acceptance-repetitions", type=int, default=DEFAULT_ACCEPTANCE_REPETITIONS
    )
    result.add_argument("--anvil", default="/Users/mac/.foundry/bin/anvil")
    result.add_argument("--forge", default="/Users/mac/.foundry/bin/forge")
    result.add_argument("--npm", default="npm")
    result.add_argument(
        "--reuse-existing",
        action="store_true",
        help="resume from previously successful Forge, Keeper and acceptance artifacts",
    )
    return result


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    if args.seed is None:
        args.seed = list(DEFAULT_SEEDS)
    try:
        report = run(args)
        print(json.dumps(report, indent=2, sort_keys=True))
        return 0
    except (OSError, ValueError, RuntimeError, AssertionError, subprocess.SubprocessError) as exc:
        print(
            json.dumps(
                {
                    "classification": "LOCAL-CLEANROOM/BNB-DESIGN/LONG-DURATION-SOAK",
                    "status": "FAIL",
                    "error": str(exc),
                },
                sort_keys=True,
            )
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
