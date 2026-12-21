# Target core source-coverage closure — 2026-11-26

## Classification and boundary

This report closes a narrow source-review batch with public Base read-only fork evidence and
local clean-room regression tests. The source review was used only to select discriminating
probes. Production changes were accepted only after target/local runtime observations matched.

- Frozen starting commit: `8ab86b92d6f3505cced26e404104184d46a7bebd`.
- Target fork block: Base `54,990,962`.
- No wallet, private key, signature or broadcast transaction was used.
- The six pre-existing untracked direct-mint/JR-exposure research files were not modified or
  included in this closure.

## Closed target differences

| Area | Target-confirmed result | Local closure |
|---|---|---|
| Planner, sufficient liquidity | Return the complete primary rollover plan, including unpaired stale SR amounts. | Exact target/local output match. |
| Planner, insufficient liquidity | Exclude unpaired stale SR value, calculate a paired-value percentage and floor-scale the already-built plan. | Exact target/local output match, including the one-unit boundary. |
| Four Controller user entries | Both inputs zero reverts `UnexpectedAmount()` after the pause check. | Active and paused matrices match exactly. |
| `mint2` inactive side | A zero-amount side still requires the latest canonical tranche address. | SR-only and JR-only invalid inactive-side vectors both match `UnexpectedAsset()`. |
| `mint2` ordering | Transfers/mints and fee events occur before the final slippage/cap checks; a revert remains atomic. | Combined failure returns target `SlippageExceededLimit()` and the observed logs match. |
| `flashRedeem2` ordering | Output/fee actions are observed before the min-out check; the combined vector returns slippage, not liquidity. | Target and local both revert `SlippageExceededLimit()` with matching observations. |
| PerpToken return data | Duplicate `registerTranche` returns `false`; `logBalance` returns the balance; `maxTrancheCount` ABI type is `uint8`. | Runtime return payloads and ABI declarations aligned. |

The fork evidence corrected one initial source-review hypothesis: the exercised
`flashRedeem2` combined vector did **not** establish liquidity-error priority. The deployed
target returned `SlippageExceededLimit()` (`0xbc3944e7`), so the regression is named for the
observed output/slippage ordering instead.

## Exact target differential result

The focused fixed-block batch passed `7/7` with no tolerance:

- Planner: `2/2`.
- Controller/PerpToken: `5/5`.
- Observed selectors:
  - `UnexpectedAmount()` — `0x312f6ffa`.
  - `UserOpsPaused()` — `0xb3d197c4`.
  - `UnexpectedAsset()` — `0x59102332`.
  - `SlippageExceededLimit()` — `0xbc3944e7`.

Reproduce:

```sh
BASE_RPC_URL=https://mainnet.base.org forge test \
  --match-path 'test/differential/{ControllerDiff,PlannerDiff}.t.sol' \
  --match-test 'test(SourceReview|_SourceReview)' -vv
```

## Local acceptance

The complete local run produced `354 passed / 3 failed / 40 skipped`. All three failures were
obsolete expectations in Genesis/Planner regression tests; no production change was needed.
After updating those expectations, the three focused reruns passed. The combined accepted local
result is therefore `357 passed / 0 remaining failures / 40 RPC-or-survey-gated skips`.

Additional release gates:

- `PerpController` runtime: `22,461` bytes; internal maximum `22,500` bytes.
- EIP-170 runtime margin: `2,115` bytes.
- Frozen Controller storage layout: `84/84` rows match.
- `forge fmt --check`: pass.
- `git diff --check`: pass.
- Focused target differential: `7/7` exact pass.

## Implementation summary

- Controller: zero-pair guards, unconditional latest-pair validation, target-observed mint and
  flash-redeem ordering, and equivalent size refactoring.
- PerpToken/interface: target return payloads and batch underlying-sync ordering.
- PerpBalancer: full sufficient-liquidity plan and paired-value scaling only on the insufficient
  branch.
- Tests: fixed-block differentials, one-unit Planner boundaries, Genesis expectations and mock
  interface returns.

## Still not claimed closed

- A dedicated target vector containing two simultaneously recoverable mature tranche pairs has
  not isolated every standalone `recover()` event-order permutation. The mixed reserve path is
  improved, but this broader statement remains unclaimed.
- Malformed internal data with `totalClaim == 0` while `trancheClaim > 0` has not been observed in
  a natural target state.
- This report does not claim 100% coverage of target Bonds, Vaults, Routers, Inventory, DEX,
  Keeper or frontend behavior.
