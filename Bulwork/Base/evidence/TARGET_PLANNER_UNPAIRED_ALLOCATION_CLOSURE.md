# Target Planner unpaired-allocation closure

## Classification and version lock

- Classification: **TARGET-CONFIRMED** black-box compatibility evidence.
- Clean-room baseline: `35c3e1de208a42d258b66324e064640b59139d56`.
- Chain: Base (`8453`).
- Fork block: `54,990,962`.
- Target `PerpBalancer`: `0x30333a6B8744a1203D060E108dDC8C155059aCbf`.
- Target code hash:
  `0x540e400d7517059a0d44fe7ed777c00c5b667c5a118cb98b322f24e713dbb1f8`.
- Evidence source: public Base read-only state and `eth_call` through a local Foundry fork.
- Excluded: target source, wallets, private keys, signatures, broadcasts and target-state mutation.

This round closes the last explicit Planner allowlist left by
`PLANNER_COMPATIBILITY_CLOSURE.md`. It does not broaden the result to unrelated Controller,
Vault, Router or Inventory behavior.

## Discriminating matrix

`PlannerUnpairedTargetProbe.t.sol` compares the target and clean-room Planner on the same encoded
`computeRolloverPolicy` inputs. The insufficient-liquidity branch covers:

| Case | Unpaired shape | Discriminating behavior |
|---|---|---|
| Single full exclusion | one full row | output contains no zero stale row |
| Full / partial / full | three interleaved rows | only the middle nonzero row remains |
| Partial / full / zero | three rows | nonzero rows retain their original order |
| All partial | three rows | no row is removed |
| Permuted rows | reversed stale ordering | compaction is stable, not token-sorted |
| Pre-existing zero plus full | zero-balance and fully excluded rows | both zero rows are omitted |
| Non-integral full exclusion | `balance=2`, `claim=2`, `supply=3`, stored value `1` | ceil value `2` is capped at stored value `1` |
| Non-integral partial exclusion | same row, exclude one unit | excluded value rounds up to `1` |

A separate sufficient-liquidity control proves that the target returns the original shaped stale
array, including zero rows, before entering the insufficient/unpaired transformation. Compaction is
therefore branch-specific rather than a general output normalizer.

## Closed rule

For each stale row in the insufficient-liquidity branch, the target behavior is:

1. Clamp excluded tranche units to the row balance.
2. Set the outgoing stale amount to `balance - excluded`.
3. Convert excluded units to value with ceiling division:
   `ceil(excluded * trancheClaim / trancheSupply)`.
4. Cap that result at the row's already-accounted `stale.value`.
5. Subtract the capped value from the total rolled value.
6. Remove zero-amount stale rows while preserving the relative order of nonzero rows.
7. Scale the primary-plan deposits and fresh SR amounts by the resulting rolled-value percentage
   with the existing downward `mulDiv` semantics.

The stored-value cap is the critical one-unit boundary: a full-row exclusion cannot subtract more
than the row contributed to `totalStaleVal`, while a genuinely partial exclusion still uses ceiling
conversion.

## Differential results

The final survey command was:

```sh
DIFF_SURVEY=1 DIFF_SURVEY_N=256 BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path test/differential/PlannerDiff.t.sol \
  --match-test 'testSurvey_compute(RolloverPolicy|PerpSrRolloverPlan)' \
  --threads 1 -vv
```

| Function | Exact matches | Mismatches | Allowlisted |
|---|---:|---:|---:|
| `computeRolloverPolicy` | 256 | 0 | 0 |
| `computePerpSrRolloverPlan` | 256 | 0 | 0 |

The complete Planner differential was then run with `FOUNDRY_FUZZ_RUNS=256`. All six fuzz entry
points passed 256 runs each, all twelve fixed target regressions passed, and the six opt-in survey
tests were skipped only because `DIFF_SURVEY` was intentionally unset in that command.

The former `DiffAllowlist` contract is deleted. The differential harness now treats every Planner
difference as a failure. The Round 18 regression is also exact: the insufficient branch returns an
empty stale array with `99/99` deposits and rolled value `100`; the sufficient branch retains the
two nonzero stale rows with `600/600` deposits and rolled value `600`.

## Local cross-layer regression

The focused Planner, ordering, plan-guard and Controller-rollover suites pass `32/32`. This confirms
that compacted target output remains accepted by the clean-room execution guard and does not alter
the established Controller rollover call path.

The tracked local test suites were executed in non-overlapping domain groups because a single
whole-repository via-IR compile remained silent for more than ten minutes. The grouped run uses the
same source, Foundry profile and test functions and completed with `358 passed, 0 failed`. The 54
RPC-dependent differential tests then skipped for their explicit missing-RPC/survey guards; their
Planner subset had already passed against the target as recorded above. Six pre-existing untracked
research files, including `JrExposureScenario.t.sol`, were preserved and were not counted as part of
this focused change.

| Engineering gate | Result |
|---|---|
| Runtime size | `PerpBalancer` 7,378 bytes; `PerpController` unchanged at 22,461 bytes and below the 22,500-byte project ceiling |
| Controller storage | frozen 84/84 entries match |
| USD Vault storage | frozen slots 0-7 plus Phase 5B append layout match |
| Underlying Vault storage | Phase 1 prefix plus Phase 2 slots 5-7 match |
| Underlying Vault ABI | 83 entries; frozen SHA-256 `c7eae5c0efe22100ea12ddf1c3148655548bdc8ba20c5bca30a02dba09362aea` |
| Formatting | `forge fmt --check` passes |
| Patch hygiene | `git diff --check` and evidence JSON parsing pass |

## Result

The earlier nonzero-unpaired Planner evidence gap is closed for the pinned target version. Planner
compatibility no longer depends on an allowlist. This is an exact pure-function result for the
tested target bytecode and input domain, not a claim that every other protocol module is 100%
compatible or production-ready.
