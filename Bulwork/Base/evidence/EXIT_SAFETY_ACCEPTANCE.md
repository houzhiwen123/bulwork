# Exit safety acceptance

**Classification: `LOCAL CLEANROOM / BNB-DESIGN`; not TARGET-confirmed.**

## Result

The paired-position gate passes, but the global exit-safety gate remains open. Pro-rata reserve-basket redemption of a user-owned paired SR/JR position succeeds at all ten tested exit proportions, remains below the explicit 5% effective-fee ceiling, conserves underlying, accepts the exact minimum value, and atomically reverts when that minimum is increased by one unit.

A single-sided SR holder does not complete the bounded 64-stage survey at either a 5% or 10% per-stage fee ceiling. The same state permits a one-step SR exit at a 25% ceiling and a one-step JR exit at a 5% ceiling. This is a concrete audit blocker, but the bounded halving strategy is not a proof that every possible schedule below 10% fails.

The cbBTC flash route is also not accepted as the mandatory economic fallback. Its exact `minUnderlyingOut` boundary is protected, but the previously reproduced 74%-84% local fee remains an open product/economic decision.

## Enforced assertions

- Every row starts from the same snapshot.
- `redeem2(..., exactBasketValue)` succeeds with the same returned basket value.
- `redeem2(..., exactBasketValue + 1)` reverts with `SlippageExceededLimit()` (`0xbc3944e7`).
- The failed call leaves reserve state, supplies, user balances, Controller-held fee shares and underlying balances unchanged.
- A successful flash exit, when available, accepts exact `minUnderlyingOut`; `+1` reverts atomically with the same selector.
- Accounted underlying equals total underlying supply after every isolated row.
- A separate 50% price-shock Vault exit and an eight-epoch extreme-price rollover/rebalance lifecycle both complete their basket exits.
- Four independent single-side tests freeze the 5%, 10% and 25% SR survey and the 5% JR survey.
- The complete `FullProtocolStatefulInvariant.t.sol` suite passes in the same validation run.

## Basket fallback rows

| exit | theoretical value | actual basket value | effective fee | conserved |
|---:|---:|---:|---:|---|
| 1% | 2315979 | 2258844 | 2.466991% | True |
| 5% | 11579900 | 11294018 | 2.468778% | True |
| 10% | 23159801 | 22587441 | 2.471351% | True |
| 25% | 57899504 | 56463037 | 2.480966% | True |
| 50% | 115799010 | 112894318 | 2.508391% | True |
| 75% | 173698515 | 169217891 | 2.579541% | True |
| 90% | 208438219 | 202754972 | 2.726586% | True |
| 95% | 220018120 | 213721495 | 2.861867% | True |
| 99% | 229282040 | 222168868 | 3.102368% | True |
| 100% | 231598021 | 224164339 | 3.209735% | True |

## Single-side fee-ceiling survey

The strategy starts from the full remaining balance, halves until a basket exit succeeds at or below the fee ceiling, executes that chunk, and repeats for at most 64 stages.

| side | per-stage fee ceiling | completed | stages | remaining shares |
|---|---:|---|---:|---:|
| SR | 5% | False | 64 | 1967676352179 |
| SR | 10% | False | 64 | 661053017002 |
| SR | 25% | True | 1 | 0 |
| JR | 5% | True | 1 | 0 |

These rows establish what this deterministic bounded strategy did in the fixed local state. They do not prove that no alternative chunk schedule, paired marketplace, queue or intervening rebalance could complete at a lower ceiling.

## Decision and remaining boundary

- **Closed for paired positions in this local state:** proportional SR/JR basket exit is executable from 1% through 100%, has an enforced minimum-value boundary and preserves accounting.
- **Audit blocker:** a single-sided SR position has no demonstrated complete exit at or below a 10% per-stage fee ceiling. The protocol needs an explicit policy such as pairing, a queue plus rebalance, or an accepted higher maximum fee before this gate can close.
- **Still open for production:** extend stateful coverage after that policy is selected, and decide how the UI values or liquidates returned tranches.
- **Still open for compatibility:** no natural TARGET state equivalent to the local high-VM state has been observed.

## Reproduce

```sh
forge test --offline --match-path test/GenesisDeployment.t.sol --match-test testExitSafetyAcceptance -vv
forge test --offline --match-path test/GenesisDeployment.t.sol --match-test 'testExitSafetySingleSide.*FeeCeilingSurvey' -vv
forge test --offline --match-path test/OperationalStatefulInvariant.t.sol --match-test 'test(ExtremePriceShockStillAllowsProRataBasketExit|EightEpochExtremePriceRolloverRebalanceAndBasketExit)' -vv
python3 script/export_exit_safety_acceptance.py
```
