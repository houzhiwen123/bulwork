# Target single-side SR basket-exit differential

## Scope and classification

This report is **TARGET-CONFIRMED** for the observable calls described below. It uses the public
Base transaction prestate at block `51,820,780`, transaction index `61`, transaction
`0x69303607f150b7ccd9e3137a1e621cc18437405f7788dfc35dc122537148be44`.

The holder `0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b` naturally held enough USD Vault notes. The probe
redeemed `11,042.7` notes through the target Vault and received `26,250,405,020` Perp SR. It then
made synthetic local-fork `Controller.redeem2(SR, 0, minVal)` calls with those natural balances.
These Controller calls are not presented as historical user transactions. No `deal`, target
storage mutation, wallet, signature or broadcast transaction was used.

## Result

All ten independently snapshotted SR-only basket exits succeeded. The target Controller return,
the target FeePolicy view call and a locally deployed clean-room FeePolicy configured from the
public target parameters matched exactly for every row.

| SR share of the natural Vault output | SR input | target fee (WAD) | target fee (%) | fee-input post subDR | actual post subDR |
|---:|---:|---:|---:|---:|---:|
| 1% | 262,504,050 | 0 | 0 | 1.048544202904524968 | 1.048544079857359827 |
| 5% | 1,312,520,251 | 0 | 0 | 1.050087267162887297 | 1.050087143753297034 |
| 10% | 2,625,040,502 | 0 | 0 | 1.052022557848622707 | 1.052022433983730287 |
| 25% | 6,562,601,255 | 0 | 0 | 1.057871343059870885 | 1.057871343059870885 |
| 50% | 13,125,202,510 | 0 | 0 | 1.067765273712722570 | 1.067765146113006062 |
| 75% | 19,687,803,765 | 101,522,514,077,670 | 0.010152251407767% | 1.077846021109150058 | 1.077842900627690259 |
| 90% | 23,625,364,518 | 838,688,160,253,290 | 0.083868816025329% | 1.083986302659325648 | 1.083955136619256221 |
| 95% | 24,937,884,769 | 1,198,816,107,786,915 | 0.1198816107786915% | 1.086048683424847276 | 1.086001558992179987 |
| 99% | 25,987,900,969 | 1,518,633,488,887,247 | 0.1518633488887247% | 1.087704194050370310 | 1.087641832659950585 |
| 100% | 26,250,405,020 | 1,602,597,181,230,650 | 0.160259718123065% | 1.088118926877080827 | 1.088052410578572914 |

`vmDR` remained `0.996426669652229584` in both the fee input and the executed post-state for all
rows. Protocol fee was zero in all rows.

## Fee-state ordering and rounding

The Controller does not pass the final executed post-state back into FeePolicy. For an SR basket
exit it first computes the gross reserve-value change with upward rounding:

```text
grossValueOut = ceil(srInput * preSrReserveValue / preSrTotalSupply)
feePostSrReserveValue = preSrReserveValue - grossValueOut
```

It derives the fee-input post-DR from that theoretical gross state, computes the fee, and only then
executes the net basket transfer. This explains why `fee-input post subDR` and `actual post subDR`
are close but not always identical. Recomputing FeePolicy from the final state is therefore not a
valid Controller compatibility check.

## Exact `minVal` boundary

For the 100% row, the returned underlying plus the returned tranche valued with the pre-operation
claim/supply ratios was exactly `312,553` cbBTC smallest units:

- `minVal = 312,553`: success;
- `minVal = 312,554`: `SlippageExceededLimit()` (`0xbc3944e7`);
- the failing call left supplies, reserve arrays, holder balances and collected fees unchanged.

The system SR reserve-value decrease was `312,554`; it is not interchangeable with the returned
basket value because independent integer rounding differs by one unit.

## What this does and does not close

- The natural target state tested here does **not** reproduce the clean-room multi-epoch SR-only
  73%+ fee. Even the full `26,250,405,020` SR balance exited as a basket for `0.160259718123065%`.
- The clean-room FeePolicy arithmetic is compatible for all ten target Controller inputs.
- It remains **UNKNOWN** whether a target historical Controller state existed with the same high
  `vmDR` and reserve composition as the local multi-epoch diagnostic. This bounded vector cannot
  prove that the target can never charge a high single-side fee.
- This matrix covers basket `redeem2`. A small natural flash exit is already evidenced separately;
  a large natural `flashRedeem2` curve was not added here.

The next compatibility question is state construction: compare target and clean-room multi-epoch
reserve composition and DR evolution before changing FeePolicy or production exit code.

## Reproduction

```sh
FOUNDRY_TEST=evidence/probe-tests \
BASE_RPC_URL=https://mainnet.base.org \
forge test --offline --threads 1 \
  --match-path evidence/probe-tests/TargetRealHolderExitReplay.t.sol \
  --match-test testTargetNaturalLargeSrBasketExitCurveAndExactBoundary -vv
```
