# Differential harness v1

> **Planner closure update (2026-11-26):** the original Planner counts and interpretations below
> describe the pre-closure baseline and are retained as investigation history. They are superseded
> by [`PLANNER_COMPATIBILITY_CLOSURE.md`](PLANNER_COMPATIBILITY_CLOSURE.md) and its final raw logs.
> At the same pinned target version, `computeBackupRolloverPolicy` and
> `computePerpJrLiquidity` are now exact in all 256 survey vectors; the normal paired paths of
> `computeRolloverPolicy` and `computePerpSrRolloverPlan` have zero unexplained mismatches. Only
> states with a decoded, nonzero `unpaired` amount/value deficit retain a narrow evidence-boundary
> allowlist. Do not use the historical result table below as the current compatibility status.

## Scope and reproduction

The harness compares public target calls at Base block `54,990,962` with local
implementations. It reads no verified source, sends no transactions to Base, and never changes
`src/` in response to a mismatch. Planner/policy comparisons are exact success/revert and
return-data byte comparisons. Controller comparisons additionally include user token deltas,
perp supply deltas, full post-operation reserve data, Controller fee balances, and normalized
event sequence.

Run from the repository root with Foundry v1.9.0 and the default profile:

```sh
export PATH="$HOME/.foundry/bin:$PATH"
export BASE_RPC_URL=https://mainnet.base.org
export DIFF_FUZZ_RUNS=256
forge test --match-path 'test/differential/*Diff.t.sol' --fuzz-runs "$DIFF_FUZZ_RUNS" --threads 1 -vv
```

If `BASE_RPC_URL` is unset, each differential test skips using `vm.envOr`; the harness does not
require a fork for ordinary offline tests. To check that behavior:

```sh
env -u BASE_RPC_URL forge test --offline --match-path 'test/differential/*Diff.t.sol' --threads 1
```

Fork constants:

| Target | Address |
|---|---|
| PerpBalancer | `0x30333a6B8744a1203D060E108dDC8C155059aCbf` |
| FeePolicy | `0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8` |
| Controller | `0x682F3a053B0260daD4EbEee3924B1618B330A200` |

## Comparison coverage

Layer A fuzzes `computeSystemRebalancePlan`, `computePerpSrRolloverState`,
`computePerpJrLiquidity`, `computeRolloverPolicy`, `computeBackupRolloverPolicy`,
`computePerpSrRolloverPlan`, FeePolicy `computeOpFees`, and `computeRebalanceVal`.
Planner inputs contain one to four SR rows and zero to four JR rows, with maturities spanning
`0..3,000,000` seconds (including `604,800`), balances and values in `0..1e15`, ratios in
`1e15..1e18`, the default `5e17` tranche ratio, and either the target manager or an alternate
manager. Paired JR rows use matching bond IDs, supply, and claims. Deterministic vectors cover
Round 14 backup execution and the matching Round 18 backup, rollover-state, and system-rebalance
observations.

The sole v1 allowlist gap is `UNPAIRED_STALE_ROWS`, evidenced by
`evidence/ROUND18_STALE_ORDER.md`. It applies only when a stale senior row has no non-senior JR
row with that bond ID. `computeRolloverPolicy` does not include the JR reserve in its ABI, so the
harness carries the exact predicate result from the same generated SR/JR input pair and also
requires a nonzero decoded unpaired stale amount. No other policy or planner mismatch is
allowlisted. Outside survey mode, each allowed mismatch emits
`DIFF_ALLOWED UNPAIRED_STALE_ROWS <calldata hex>`; survey mode aggregates those cases in its
summary count.
Non-allowlisted mismatches write `out/diff/<case>-<n>.json` and fail with the minimal failing
calldata in the assertion message.

