# Planner compatibility closure

## Scope and version lock

- Clean-room baseline: `dd7a3cf87ef93d3830e1bc98766ff6a890b5d674`.
- Chain: Base (`8453`).
- Fork block: `54,990,962`.
- Target `PerpBalancer`: `0x30333a6B8744a1203D060E108dDC8C155059aCbf`.
- Target is direct code, not a proxy. Code hash:
  `0x540e400d7517059a0d44fe7ed777c00c5b667c5a118cb98b322f24e713dbb1f8`.
- Evidence source: public Base state and `eth_call` on a local Foundry fork only. No wallet,
  private key, signature, broadcast transaction, target storage mutation, or verified target source
  was used.

This round closes the four Planner discrepancy classes that were present in the original Layer A
survey. It distinguishes exact compatibility from the one remaining, explicitly bounded evidence
gap instead of treating every synthetic struct as a reachable protocol state.

> **2026-11-27 update:** the bounded nonzero-`unpaired` gap documented below is now closed by
> `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md`. The current harness deletes `DiffAllowlist` and
> reports 256/256 exact matches for both `computeRolloverPolicy` and
> `computePerpSrRolloverPlan`. The historical tables remain here to preserve the discovery record.

## Harness corrections

The original generator paired SR and JR rows by `bondID` and assigned an arbitrary `row.value`.
The target observations show that a valid reserve state instead obeys both of these invariants:

1. an SR row identifies its JR partner through `sr.data.counterpart == jr.data.tranche`;
2. reserve value is `floor(balance * trancheClaim / trancheSupply)`.

The survey generator now preserves both invariants. Missing and partial counterpart states remain
generated, but they are identified from their actual computed nonzero `unpaired` result. This
prevents invalid reserve structs from being counted as ordinary target incompatibilities.

## Closed behavior

| Entry point | Target-confirmed behavior | Local change / classification |
|---|---|---|
| `computeBackupRolloverPolicy` | With no fresh candidate, the target panics with `0x32`, including when stale value is zero. With at least one fresh row and zero stale value, it returns a shaped zero plan. | Removed the early empty-plan return. Exact in all 256 final survey vectors. |
| `computePerpJrLiquidity` | Pair identity is the counterpart tranche address, not `bondID` or `isSenior`. Paired value is `floor(jrBalance * srClaim / jrSupply)`, capped by the SR reserve value. `unpaired` is the greater of the tranche-amount deficit and the ceil/floor reserve-value deficit. Excess JR value is capped at the SR side. | Implemented the address identity, both deficits, and the cap. Exact in all 256 final survey vectors and the partial/exact/excess fixed matrix. |
| `computeRolloverPolicy` empty boundaries | No fresh candidate panics with `0x12`, even when stale value is zero. A nonempty fresh array with zero stale value returns full zero-valued array shapes. | Removed the early empty-plan return. The four zero/nonzero stale × zero/one fresh boundary cells match byte-for-byte. |
| `computeRolloverPolicy` allocation target | The maximum target includes every fresh row. Earlier evidence could not discriminate this because the live latest row was zero-valued. A fixed vector with a nonzero, largest last row proves the all-fresh maximum. | Changed the maximum from non-last rows to all fresh rows and fixed it as an exact fork regression. |
| `computeRolloverPolicy` excluded stale value | Excluded `unpaired` tranche units are removed from the stale transfer and their value is subtracted with ceiling conversion before recording `underlyingValRolled`. | Implemented the target-confirmed value subtraction. The later per-bond underlying split for nonzero `unpaired` remains bounded below. |
| `computePerpSrRolloverPlan` | Normal paired states compose the corrected liquidity and policy rules exactly. | Zero unexplained differences in the final 256-vector survey. |

## Historical bounded evidence gap (closed later)

When `unpaired > 0`, target `computeRolloverPolicy` applies an additional per-bond underlying
allocation rounding rule. The public observations fix the stale tranche amounts and rolled value,
but the available natural history does not uniquely determine the final underlying split across
fresh bonds. Guessing that split would violate the clean-room evidence rule.

`DiffAllowlist` therefore permits a difference only when the decoded state provably produces a
nonzero amount or value deficit. It does not allow no-fresh panics, ordinary rounding differences,
or any paired-state mismatch. The same predicate is applied to the top-level planner from the
actual SR/JR reserve inputs. This is an evidence boundary, not a claim that the state is impossible
or that the target can never reach it.

The deterministic Round 18 regression also pins both sides of this boundary rather than hiding it:
for the backup vector the target returns an empty stale array, deposits `99/99`, and rolled value
`100`, while the current local bounded fallback returns two zero stale rows, deposits `100/100`,
and rolled value `100`. For the standard vector the target returns stale amounts `600/1000`,
deposits `600/600`, and rolled value `600`, while the current local fallback returns two zero stale
rows, deposits `100/100`, and rolled value `100`. These outputs must not be described as exact
compatibility until another discriminating public observation closes the split rule.

## Final differential results

Command:

