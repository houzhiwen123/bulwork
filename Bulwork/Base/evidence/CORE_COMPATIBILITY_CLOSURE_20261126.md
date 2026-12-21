# Core compatibility closure — 2026-11-26

## Scope and evidence boundary

This round starts from local commit `9124f475867712a715df245ae09c2e463af27064` and closes four
bounded compatibility gaps:

1. `RolloverPlanGuard` counterpart and claim-value semantics;
2. four Controller post-Planner value-cap execution-path differences;
3. the remaining USDC→cbBTC one-unit Inventory quote difference;
4. public `Inventory.verify` behavior used by the target integration.

Only public Base state, fixed historical forks, local Foundry tests, and independently written
clean-room source were used. No wallet, private key, signature, broadcast transaction, target
storage mutation, or target-account balance fabrication was used.

## Closed items

### RolloverPlanGuard

The Guard now pairs JR with SR by `counterpart`, values both paired sides with the SR
`trancheClaim`, and caps unlocked paired JR value at the corresponding SR value. This prevents both
the false rejection of a valid counterpart pair with a different `bondID` and the false acceptance
of a deposit based on the broader legacy `totalClaim` value.

Focused local regression: 9/9 passed, including the two new counterexamples.

### Controller post-Planner paths

Lazy rollover in `flashMint2` now preflights whether the selected plan can reduce SR idle
underlying to `minCleanupVal` before any reserve movement. Public `rollover()` still permits the
target-confirmed partial-completion behavior. The final value-cap check now occurs after output
transfer and fee recording, matching the target's observable event path while preserving atomic
rollback.

The fixed-block Controller differential now reports **15 match, 0 mismatch, 0 allowlisted**. This
supersedes the historical 11/4 result retained in the earlier Planner closure report.

### Inventory USDC→cbBTC quote

The former 16/17 discounted-price model was not the target rule. The target validates requested
cbBTC output using this exact integer sequence:

1. `oracleUsdValue = floor(underlyingOut * price / 1e8)`;
2. `discountedUsdValue = floor(oracleUsdValue * 99% / 1e18)`;
3. `minUsdIn = floor(discountedUsdValue / 1e12)`;
4. accept iff offered raw USDC is at least `minUsdIn`.

The rule matches 17/17 historical boundaries. At the former mismatch, `955,487` cbBTC units require
exactly `731,851,567` USDC units and succeed; `955,488` require `731,852,333` and fail for the same
input.

### Inventory `verify`

The Round 20 fork matrix establishes positive empty-return success for exact redeem and mint
orders. `staticInput` selects direction. The first five metadata arguments, `offchainInput`, and
`appData` do not affect the observed result. Direction, receiver, expiry, fee, order kind,
partial-fill marker, ERC-20 balance-mode markers, and price are validated with the target's
`InvalidOrder(string)` reasons.

The local implementation shares order-field validation with `isValidSignature` but deliberately
keeps hash validation exclusive to `isValidSignature`, matching the observed public behavior.

## Differential result

- Controller operation matrix: 15 match, 0 mismatch, 0 allowlisted.
- Inventory historical replay: all five fixed transactions match; target receipt control matches
  39/39 logs.
- All executable `test/differential/*Diff.t.sol` suites passed with `FOUNDRY_FUZZ_RUNS=1` against
  the fixed public Base states.
- Round 20 Inventory closure probe: 3/3 passed.

## Local engineering gates

- Clean via-IR build: passed with Solidity 0.8.24.
- Tracked local suite (excluding the preserved unrelated untracked `JrExposureScenario`):
  **355 passed, 0 failed, 33 RPC/survey skips**. The complete working tree, including those two
  unrelated untracked tests, reports 357 passed, 0 failed, 33 skipped.
- Fixed-state target differential: **25 passed, 0 failed, 8 opt-in survey skips**. The first
  `publicnode` attempt exited without a test result after RPC cache warnings; the single permitted
  retry through `mainnet.base.org` passed.
- Round 20 Inventory closure probe: 3/3 passed.
- Runtime sizes: Controller 22,224 bytes (22,500 project limit), Inventory 8,534 bytes,
  `RolloverPlanGuard` 4,854 bytes, and `UsdVault` 18,839 bytes. All configured size guards pass.
- Controller frozen storage layout: 84/84 baseline matches.
- `UsdVault` and `UnderlyingPerpVault` frozen storage layouts match.
- `UnderlyingPerpVault` ABI: 83 entries, canonical SHA-256
  `c7eae5c0efe22100ea12ddf1c3148655548bdc8ba20c5bca30a02dba09362aea`.
- `forge fmt --check` and `git diff --check`: passed.

The first all-repository `forge test --summary` attempt was stopped after about 20 minutes while
still in via-IR compilation with no suite result; it is not counted as a pass or failure. The clean
build and subsequent cached test commands above all returned explicit exit code zero.

## Remaining evidence boundary

This round does not claim 100% equivalence for every possible protocol state. The narrow Planner
nonzero-`unpaired` per-bond allocation gap recorded in
`evidence/PLANNER_COMPATIBILITY_CLOSURE.md` remains outside this closure. Unusual token behavior and
callback contexts outside the five replayed Inventory transactions also remain outside the evidence
boundary. No allowlist was broadened and no unknown was converted into a guessed implementation.