Layer B mirrors target Controller reserve balances and tranche registration order into local
PerpTokens, uses the target BondsManager/oracle, configures local FeePolicy from target getters,
copies Controller configuration and relevant fee balances, and matches perp supply. It compares
`flashMint2` SR-only/JR-only/both, `flashRedeem2` SR-only/JR-only/both, `mint2` with the latest
tranche pair, `redeem2`, rebalance in-window, the value-cap boundary, and paused-operation
revert selectors. `systemReserveState()` is byte-checked before every operation. Upkeep, public
rollover, and issuer flows are out of scope for v1.

FeePolicy's shared public getters are configured and compared as encoded bytes: `owner`,
`pendingOwner`, both fee structs, both debasement structs, both AUM percentages,
`protocolMaxOpFeePerc`, and `protocolFeeCollector`. The local implementation exposes no
additional public configuration getter absent from the target interface used here.

## Results

The deterministic Layer A surveys run with:

```sh
BASE_RPC_URL=https://mainnet.base.org DIFF_SURVEY=1 DIFF_SURVEY_N=256 \
  forge test --match-path 'test/differential/*.t.sol' --match-test 'testSurvey_.*' --threads 1 -vv
```

Each survey uses `keccak256(abi.encode(i))` for `i = 0..255` and the same per-function input
builder as the corresponding fuzz test. It continues through all samples, writes every
non-allowlisted mismatch to `out/diff/`, and logs only the first three seeds in each mismatch
category. The original survey output is in `evidence/diff_survey_256.log`; the post-rounding
`computeOpFees` rerun is in `evidence/diff_survey_256_after_fee_rounding.log`.

The Controller matrix was run on the fork with one fuzz input so all named operation cases could
complete before the final assertion:

```sh
BASE_RPC_URL=https://mainnet.base.org FOUNDRY_FUZZ_RUNS=1 \
  forge test --match-path test/differential/ControllerDiff.t.sol \
  --match-test testFuzz_ControllerOperations --threads 1 -vv
```

Every operation is recorded before the test fails once with its aggregate mismatch summary.
Each non-allowlisted mismatch is written to `out/diff/controller_*.json`. Event mismatches log
the first differing sequence index and the complete normalized event sequences, including
emitter role, topic0, known event name, topics, and data. The captured matrix log is
`evidence/diff_controller_matrix_triage.log`.

| Function or case | Match | Mismatch | Allowlisted |
|---|---:|---:|---:|
| `computeSystemRebalancePlan` | 256 | 0 | 0 |
| `computePerpSrRolloverState` | 256 | 0 | 0 |
| `computePerpJrLiquidity` | 123 | 127 | 6 |
| `computeRolloverPolicy` | 179 | 47 | 30 |
| `computeBackupRolloverPolicy` | 213 | 43 | 0 |
| `computePerpSrRolloverPlan` | 237 | 13 | 6 |
| FeePolicy `computeOpFees` | 256 | 0 | 0 |
| FeePolicy `computeRebalanceVal` | 256 | 0 | 0 |
| Controller operation matrix (`FOUNDRY_FUZZ_RUNS=16`) | 15 | 0 | 0 |
| Round 14/18 matching deterministic vectors | 4 | 0 | 0 |
| Round 18 unpaired stale-row vector | 0 | 0 | 2 |

Survey mismatch categories:

| Function | target-revert/local-ok | local-revert/target-ok | both-ok-different-return | both-revert-different-data |
|---|---:|---:|---:|---:|
| `computeBackupRolloverPolicy` | 43 | 0 | 0 | 0 |
| `computePerpJrLiquidity` | 0 | 0 | 127 | 0 |
| `computeRolloverPolicy` | 36 | 0 | 11 | 0 |
| `computePerpSrRolloverPlan` | 0 | 0 | 13 | 0 |
| `computeOpFees` | 0 | 0 | 0 | 0 |

All target-revert/local-ok survey cases above returned panic selector `0x4e487b71`. The first
three seeds per category are logged in `evidence/diff_survey_256.log`; the survey JSON artifacts
preserve the full generated calldata and target/local returndata.

### Decoded Layer A examples

