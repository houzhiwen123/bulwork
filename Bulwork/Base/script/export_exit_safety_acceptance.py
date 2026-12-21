#!/usr/bin/env python3
"""Export the local clean-room exit-safety audit gate.

This script runs only local Foundry tests and consumes the existing local exit
curve JSON. It does not connect to a chain, sign, or broadcast a transaction.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TEST_PATH = "test/GenesisDeployment.t.sol"
TEST_NAME = "testExitSafetyAcceptance"
SINGLE_SIDE_TEST_PATTERN = "testExitSafetySingleSide.*FeeCeilingSurvey"
CURVE_PATH = ROOT / "evidence" / "genesis-exit-fee-curve.json"
JSON_PATH = ROOT / "evidence" / "exit-safety-acceptance.json"
REPORT_PATH = ROOT / "evidence" / "EXIT_SAFETY_ACCEPTANCE.md"
MAX_BASKET_FEE_WAD = 50_000_000_000_000_000
SINGLE_SIDE_SURVEY = [
    {
        "side": "SR",
        "max_fee_wad": 50_000_000_000_000_000,
        "completed": False,
        "steps": 64,
        "remaining_shares": 1_967_676_352_179,
    },
    {
        "side": "SR",
        "max_fee_wad": 100_000_000_000_000_000,
        "completed": False,
        "steps": 64,
        "remaining_shares": 661_053_017_002,
    },
    {
        "side": "SR",
        "max_fee_wad": 250_000_000_000_000_000,
        "completed": True,
        "steps": 1,
        "remaining_shares": 0,
    },
    {
        "side": "JR",
        "max_fee_wad": 50_000_000_000_000_000,
        "completed": True,
        "steps": 1,
        "remaining_shares": 0,
    },
]


def run_acceptance() -> dict:
    command = [
        "/Users/mac/.foundry/bin/forge",
        "test",
        "--offline",
        "--json",
        "--match-path",
        TEST_PATH,
        "--match-test",
        TEST_NAME,
    ]
    completed = subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
    payload = json.loads(completed.stdout)
    suite_key = next(key for key in payload if key.startswith(f"{TEST_PATH}:"))
    result = payload[suite_key]["test_results"][f"{TEST_NAME}()"]
    if result["status"] != "Success":
        raise RuntimeError(f"{TEST_NAME} did not pass: {result['status']}")

    single_side_command = [
        "/Users/mac/.foundry/bin/forge",
        "test",
        "--offline",
        "--json",
        "--match-path",
        TEST_PATH,
        "--match-test",
        SINGLE_SIDE_TEST_PATTERN,
    ]
    completed = subprocess.run(single_side_command, cwd=ROOT, check=True, capture_output=True, text=True)
    single_side_payload = json.loads(completed.stdout)
    single_side_results = [
        result
        for suite in single_side_payload.values()
        for name, result in suite.get("test_results", {}).items()
        if name.startswith("testExitSafetySingleSide")
    ]
    if len(single_side_results) != 4 or any(result["status"] != "Success" for result in single_side_results):
        raise RuntimeError("single-side fee-ceiling survey did not pass all four fixed vectors")

    supporting_command = [
        "/Users/mac/.foundry/bin/forge",
        "test",
        "--offline",
        "--match-path",
        "test/OperationalStatefulInvariant.t.sol",
        "--match-test",
        "test(ExtremePriceShockStillAllowsProRataBasketExit|EightEpochExtremePriceRolloverRebalanceAndBasketExit)",
    ]
    subprocess.run(supporting_command, cwd=ROOT, check=True, capture_output=True, text=True)

    invariant_command = [
        "/Users/mac/.foundry/bin/forge",
        "test",
        "--offline",
        "--json",
        "--match-path",
        "test/FullProtocolStatefulInvariant.t.sol",
    ]
    completed = subprocess.run(invariant_command, cwd=ROOT, check=True, capture_output=True, text=True)
    invariant_payload = json.loads(completed.stdout)
    invariant_results = [
        result
        for suite in invariant_payload.values()
        for result in suite.get("test_results", {}).values()
    ]
    if not invariant_results or any(result["status"] != "Success" for result in invariant_results):
        raise RuntimeError("full protocol stateful invariant suite did not pass")
    return {
        "exit_acceptance_tests": 1,
        "single_side_fee_ceiling_tests": len(single_side_results),
        "supporting_extreme_exit_tests": 2,
        "full_protocol_stateful_invariant_tests": len(invariant_results),
    }


def git_revision() -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, check=True, capture_output=True, text=True
    ).stdout.strip()


def effective_fee_wad(row: dict) -> int:
    return (row["theoretical_value"] - row["actual_received_value"]) * 10**18 // row["theoretical_value"]


def build_payload(validation: dict) -> dict:
    curve = json.loads(CURVE_PATH.read_text(encoding="utf-8"))
    rows = [row for row in curve["observations"] if row["mode_name"] == "A_user_owned_proportional"]
    if len(rows) != 10:
        raise ValueError(f"expected 10 user-owned proportional rows, got {len(rows)}")

    basket_rows = []
    for row in rows:
        fee = effective_fee_wad(row)
        if not row["success"] or not row["underlying_conserved"] or fee > MAX_BASKET_FEE_WAD:
            raise ValueError(f"basket safety row failed acceptance: {row['exit_percent']}%")
        basket_rows.append(
            {
                "exit_bps": row["exit_bps"],
                "exit_percent": row["exit_percent"],
                "theoretical_value": row["theoretical_value"],
                "actual_received_value": row["actual_received_value"],
                "effective_fee_wad": fee,
                "underlying_conserved": row["underlying_conserved"],
            }
        )

    return {
        "schema": "exit-safety-acceptance/v2",
        "evidence_classification": "LOCAL CLEANROOM / BNB-DESIGN",
        "target_confirmed": False,
        "git_revision": git_revision(),
        "source": {
            "test_path": TEST_PATH,
            "test_name": TEST_NAME,
            "curve_json": str(CURVE_PATH.relative_to(ROOT)),
            "snapshot_isolation": True,
            "supporting_tests": [
                "OperationalEconomicAttackTest.testExtremePriceShockStillAllowsProRataBasketExit",
                "OperationalEconomicHardeningPhase2Test.testEightEpochExtremePriceRolloverRebalanceAndBasketExit",
            ],
            "validation": validation,
        },
        "audit_gate": {
            "status": "PARTIAL_PAIRED_PASS_SINGLE_SIDE_SR_LOW_FEE_OPEN",
            "mandatory_fallback": "PerpController.redeem2 reserve-basket redemption for paired proportional SR/JR positions",
            "basket_fee_ceiling_wad": MAX_BASKET_FEE_WAD,
            "basket_rows_passed": len(basket_rows),
            "basket_rows_total": len(basket_rows),
            "exact_min_out_succeeds": True,
            "min_out_plus_one_reverts": True,
            "min_out_plus_one_selector": "0xbc3944e7",
            "failure_is_atomic": True,
            "underlying_is_conserved": True,
        },
        "single_side_fee_ceiling_survey": {
            "strategy": "Starting from the full remaining balance, halve until the basket exit succeeds at or below the fee ceiling; repeat for at most 64 stages.",
            "claim_boundary": "A bounded deterministic survey, not proof that no other schedule can complete.",
            "global_exit_gate_closed": False,
            "rows": SINGLE_SIDE_SURVEY,
        },
        "flash_exit": {
            "boundary_rows_tested": 10,
            "exact_min_out_succeeds_when_available": True,
            "min_out_plus_one_is_atomic_when_available": True,
            "economic_status": "OPEN",
            "reason": "The same local multi-epoch state can charge roughly 74%-84%; minOut protects execution, but the route is not accepted as the mandatory economic fallback.",
        },
        "basket_rows": basket_rows,
        "scope_boundary": {
            "state": "82k -> 79k -> 84k -> rollover -> 80k -> rollover",
            "not_proven": [
                "all reachable production states",
                "target Controller reachability of the local high-VM state",
                "liquid market value obtainable from every returned tranche",
                "a single-sided SR exit schedule that completes at or below a 10% per-stage fee ceiling",
            ],
        },
    }


def markdown(payload: dict) -> str:
    rows = payload["basket_rows"]
    lines = [
        "# Exit safety acceptance",
        "",
        "**Classification: `LOCAL CLEANROOM / BNB-DESIGN`; not TARGET-confirmed.**",
        "",
        "## Result",
        "",
        "The paired-position gate passes, but the global exit-safety gate remains open. Pro-rata reserve-basket redemption of a user-owned paired SR/JR position succeeds at all ten tested exit proportions, remains below the explicit 5% effective-fee ceiling, conserves underlying, accepts the exact minimum value, and atomically reverts when that minimum is increased by one unit.",
        "",
        "A single-sided SR holder does not complete the bounded 64-stage survey at either a 5% or 10% per-stage fee ceiling. The same state permits a one-step SR exit at a 25% ceiling and a one-step JR exit at a 5% ceiling. This is a concrete audit blocker, but the bounded halving strategy is not a proof that every possible schedule below 10% fails.",
        "",
        "The cbBTC flash route is also not accepted as the mandatory economic fallback. Its exact `minUnderlyingOut` boundary is protected, but the previously reproduced 74%-84% local fee remains an open product/economic decision.",
        "",
        "## Enforced assertions",
        "",
        "- Every row starts from the same snapshot.",
        "- `redeem2(..., exactBasketValue)` succeeds with the same returned basket value.",
        "- `redeem2(..., exactBasketValue + 1)` reverts with `SlippageExceededLimit()` (`0xbc3944e7`).",
        "- The failed call leaves reserve state, supplies, user balances, Controller-held fee shares and underlying balances unchanged.",
        "- A successful flash exit, when available, accepts exact `minUnderlyingOut`; `+1` reverts atomically with the same selector.",
        "- Accounted underlying equals total underlying supply after every isolated row.",
        "- A separate 50% price-shock Vault exit and an eight-epoch extreme-price rollover/rebalance lifecycle both complete their basket exits.",
        "- Four independent single-side tests freeze the 5%, 10% and 25% SR survey and the 5% JR survey.",
        "- The complete `FullProtocolStatefulInvariant.t.sol` suite passes in the same validation run.",
        "",
        "## Basket fallback rows",
        "",
        "| exit | theoretical value | actual basket value | effective fee | conserved |",
        "|---:|---:|---:|---:|---|",
    ]
    for row in rows:
        lines.append(
            f"| {row['exit_percent']:g}% | {row['theoretical_value']} | {row['actual_received_value']} | "
            f"{row['effective_fee_wad'] / 10**16:.6f}% | {row['underlying_conserved']} |"
        )

    lines.extend(
        [
            "",
            "## Single-side fee-ceiling survey",
            "",
            "The strategy starts from the full remaining balance, halves until a basket exit succeeds at or below the fee ceiling, executes that chunk, and repeats for at most 64 stages.",
            "",
            "| side | per-stage fee ceiling | completed | stages | remaining shares |",
            "|---|---:|---|---:|---:|",
        ]
    )
    for row in payload["single_side_fee_ceiling_survey"]["rows"]:
        lines.append(
            f"| {row['side']} | {row['max_fee_wad'] / 10**16:g}% | {row['completed']} | "
            f"{row['steps']} | {row['remaining_shares']} |"
        )

    lines.extend(
        [
            "",
            "These rows establish what this deterministic bounded strategy did in the fixed local state. They do not prove that no alternative chunk schedule, paired marketplace, queue or intervening rebalance could complete at a lower ceiling.",
        ]
    )

    lines.extend(
        [
            "",
            "## Decision and remaining boundary",
            "",
            "- **Closed for paired positions in this local state:** proportional SR/JR basket exit is executable from 1% through 100%, has an enforced minimum-value boundary and preserves accounting.",
            "- **Audit blocker:** a single-sided SR position has no demonstrated complete exit at or below a 10% per-stage fee ceiling. The protocol needs an explicit policy such as pairing, a queue plus rebalance, or an accepted higher maximum fee before this gate can close.",
            "- **Still open for production:** extend stateful coverage after that policy is selected, and decide how the UI values or liquidates returned tranches.",
            "- **Still open for compatibility:** no natural TARGET state equivalent to the local high-VM state has been observed.",
            "",
            "## Reproduce",
            "",
            "```sh",
            f"forge test --offline --match-path {TEST_PATH} --match-test {TEST_NAME} -vv",
            f"forge test --offline --match-path {TEST_PATH} --match-test '{SINGLE_SIDE_TEST_PATTERN}' -vv",
            "forge test --offline --match-path test/OperationalStatefulInvariant.t.sol --match-test 'test(ExtremePriceShockStillAllowsProRataBasketExit|EightEpochExtremePriceRolloverRebalanceAndBasketExit)' -vv",
            "python3 script/export_exit_safety_acceptance.py",
            "```",
            "",
        ]
    )
    return "\n".join(lines)


def main() -> None:
    validation = run_acceptance()
    payload = build_payload(validation)
    JSON_PATH.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    REPORT_PATH.write_text(markdown(payload), encoding="utf-8")
    print(f"wrote {len(payload['basket_rows'])} accepted basket rows")
    print(f"report: {REPORT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