```sh
BASE_RPC_URL=https://base-rpc.publicnode.com DIFF_SURVEY=1 \
  forge test --match-path test/differential/PlannerDiff.t.sol \
  --match-test 'testSurvey_compute(PerpJrLiquidity|RolloverPolicy|BackupRolloverPolicy|PerpSrRolloverPlan)' \
  --threads 1 -vv
```

| Function | Exact matches | Unexplained mismatches | Narrowly allowlisted `unpaired` |
|---|---:|---:|---:|
| `computeBackupRolloverPolicy` | 256 | 0 | 0 |
| `computePerpJrLiquidity` | 256 | 0 | 0 |
| `computeRolloverPolicy` | 156 | 0 | 100 |
| `computePerpSrRolloverPlan` | 240 | 0 | 16 |

The allowlisted counts are high because randomized partial balances frequently create a one-unit
ceil/floor value deficit. They are not counted as exact matches. The raw final survey output is in
`evidence/planner_diff_survey_256_closure.log`.

Ten deterministic fork tests cover Round 14/18 vectors, empty policy boundaries, counterpart
identity, partial/exact/excess JR pairing, generated one-unit rounding, and the all-fresh maximum.
All ten pass; `Round18_UnpairedStaleRows` intentionally emits the two bounded allowlist records.
The raw output is in `evidence/planner_fixed_vectors_closure.log`.

## Superseded interpretations

- Pairing by equal `bondID` is superseded by counterpart-token identity.
- Treating `unpaired` only as an SR tranche amount is superseded by the maximum of amount and value
  deficits.
- Excluding the last fresh row from the allocation maximum is superseded by the discriminating
  nonzero-last-row fork vector.
- Returning an empty plan from direct policy calls with no fresh row is superseded by the target
  panic behavior. The top-level Planner still short-circuits before those invalid direct-policy
  calls.

## Cross-layer and repository verification

Planner closure was followed by the other executable differential and local gates so that a
Planner-only success is not mistaken for a full-protocol compatibility claim.

| Gate | Result | Classification |
|---|---|---|
| `PolicyDiff` | `computeOpFees` 256/256 exact and `computeRebalanceVal` 256/256 exact; 5/5 tests pass. | Target differential passed. |
| Inventory historical replay | Five fixed historical transactions match; 2/2 tests pass. | Target replay passed. One publicnode attempt timed out, then the single permitted retry completed through `mainnet.base.org`; both logs are retained. |
| Controller differential | 11 match, 4 mismatch, 0 allowlisted. | Not a Planner failure and not claimed closed in this round. The four mismatches are `value_cap_at`, `value_cap_over`, `value_cap_sr_rollover`, and `value_cap_jr_over`. Final revert selectors agree, while the pre-revert internal event path differs. |
| Controller rollover amount probe | Target and local Planner return identical rolled values for inputs `300786938`, `300786939`, `500000000`, `1000000000`, and `1000000001`. | Confirms the four Controller differences occur after planning, in Controller/Perp execution. |
| Local Solidity regression | 351 passed, 0 failed; 33 differential tests skipped only because RPC/survey flags were intentionally unset. | Local regression passed. The count is one above the frozen 350 baseline because this round adds one Planner regression. |
| Keeper tests | 39 passed; one opt-in local-Anvil E2E skipped. | Passed. |
| Frontend read-only RC | 8 routes, 16 browser states, 6 quote vectors, 10 failure states; all smoke/runtime/fixture/ABI/evidence/report checks pass. | Passed against the loopback-only research devnet. |

The Controller differential output is preserved in `evidence/controller_diff_closure.log`; it is
an explicit next-layer issue, not converted into a Planner allowlist. Inventory and local-regression
outputs are in `evidence/inventory_replay_diff_closure.log` and
`evidence/local_full_regression_closure.log`.

## Engineering gates

- `PerpBalancer`: `7,803` runtime bytes.
- `PerpController`: `22,242` runtime bytes, below the project limit of `22,500` and EIP-170.
- All other source contracts pass their configured runtime limits.
- Controller frozen storage layout: `84/84` entries match.
- `UnderlyingPerpVault` frozen storage prefix/append layout matches.
- `UsdVault` slots `0-7` and the Phase 5B append layout match.
- `UnderlyingPerpVault` ABI: 83 entries, frozen SHA-256
  `c7eae5c0efe22100ea12ddf1c3148655548bdc8ba20c5bca30a02dba09362aea`.
- `forge fmt --check` and `git diff --check` pass.

## Final classification

At the time of this report, the round closed the ordinary paired-state Planner compatibility
defects but did **not** claim 100% Planner equivalence. The later
`TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` closes the nonzero-`unpaired` rule with 256/256
exact direct-policy and 256/256 exact top-level-plan matches, and removes the allowlist. The later
core compatibility closure also fixes the four post-plan value-cap execution-path differences; the
Controller matrix now reports 15 match, 0 mismatch, 0 allowlisted. The historical tables above are
retained to preserve the order in which the defects were discovered.