The survey's two nonzero mismatch categories are represented below. The inputs and outputs were
decoded from the generated ABI calldata/returndata; no target source was consulted.

| Category | Example and decoded result | Black-box mechanism |
|---|---|---|
| target-revert/local-ok | `computeBackupRolloverPolicy`, survey seed `0x036b6384…4bb3db0`: input state has `staleSrTrs.length=1`, `freshSrTrs.length=0`, `totalStaleVal=907228726315831`, available `798071267781539`; target returns Panic `0x32`, local succeeds. The same state in `computeRolloverPolicy` with `unpaired=[0]` returns target Panic `0x12`, local succeeds. (`diff_survey_256.log:28,69`; raw vectors `out/diff/computeBackupRolloverPolicy-1.json`, `out/diff/computeRolloverPolicy-1.json`.) | Both target failures occur with no fresh candidate; the local returns an empty/no-deployment result instead. The observed panics are consistent with target array access (`0x32`) and division by zero (`0x12`) on that empty-candidate state. |
| both-ok-different-return | `computePerpJrLiquidity`, survey seed `0x290decd9…0ef3e563`: target `(free, unlocked, unpaired)=(0, 333455618425801, [176587282145719, 301450747503405])`; local `(0, 1061873492157633, [0, 0])`. The decoded input has two stale SR rows (bond IDs 1 and 4) and corresponding JR rows. (`diff_survey_256.log:39`; raw vector `out/diff/computePerpJrLiquidity-1.json`.) | Target leaves both stale SR balances unpaired and leaves unlocked liquidity equal to `staleUnderlyingBal`; local pairs the rows and includes JR-derived liquidity. This describes the observed outputs, not an asserted target implementation detail. |

No FeePolicy mismatch was observed in the rerun 256-vector survey after correcting segment-tail
rounding. The baseline survey was 241 matches, 15 mismatches, 0 allowlisted; after the fix it was
256 matches, 0 mismatches, 0 allowlisted (`evidence/diff_survey_256_after_fee_rounding.log`). The cited input
`computeOpFees(false,false,4,5832391729492099823,453,1989)` did not reproduce the reported
one-wei difference at the pinned block: target and local both returned `80494188793857324`.
The actual survey one-wei vector returned target `54201704301800565` and local
`54201704301800564` before the fix; both return `54201704301800565` afterward.

### Controller matrix triage

The matrix used shrunk input `(amountSeed, shareSeed) = (300, 3)`. The updated fixture locates
`lastRebalanceTimestampSec` by recording the getter's storage reads and seeds the target and mirror
through that field; a hard-coded slot had left target state unchanged. The pinned timestamp
`54,990,962` is already in the configured rebalance window `[54,928,800, 55,015,200)`, and the
seeded timestamp is `54,904,562`. After this harness correction, rebalance matches. The matrix
recorded all cases and ended with `match=4 mismatch=9 allowlisted=0`
(`diff_controller_matrix_triage.log:175-180`); the final aggregate assertion is expected to fail
while real mismatches remain.

