#!/usr/bin/env python3
"""Build the deterministic, secret-free external-audit file manifest."""

from __future__ import annotations

import hashlib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "audit-package" / "MANIFEST.sha256"
CODE_ROOTS = ("src", "test", "script", "keeper", "keeper_tests", "config")
ROOT_FILES = ("foundry.toml",)
KEY_FILES = (
    "audit-package/README_ZH.md",
    "docs/AUDIT_READINESS.md",
    "docs/CONTROLLER_SIZE_REFACTOR.md",
    "docs/EXTERNAL_AUDIT_HANDOFF_ZH.md",
    "docs/GOVERNANCE_HANDOVER.md",
    "docs/LOCAL_FULL_PROTOCOL_DEPLOYMENT.md",
    "docs/TARGET_DIVERGENCE_DECISIONS_ZH.md",
    "evidence/AUDIT_CANDIDATE_ACCEPTANCE_20261129.md",
    "evidence/PRE_AUDIT_SECURITY_CLOSURE_20261201.md",
    "evidence/GOVERNANCE_MONITORING_REHEARSAL_20261201.md",
    "evidence/governance-monitoring-rehearsal-20261201.json",
    "evidence/USD_VAULT_UPKEEP_MIN_SIZE_CLOSURE_ZH.md",
    "evidence/usd-vault-upkeep-min-size-closure.json",
    "evidence/probe-tests/UsdVaultPhase4RebalanceCapacityProbe.t.sol",
    "evidence/target-divergence-decisions.json",
    "evidence/target-final-function-coverage.json",
    "evidence/audit-drill-20261201/keeper-soak-result.json",
    "evidence/audit-drill-20261201/anvil-result.json",
    "evidence/audit-drill-20261201/anvil-deployment.json",
    "evidence/audit-drill-20261201/keeper-health.json",
    "evidence/audit-drill-20261201/keeper-metrics.prom",
    "evidence/audit-drill-20261201/keeper-alerts.jsonl",
    "evidence/audit-drill-20261201-upkeep-fix/anvil-result.json",
    "evidence/audit-drill-20261201-upkeep-fix/keeper-events.jsonl",
    "evidence/audit-drill-20261201-upkeep-fix/keeper-health.json",
    "evidence/audit-drill-20261201-upkeep-fix/keeper-metrics.prom",
)
FORBIDDEN_PARTS = {".env", ".keeper", ".git", "cache", "out", "__pycache__", "docs/diagrams"}


def allowed(path: Path) -> bool:
    relative = path.relative_to(ROOT).as_posix()
    if relative == OUTPUT.relative_to(ROOT).as_posix():
        return False
    if relative == "docs/diagrams" or relative.startswith("docs/diagrams/"):
        return False
    if path.suffix == ".pyc" or path.name == ".DS_Store":
        return False
    return not any(part in FORBIDDEN_PARTS for part in path.relative_to(ROOT).parts)


def selected_files() -> list[Path]:
    files: set[Path] = set()
    for root_name in CODE_ROOTS:
        root = ROOT / root_name
        if root.exists():
            files.update(path for path in root.rglob("*") if path.is_file() and allowed(path))
    for relative in (*ROOT_FILES, *KEY_FILES):
        path = ROOT / relative
        if not path.is_file():
            raise SystemExit(f"missing audit-package input: {relative}")
        if allowed(path):
            files.add(path)
    return sorted(files, key=lambda path: path.relative_to(ROOT).as_posix())


def main() -> None:
    lines: list[str] = []
    for path in selected_files():
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        lines.append(f"{digest}  {path.relative_to(ROOT).as_posix()}")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text("\n".join(lines) + "\n")
    print(f"Wrote {len(lines)} audit-package hashes to {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
