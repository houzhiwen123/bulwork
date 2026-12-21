# PerpToken target compatibility and production hardening ledger

## Decision

The nine remaining Perp SR/JR reserve-management rows are not unexplained implementation gaps.
They are deliberate three-way classifications:

1. the target behavior is fixed by Base fork probes;
2. the isolated research artifact reproduces that permissive behavior; and
3. the production Perp contracts intentionally reject poisoned reserve rows and untrusted
   managers earlier.

Production remains **LOCAL-HARDENED-DIVERGENCE** for these rows. It must not be marked
`EXACT_1_TO_1`, and target compatibility must not be used as a reason to remove its checks.

## Evidence lock

| Field | Value |
|---|---|
| Chain / target block | Base `8453` / `54,990,962` |
| Target probe | `evidence/probe-tests/PerpUnexpectedAssetTargetProbe.t.sol` |
| Target result | `11/11` passed |
| Research artifact | `research/contracts/TargetCompatiblePerpReserveResearch.sol` |
| Research marker | `RESEARCH_ONLY_TARGET_COMPATIBILITY` |
| Research result | `9/9` passed |
| Production hardening result | `7/7` passed |
| Research contract SHA-256 | `3f1889187e7a672aa915ea8b60664dee77c884b8defe69b92d349581bc3952e0` |
| Research test SHA-256 | `9195315a80cc7576b5faa709d26ee2e4176f1324c85aea32523c5dc5a53f2bfc` |
| Production divergence test SHA-256 | `be5ac53fa5085fa42e6db4cb8e3a4e7f65c808e87f0c2878ec51ecf9b3844cee` |

## Entry-by-entry classification

| Target entry | Target behavior | Research artifact | Production behavior | Final status |
|---|---|---|---|---|
| SR `registerTranche` | Controller may append arbitrary addresses, including poison rows | Matches raw registration and duplicate handling | Requires a configured-manager canonical tranche | Hardened divergence |
| JR `registerTranche` | Same permissive address registration | Matches | Same canonical validation | Hardened divergence |
| SR `transferReservesTo` | Auto-registers rows and lets token calls determine failure | Matches downstream SafeERC20/ERC20 behavior | Requires canonical identity and positive-outflow registration | Hardened divergence |
| JR `transferReservesTo` | Same, including the cbBTC alias row behavior | Matches balance-dependent alias retention | Rejects cbBTC as a tranche and validates rows first | Hardened divergence |
| SR `handleTransferReservesIn` | Trusts tranche-reported manager; downstream failure may be empty or `UnexpectedAsset()` | Matches reported-manager trust and rollback | Validates canonical manager/pair before recovery | Hardened divergence |
| JR `handleTransferReservesIn` | Same reported-manager behavior | Matches | Same canonical validation | Hardened divergence |
| SR `recover` | Previously registered poison rows may make recovery fail atomically | Matches poison-row retention and failure | Public registration prevents those states | Hardened divergence |
| JR `recover` | Same poisoned-row recovery surface | Matches | Same prevention | Hardened divergence |
| JR `bondDepositsForRollover` | Empty input ignores manager; non-empty input trusts supplied manager | Matches both branches | Empty input matches; non-empty input pins configured manager | Hardened divergence |

Authorization priority and canonical happy paths remain compatible where the target evidence says
so. All failed target, research, and production vectors are atomic for the tracked reserve
fingerprint and underlying balances.

## Deployment boundary

The research contract is outside `src/`, carries an explicit deployment-class marker, and is not
referenced by product deployment scripts. It intentionally permits states that can make
`reserves()` or `recover()` unusable. It exists only to demonstrate that the target matrix is
understood and reproducible.

The production contracts in `src/perp/` remain unchanged. Their early validation is a clean-room
safety design that changes user-visible failure priority for malformed inputs. Coverage therefore
keeps these nine product entries visible as non-exact rather than hiding the difference.

## Reproduction

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL="$BASE_RPC_URL" \
  forge test --offline --threads 1 \
  --match-path evidence/probe-tests/PerpUnexpectedAssetTargetProbe.t.sol -vv

forge test --match-contract \
  'TargetCompatiblePerpReserveResearchTest|PerpAssetFailureDivergenceTest' -vv
```

Current result: target `11/11`; research `9/9`; hardened production `7/7`.