| Case | Class | Mechanism / differing field and raw values | Evidence |
|---|---|---|---|
| `flashMint2_sr` | R | Target transfers minted perp SR to `USER` before emitting `OpFees`; local emits `OpFees` before that transfer. Success, return values and state match; event order differs at index 3 (5 events each). | `diff_controller_matrix_triage.log:18-31` |
| `flashMint2_jr` | R | Same order difference for perp JR: target's user `Transfer` precedes `OpFees`; local's `OpFees` precedes the user `Transfer`, first differing at index 3 (5 each). | `diff_controller_matrix_triage.log:32-45` |
| `flashMint2_both` | R | Target orders SR user `Transfer`, SR `OpFees`, JR user `Transfer`, JR `OpFees`; local emits both `OpFees` before either user `Transfer`. First difference index 2; 10 events each. | `diff_controller_matrix_triage.log:46-69` |
| `flashRedeem2_sr` | R | Local emits one extra `Transfer(USER, address(0), 0)` for the zero JR leg at index 10; target skips this zero burn. Other return/state fields match. | `diff_controller_matrix_triage.log:70-102` |
| `flashRedeem2_jr` | R | Local begins with an extra `Transfer(USER, address(0), 0)` for the zero SR leg; target begins with the nonzero JR burn. Target/local counts 5/6. | `diff_controller_matrix_triage.log:103-117` |
| `redeem2` | R | Target succeeds with the fixture's unapproved perp-token balance; local reverts `ERC20InsufficientAllowance(0xe18a1763a2db2606775515c5398725067a5ac37c, 0, 3832524789)` (`0xfb8f41b2`). This is a behavior difference, not a fixture approval omitted on both sides. | `diff_controller_matrix_triage.log:119-121` |
| `mint2_latest_pair` | R | Both latest tranche addresses match and user/supply/reserve fields match. Target emits zero-value mint `Transfer`s and zero `OpFees` for SR/JR (10 total events); local omits those and instead records additional `ReserveSynced` events (6 total). | `diff_controller_matrix_triage.log:144-162` |
| `value_cap_at` | R | Only `returnData` differs: target `InsufficientRollover()` (`0xbbb27b39`), local `OpDisabled()` (`0x07380a2e`). Both revert with zero state deltas; pre-values are SR `129298889`, JR `386465739` on both, configured cap `1000000000`, input `1000000000`. This is not evidence of the actual cap boundary: the call fails before that condition is observed. | `diff_controller_matrix_triage.log:163-172` |
| `value_cap_over` | R | Same selector difference as `_at`: target `0xbbb27b39`, local `0x07380a2e`; no state change. Input is `1000000001`; pre-values/cap are unchanged. | `diff_controller_matrix_triage.log:163-174` |
| `rebalance` | H (fixed) | Earlier mismatch was harness seeding: a hard-coded packed slot did not set the target getter. Target and mirror timestamps are now verified equal; both rebalance successfully and match. | `diff_controller_matrix_triage.log:175` |

The raw minimized calldata, full normalized event payloads and raw revert bytes are emitted in
`evidence/diff_controller_matrix_triage.log`; non-allowlisted observations are also written to
`out/diff/controller_*.json` (Foundry-ignored artifacts regenerated by the fork run). The paused
`flashMint2` and `rebalance` checks match with identical revert selectors `0xb3d197c4` and
`0x237af6f0`, respectively (`diff_controller_matrix_triage.log:176-179`).

### Controller parity follow-up

The final fork run includes the approved Controller behavior changes and uses
`FOUNDRY_FUZZ_RUNS=16`:

```sh
BASE_RPC_URL=https://mainnet.base.org FOUNDRY_FUZZ_RUNS=16 \
  forge test --match-path test/differential/ControllerDiff.t.sol --threads 1 -vv
```

The matrix reports **15 match, 0 mismatch, 0 allowlisted** for each of the 16 generated inputs.
The rollover-boundary probe passes. Results supersede the pre-fix Controller rows above:

