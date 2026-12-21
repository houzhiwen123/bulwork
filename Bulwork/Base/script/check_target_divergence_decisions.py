#!/usr/bin/env python3
"""Fail if the audit decision register drifts from the target coverage ledger."""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
COVERAGE = ROOT / "evidence/target-final-function-coverage.json"
DECISIONS = ROOT / "evidence/target-divergence-decisions.json"
TRACKED = {"CONFIRMED_DIVERGENCE", "UNKNOWN"}


def key(row: dict[str, object]) -> tuple[str, str]:
    return str(row["contract"]), str(row["selector"]).lower()


def main() -> None:
    coverage_bytes = COVERAGE.read_bytes()
    coverage = json.loads(coverage_bytes)
    decisions = json.loads(DECISIONS.read_text())

    expected = {key(row): row for row in coverage["functions"] if row["status"] in TRACKED}
    actual = {key(row): row for row in decisions["entries"]}
    if len(actual) != len(decisions["entries"]):
        raise SystemExit("duplicate contract/selector entry in divergence decision register")
    if expected.keys() != actual.keys():
        missing = sorted(expected.keys() - actual.keys())
        extra = sorted(actual.keys() - expected.keys())
        raise SystemExit(f"decision coverage drift: missing={missing}, extra={extra}")

    policies = decisions["decisionPolicies"]
    for entry_key, row in actual.items():
        target = expected[entry_key]
        if row["targetStatus"] != target["status"]:
            raise SystemExit(f"status drift for {entry_key}: {row['targetStatus']} != {target['status']}")
        if row["signature"] != target["signature"]:
            raise SystemExit(f"signature drift for {entry_key}")
        if row["decision"] not in policies:
            raise SystemExit(f"unknown decision policy for {entry_key}: {row['decision']}")
        if row["blocksStrictOneToOneClaim"] is not True:
            raise SystemExit(f"non-exact row must block strict 1:1 claim: {entry_key}")

    digest = hashlib.sha256(coverage_bytes).hexdigest()
    if decisions["baseline"]["coverageSha256"] != digest:
        raise SystemExit("coverage SHA-256 drift")

    statuses = Counter(row["targetStatus"] for row in actual.values())
    classes = Counter(row["decision"] for row in actual.values())
    approvals = sum(bool(row["ownerApprovalRequired"]) for row in actual.values())
    summary = decisions["summary"]
    checks = {
        "confirmedDivergence": statuses["CONFIRMED_DIVERGENCE"],
        "unknown": statuses["UNKNOWN"],
        "retainSafetyHardeningRecommendations": (
            classes["RETAIN_ASSET_CANONICALITY"]
            + classes["RETAIN_DEPENDENCY_VALIDATION"]
            + classes["RETAIN_STATE_CLEANUP"]
            + classes["RETAIN_FEE_CURVE_VALIDATION"]
        ),
        "economicProfileDecision": classes["ADOPT_TARGET_LIVE_PROFILE"],
        "evidenceBoundUnknowns": classes["BOUND_EVIDENCE_GAP"] + classes["ABI_METADATA_UNKNOWN"],
        "blocksStrictOneToOneClaim": len(actual),
        "pendingOwnerApproval": approvals,
    }
    for field, computed in checks.items():
        if summary[field] != computed:
            raise SystemExit(f"summary drift for {field}: {summary[field]} != {computed}")

    print(
        "Target divergence decisions cover "
        f"{statuses['CONFIRMED_DIVERGENCE']} confirmed divergences and {statuses['UNKNOWN']} unknowns; "
        f"{checks['retainSafetyHardeningRecommendations']} safety recommendations and "
        f"{checks['economicProfileDecision']} economic-profile decision are consistent."
    )


if __name__ == "__main__":
    main()
