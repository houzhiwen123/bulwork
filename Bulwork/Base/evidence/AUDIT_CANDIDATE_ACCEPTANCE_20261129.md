# Audit-candidate acceptance — 2026-11-29

## Scope and version

- Accepted source commit: `20a776dc877ee21c234d6e2e8246a63a9e5d2c65`
- Branch: `codex/target-admin-abi-closure`
- Solidity: `0.8.24`, optimizer enabled, `via_ir = true`
- Forge: `1.6.0-v1.7.0` (`f83bad912a9dba7bf0371def1e70bb1896048356`)
- Public chain access: Base read-only RPC only

No wallet, private key, signature, broadcast transaction, non-public interface, or target-state mutation was used.

This acceptance verifies the current clean-room implementation and its pinned compatibility evidence. It is not a professional security audit and does not claim source-code, bytecode, storage-layout, or every-public-function identity with 2Factor.

## Test acceptance

The Solc 0.8.24/Yul build is too large for a reliable one-process full-repository test run on this machine. The complete local test tree was therefore divided into disjoint groups. No already-passing group was omitted from the aggregate.

### Local and invariant groups

| Group | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Full-protocol stateful invariants | 5 | 0 | 0 |
| Operational/economic invariants | 13 | 0 | 0 |
| Reentrancy, governance, lifecycle and plan-guard security | 25 | 0 | 0 |
| Bond, Controller, Policy and Oracle | 48 | 0 | 0 |
| Deployment, Genesis and three-Vault lifecycle | 36 | 0 | 0 |
| Perp, Planner and Router | 116 | 0 | 2 |
| Underlying Vault and Router | 45 | 0 | 0 |
| USD Vault | 85 | 0 | 0 |
| PairRouter | 27 | 0 | 0 |
| Inventory local tests | 14 | 0 | 0 |
| **Local total** | **414** | **0** | **2** |

The two skipped rows were RPC-gated `PlannerUnpairedTargetProbe` cases. They were executed separately against public Base state and both passed, so they are not unresolved skips.

Both stateful invariant suites used the repository settings of 64 runs and depth 32. The reported invariant runs completed with zero reverts and zero discards.

### Target differentials and public-history evidence

| Target group | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Ordinary target differential suites | 54 | 0 | 8 |
| Planner and Policy surveys (`DIFF_SURVEY=1`) | 8 | 0 | 0 |
| Planner unpaired target probes | 2 | 0 | 0 |
| PairRouter deposit target probes | 5 | 0 | 0 |

The eight ordinary-run skips are exactly the six Planner and two Policy surveys; all eight passed in the dedicated survey run.

The PairRouter public-history vector checker also revalidated five naturally successful Base transactions. One transaction contains non-zero direct USD input (`14,290,000`) and confirms word 3 is USD input; settlement remains `msg.sender`, with no recipient word in the observed selector layout.

Across the listed acceptance runs, **483 test invocations passed, zero failed, and no gated case remained unresolved**. This number is an execution count, not a count of unique Solidity functions.

## Static and deployment gates

All gates passed:

- production build and EIP-170 size report;
- project runtime-size policy;
- Controller frozen storage layout;
- USD Vault frozen-prefix/append-only storage layout;
- Underlying Vault frozen storage layout;
- Underlying Vault frozen ABI;
- PairRouter natural-vector consistency check;
- `forge fmt --check`;
- `git diff --check`.

Key runtime sizes:

| Contract | Runtime bytes | Project ceiling | Headroom | Result |
|---|---:|---:|---:|---|
| `PerpController` | 22,461 | 22,500 | 39 | PASS |
| `UsdVault` | 22,673 | 24,000 | 1,327 | PASS |
| `UnderlyingPerpVault` | 11,806 | 18,000 | 6,194 | PASS |
| `PerpJuniorToken` | 14,746 | 24,000 | 9,254 | PASS |
| `PerpToken` | 14,594 | 24,000 | 9,406 | PASS |
| `BondsManager` | 13,325 | 24,000 | 10,675 | PASS |
| `PairRouter` | 10,106 | 24,000 | 13,894 | PASS |
| `Inventory` | 8,377 | 24,000 | 15,623 | PASS |

Storage and ABI locks:

- `PerpController`: frozen `84/84` entries match.
- `UsdVault`: slots `0-10` are preserved; target-management state is appended in slot 11.
- `UnderlyingPerpVault`: phase-1 prefix and phase-2 slots `5-7` match.
- `UnderlyingPerpVault` ABI: 83 entries, SHA-256 `c7eae5c0efe22100ea12ddf1c3148655548bdc8ba20c5bca30a02dba09362aea`.

## Compatibility ledger at acceptance

The pinned 395-row target public-function ledger currently reports:

| Classification | Count | Meaning |
|---|---:|---|
| `EXACT_1_TO_1` | 373 | Exact for the pinned evidence and tested branches |
| `CONFIRMED_DIVERGENCE` | 19 | Known target/local difference, including intentional safety hardening |
| `UNKNOWN` | 3 | Public evidence is still insufficient |
| `UNIMPLEMENTED` | 0 | No target public row is wholly absent |
| `LOCAL_ONLY` | 11 | Clean-room extensions; excluded from the 395 target rows |

The remaining `UNKNOWN` rows are one Controller natural direct-`mint2` evidence gap and the two original PairRouter signatures. They remain explicitly unknown rather than being inferred from local behavior.

Consequently, this commit is an **audit candidate for the implemented clean-room system**, not a claim that all 395 target functions are interchangeable with 2Factor. The 19 confirmed divergences must be reviewed as product/security decisions before a production release.

## Verdict

The current commit passes the complete grouped local regression, stateful invariants, public Base target differentials, long survey vectors, runtime limits, frozen layouts, frozen ABI, formatting and workspace-diff gates. It is suitable to freeze and hand to an external reviewer as an audit candidate.

Production deployment remains blocked until an independent audit, resolution or formal acceptance of all 19 confirmed divergences, governance/operations readiness, live signer and monitoring design, and a final deployment-specific rehearsal are complete.