| Case | Result | Evidence |
|---|---|---|
| `flashMint2_sr`, `flashMint2_jr`, `flashMint2_both` | Match. For the two-leg case both sides emit SR underlying transfer/sync/gross mint, then JR underlying transfer/sync/gross mint, followed by SR user transfer/`OpFees`, then JR user transfer/`OpFees`. | Fork matrix output and normalized event comparison. |
| `flashRedeem2_sr`, `flashRedeem2_jr`, `flashRedeem2_both` | Match. Zero-amount legs have no burn `Transfer`. | Fork matrix output. |
| `redeem2` | Match without user allowance; return values, state and full event sequence match. | Fork matrix output; `testRedeem2BurnsUserPerpsWithoutAllowance`. |
| `mint2_latest_pair` | Match. Both legs return fee percentage `1851301674776134`, including zero-value mint `Transfer`s and zero `OpFees` in the normalized event sequence. Target direct `FeePolicy.computeOpFees` on its pre/post system-ratio inputs returns the same percentages. Aggregate reserve-value deltas are required because standalone tranche input valuation can floor differently from the reserve's post-deposit value. | `testMint2FeePercentagesUsePostState`; fork matrix output. |
| `flashRedeem2_sr` fee rounding | Match. For SR redeem amount `639073508697`, target's `subDRPre` is `1049678448816785329`; the previous local calculation produced `1049678448816785330`. `subDRPost` is `1119691984044966726` on both sides and VM deviations match. Target `FeePolicy` on the target DR inputs returns `21851906791558188`; local `FeePolicy` returns the same on those inputs. Using the prior local `subDRPre` made the local operation return `21851906791558189`. | `testFlashRedeem2FeeRoundingMatchesTarget`; `evidence/diff_controller_fee_rounding.log`. |
| `value_cap_at`, `value_cap_over` | Match: both revert `InsufficientRollover()` (`0xbbb27b39`). | Fork matrix output. |
| `value_cap_sr_rollover`, `value_cap_jr_over` | Match: both reach the lowered cap check and revert `ValueCapExceeded()` (`0x8f61fa9a`). | Fork matrix output. |
| `rebalance`, `paused_flashMint2`, `paused_rebalance` | Match. Paused selectors are `0xb3d197c4` and `0x237af6f0`. | Fork matrix output. |

The target SR-input bisection found `300,786,938` as the largest amount not returning
`InsufficientRollover()` (`OpDisabled()`, `0x07380a2e`) and `300,786,939` as the first amount
returning `InsufficientRollover()` (`0xbbb27b39`). At the boundary, the target and local rollover
planners return `underlyingValRolled=300,786,938`; at the first failing amount both return
`135,831,859`, leaving SR underlying above the 1,000,000 cleanup threshold. A 10,000,000 SR input
succeeds and leaves the SR underlying balance at zero. The `InsufficientRollover()` selector and
amount boundary are target-confirmed; the explanation that the lazy rollover rejects a residual
above `minCleanupVal` is an inference from the boundary, revert, and planner outputs, not a
directly observed internal target check. This inferred guard explains why the configured-cap
vectors fail before the cap check; it supersedes the earlier BNB-DESIGN non-revert.

The existing test `testUnsolicitedUnderlyingCannotTurnEmptyLazyRolloverIntoMintDoS` was renamed to
`testUnsolicitedUnderlyingWithFailedLazyRolloverRevertsAtomically` and now asserts the observed
`InsufficientRollover()` revert plus rollback. `testRedeem2BurnsUserPerpsWithoutAllowance` was
added because the target burns directly without ERC-20 allowance. The boundary probe and lowered-cap
vectors were also added to `ControllerDiff.t.sol`.

### Non-allowlisted mismatches

The exact generated function calldata and full target/local return bytes are captured in the
named `out/diff/*.json` artifacts when the fork command runs. The minimized Foundry test inputs
and observed differences are:

| Case | Minimized test input / calldata | Target vs local |
|---|---|---|
| `computeBackupRolloverPolicy` | seed `0x…3f1c`; `out/diff/computeBackupRolloverPolicy-1.json` | Target reverts with Panic `0x32` (array out of bounds); local succeeds (320 return bytes). |
| `computePerpJrLiquidity` | seed `0x…14e1`; `out/diff/computePerpJrLiquidity-1.json` | Both succeed. Returns differ: target `(8080452074728, 991228506549426, [225516478440346])`; local `(8080452074728, 1066513885652808, [0])`. |
| `computePerpSrRolloverPlan` | seed `0xca0b7d0ea6c79007baa688decba0576a6f7067b5085d7fb0c3df627e3242895f`; `out/diff/computePerpSrRolloverPlan-1.json` | Both succeed; encoded returns are 704 bytes (target) vs 448 bytes (local). |
| `computeRolloverPolicy` | seed `0x…3f1c`; `out/diff/computeRolloverPolicy-1.json` | Target reverts with Panic `0x12` (division by zero); local succeeds (352 return bytes). |

