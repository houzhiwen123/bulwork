# Exit readiness closure

## Scope and classification

This document closes only the claims that can be demonstrated by local contract execution or the
already archived, public Base observations. It does **not** assert a cash market for returned
tranches, a target historical high-VM lifecycle, or a production-launch recommendation.

| Claim | Classification | Result |
|---|---|---|
| Basket and single-asset minimum-output failure is atomic | TARGET-CONFIRMED for the bounded historical Router vectors; LOCAL-CLEANROOM for the full local matrix | Closed as a safety property |
| The local high-fee flash result is a FeePolicy arithmetic defect | TARGET-CONFIRMED FeePolicy semantics on a synthetic DR input | Refuted |
| A one-shot local SR basket exit always costs less than 10% | LOCAL-CLEANROOM | Refuted by the 100% row |
| A single-sided SR holder has a complete exit schedule below 10% per stage | LOCAL-CLEANROOM | Still open; the bounded 64-stage search does not complete |
| Returned tranche assets have a guaranteed liquid cbBTC market | UNKNOWN | Cannot be closed without an explicit settlement mechanism or external market evidence |

No wallet, private key, signature, broadcast transaction, target storage mutation, or target
verified source was used for these results.

## What is protected now

`PerpController.redeem2` accepts `minValOut`; it returns the reserve basket only when its computed
basket value reaches that value. `UnderlyingSingleAssetRouter.redeemUnderlying` similarly accepts
`minUnderlyingOut`. Existing target and local regressions establish the exact-output succeeds and
the output-plus-one call reverts atomically. A user who supplies a minimum based on a fresh quote
therefore either receives at least that quoted amount or keeps the pre-call position and protocol
state.

That is a **price/amount protection**, not a promise that a high fee will become low or that a
tranche can be sold elsewhere.

## Local single-sided SR basket matrix

All four rows begin from the same local multi-epoch state:
`80k -> 82k -> 79k -> 84k -> rollover -> 80k -> rollover`. They use only clean-room contracts.
For every row, the exact `minValOut` succeeds; `minValOut + 1` returns
`SlippageExceededLimit()` and leaves the complete exit-state fingerprint unchanged.

| SR share | SR fee (WAD) | SR fee (%) | theoretical value | exact basket value |
|---:|---:|---:|---:|---:|
| 1% | 0 | 0% | 661,057 | 661,056 |
| 10% | 0 | 0% | 6,610,578 | 6,610,578 |
| 50% | 18,938,140,216,145,137 | 1.893814% | 33,052,891 | 32,426,931 |
| 100% | 234,391,411,079,961,027 | 23.439141% | 66,105,782 | 50,611,152 |

The one-unit 1% difference is normal independent integer rounding; the enforced value is the
returned basket value, not a reconstructed reserve-value delta.

For comparison, the same local state gives a **flash/cbBTC** effective exit cost of about 73.88%,
74.90%, and 83.69% for paired 1%, 10%, and 50% exits. This is caused by the flash path moving SR
value into JR and increasing `vmDR`; it is not a silent loss after a successful min-output check.

## Target compatibility boundary

The selected natural target SR basket vector exits from 1% through 100% with at most
`0.160259718123065%` fee. The selected natural target SR flash vector has a zero SR fee. The
public target FeePolicy returns the same 73.8808066073795619% fee as the clean-room FeePolicy when
given the local high-VM DR input. Therefore the curve is compatible, but the bounded evidence does
not show whether a real target lifecycle reaches this local reserve composition.

The target-alignment decision is now explicit: retain the observed distinction between basket
exits and single-asset exits. The target does not turn a basket redemption into a guaranteed
low-fee cbBTC withdrawal. The bounded replayed Router paths instead compose Vault redemption with
Controller flash redemption (and, for the USD route, a DEX leg) and enforce the caller's exact
minimum output. See `TARGET_EXIT_PATH_PARITY_CLOSURE.md` for the reproducible target/local
vectors. No queue, inventory backstop, subsidy, or FeePolicy rewrite is part of the compatibility
implementation.

## Remaining product decision

The following are not code defects that can be safely "fixed" by changing a target-compatible
fee curve:

1. A user who wants cbBTC rather than the reserve basket must accept a quoted `minUnderlyingOut`,
   wait for a more favorable state, or use a future optional settlement venue.
2. A user who receives tranche assets has no protocol-guaranteed secondary-market price today.
3. A guaranteed low-fee single-sided exit needs a product rule that changes economics: mandatory
   basket acceptance, a queue plus later rebalance, or a funded inventory/market-maker with an
   explicit quote and capital limit.

None of those economics are implemented here. Adding one without a policy decision would stop
being a 1:1 clean-room reconstruction.

## Regression coverage

- `test/GenesisDeployment.t.sol::testExitSafetySingleSideSrBasketExactMinMatrix`
- `test/GenesisDeployment.t.sol::testExitSafetyAcceptance`
- `test/GenesisDeployment.t.sol::testExitSafetySingleSide.*FeeCeilingSurvey`
- `test/GenesisDeployment.t.sol::testGenesisProportionalBasketAndFlashExitComparison`
- `test/UnderlyingSingleAssetRouter.t.sol::testJuniorRedeemMatchesBasketPlusFlashAndMinOutIsAtomic`
- `evidence/probe-tests/UnderlyingSingleAssetRouterPhase1Probe.t.sol::testNaturalNotesRedeemAndMinOutBoundaries`

