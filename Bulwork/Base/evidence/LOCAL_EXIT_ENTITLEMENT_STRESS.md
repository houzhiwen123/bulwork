# Local exit-entitlement stress matrix

**Classification:** `LOCAL-CLEANROOM`; this record is not a target-compatibility
claim and not a real-funds release approval.

## Scope and boundary

This matrix exercises only the repository's own Solidity contracts and mocks.
It uses no public-chain reads, wallet, private key, signature, broadcast, or
external account state. It does not change `FeePolicy` or any production
contract. The result is therefore evidence about the local implementation in
the covered states only.

The mandatory safe path assessed here is a direct pro-rata **Vault basket
redeem**. It returns underlying plus the selected Perp token. It is deliberately
not a claim that a single-asset/flash exit is inexpensive or always available.

## Result

The new two-user test passes after an eight-week bounded stress sequence:

`82k -> 79k -> 84k -> 8k -> 800k -> 40k -> 160k -> 80k`.

At each week the local fixture advances time, changes the mock price, attempts
maintenance, performs the existing bounded rebalance setup, and attempts
rollover. The test requires at least one successful upkeep, rebalance and
rollover. Two independent users deposit into both Senior and Junior Vaults,
then redeem in this order:

1. user A: one third of Senior notes;
2. user B: all Junior notes;
3. user B: all Senior notes;
4. user A: one half of Junior notes;
5. user A: remaining Senior notes;
6. user A: remaining Junior notes.

Before every direct Vault redemption the test reads `computeRedemptionAmts`.
The returned underlying and Perp values, and each user's token-balance deltas,
must equal that immediately preceding quote exactly. Both users end with zero
notes. Each Vault's total note supply returns exactly to its pre-deposit
fixture baseline; this is intentionally stronger and more accurate than
assuming that the fixture's pre-existing seed equals `MINIMUM_LIQUIDITY`.
Tracked underlying and both Perp supplies reconcile to total supply, and the
Router has zero token dust.

## Matrix

| path | evidence | result | classification | boundary |
| --- | --- | --- | --- | --- |
| Paired Controller reserve-basket exit, 1% through 100% | ten independent local snapshots, exact min and `+1` failure | pass; effective basket fee stays below 5% in the fixed state | LOCAL-CLEANROOM | applies to paired proportional `redeem2`; not a claim about all states |
| SR-only basket exit at 5% or 10% per-stage ceiling | 64-stage bounded local survey | incomplete | LOCAL-CLEANROOM | an availability/economic gap; not proof that every possible schedule fails |
| SR-only basket exit at 25%; JR-only at 5% | bounded local survey | pass | LOCAL-CLEANROOM | fixed state and policy only |
| Flash/single-asset exit | exact `minOut` failure boundaries plus local comparison | execution min-out is atomic; economic fallback remains open | LOCAL-CLEANROOM | this matrix does not accept the flash path as the mandatory safe exit |
| Eight-price, multi-epoch, single-user Vault basket exit | upkeep, rebalance, rollover and final basket exits | pass | LOCAL-CLEANROOM | covered fixture sequence only |
| Eight-price, multi-epoch, **two-user mixed-order** Vault basket exit | new exact quote/delta test | pass | LOCAL-CLEANROOM | direct Vault basket redeem only; target equivalence remains unproven |
| 100% fee signal / recovery | forced local failure fingerprint then fee restoration | failure atomic; later exit succeeds | LOCAL-CLEANROOM | validates local rollback and recovery, not a production policy recommendation |

## Validation completed for this record

| scope | result |
| --- | --- |
| Focused exit matrix | 10 passed: proportional rows, single-side ceilings, flash comparison, extreme state, atomic recovery, and two-user mixed-order test |
| Operational hardening suite | 4 passed: alternating single-side exit availability, eight-epoch basket exit, 100% fee rollback/recovery, two-user mixed-order exact quote entitlement |
| Full-protocol state machine | 5 passed; each invariant ran 64 sequences of 2,048 operations (81,920 calls per invariant) over Vaults, Routers, DEX, price, epochs, rollover and injected failures |
| PairRouter failure/refund matrix | 20 passed: partial fills, refunds, min-out boundary, health/upkeep failure rollback and zero Router dust |
| Underlying single-asset Router matrix | 5 passed: exact/min-out boundary, Junior basket+flash result, one-unit rounding/refund and dust isolation |

## Explicitly unresolved

- A complete low-fee exit guarantee for a single-sided SR holder is still not
  demonstrated.
- Returned tranche market liquidity and liquidation price are outside this
  Vault-basket test.
- The local high-VM lifecycle state is not proven reachable in the target from
  a natural historical vector.
- This matrix does not establish target historical execution for the two-user
  ordering scenario.

## Reproduce

```sh
forge test --offline --threads 1 \
  --match-path test/OperationalStatefulInvariant.t.sol \
  --match-contract OperationalEconomicHardeningPhase2Test -vv

forge test --offline --threads 1 \
  --match-test 'test(ExitSafetyAcceptance|GenesisProportionalBasketAndFlashExitComparison|ExitSafetySingleSideSrFivePercentFeeCeilingSurvey|ExitSafetySingleSideSrTenPercentFeeCeilingSurvey|ExitSafetySingleSideSrTwentyFivePercentFeeCeilingSurvey|ExitSafetySingleSideJrFivePercentFeeCeilingSurvey|EightEpochExtremePriceRolloverRebalanceAndBasketExit|AlternatingSingleSidePriceShockFlowsRemainExitAvailable|HundredPercentFeeFailureIsAtomicAndRecoveryRestoresExit|TwoUsersMixedOrderBasketExitHonorsExactQuotesAfterStress)' -vv

forge test --offline --threads 1 --match-path test/FullProtocolStatefulInvariant.t.sol -vv
forge test --offline --threads 1 --match-path test/PairRouter.t.sol -vv
forge test --offline --threads 1 --match-path test/UnderlyingSingleAssetRouter.t.sol -vv
```