For planner mismatches, the artifact contains the full nested target calldata; the short seed above
is the minimized `testFuzz_*` argument used by the harness generator. These generated artifacts
are under Foundry's ignored `out/` directory and are regenerated by the documented command.

Offline skip: `env -u BASE_RPC_URL -u DIFF_SURVEY forge test --offline --match-path
'test/differential/*.t.sol' --threads 1` compiled all differential files and reported 22 skipped,
0 passed, 0 failed. The six Planner surveys and two Policy surveys skip unless
`DIFF_SURVEY=1`; all fork differential cases skip when `BASE_RPC_URL` is unset.

Genesis gas regression check: the exact survey test failed at both base commit `5add072` and the
previous HEAD `8f2795e` with `EvmError: OutOfGas`, gas `1,073,720,760`. Neither root
`foundry.toml` nor the test sets an explicit `gas_limit`. Since the test also fails at base, this
does not establish the oracle-cache change as the cause; per-operation gas deltas were not
measured.

Full offline suite: the first `forge test --offline --threads 1` attempt was killed by
`solc exited with signal: 9 (SIGKILL)`. An 8 GiB swapfile was then enabled and the retry compiled
successfully. It ran 44 suites: 328 passed, 1 failed, and 14 skipped (343 total). The failure was
`test/GenesisDeployment.t.sol:GenesisDeploymentTest.testExitSafetySingleSideSrFivePercentFeeCeilingSurvey`,
which reverted with `EvmError: OutOfGas` at 1,073,720,760 gas. At that time, all 14 pre-survey
differential tests skipped without an RPC URL; the current scoped check above reports 22 skipped.
This failure is in an unchanged existing test, not in the differential
directories; it was not modified to suppress the failure. Running that exact test alone reproduced
the same OutOfGas failure and gas figure.

### Controller fee-rounding follow-up verification

The 16-run Controller matrix completed with **15 matches, 0 mismatches, 0 allowlisted** per
generated input. The dedicated `flashRedeem2` rounding test and the three `mint2` fee-input cases
also passed. Planner/policy unit suites passed: PerpMath 6, FeePolicy 7, RolloverPlanner 8, and
PlannerOrderRegression 4 (25 total).

`script/check_runtime_sizes.py` passed with PerpController at 22,242 runtime bytes (22,500-byte
limit); `script/check_controller_storage_layout.py` passed against the frozen 84/84 baseline.
The full offline run completed 47 suites with 338 passed, 2 failed, and 27 skipped. One failure
was the known Genesis exit-safety survey OutOfGas at 1,073,720,760 gas. The other exposed an
incorrect expected pre-call balance in `testUnsolicitedUnderlyingWithFailedLazyRolloverRevertsAtomically`:
the fixture held 2,000 SR underlying before the call, not 1,000. The assertion now compares against
that captured pre-call balance, and the isolated test passes. The full suite was not rerun after this
assertion-only correction.

### Core compatibility closure follow-up (2026-11-26)

The four previously recorded post-Planner Controller differences are closed. The target rejects a
lazy rollover that cannot reduce SR idle underlying to the cleanup threshold before moving assets;
the output transfer and fee events precede the final value-cap check on the two lower-cap paths.
After matching those externally observed boundaries, the Controller operation matrix reports
**15 match, 0 mismatch, 0 allowlisted**, including exact event sequences and revert selectors.

The same closure run updates the Inventory quote predicate and public `verify` semantics. The full
set of executable `*Diff.t.sol` suites passes with `FOUNDRY_FUZZ_RUNS=1` against the fixed public
Base states. Detailed Inventory evidence is in `evidence/ROUND19_INVENTORY.md` section 8; final
engineering gates are recorded in `evidence/CORE_COMPATIBILITY_CLOSURE_20261126.md`.
