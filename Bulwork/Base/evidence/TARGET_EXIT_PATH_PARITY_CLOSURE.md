# Target exit-path parity closure

## Decision

The clean-room implementation follows the **observed 2Factor exit paths**. This closure does not
add an exit queue, a liquidity subsidy, an inventory backstop, or a modified FeePolicy. Those
would be new product economics, not a 1:1 compatibility repair.

All target observations below use public Base state in local Foundry forks only. They use no
wallet, private key, signature, broadcast, target-storage mutation, or target source.

## Reproduced target observations

The following target probes were rerun on 2026-11-21 against `https://mainnet.base.org`:

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path evidence/probe-tests/UnderlyingSingleAssetRouterPhase1Probe.t.sol \
  --match-test 'test(LocalRouterMatchesNaturalJuniorRedeemExactly|SameTargetRouterMatchesNaturalSeniorRedeemAndMinOutExactly)' -vv

FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path evidence/probe-tests/TargetRealHolderExitReplay.t.sol \
  --match-test 'testRouterHistorical(NaturalHolderExitAndExactMinOutBoundary|SrExitLiquiditySource|SrBasketExitFeeControl)' -vv
```

Both commands passed: five selected target/local parity tests, zero failures.

| Observed path | Target behavior fixed by evidence | Clean-room status |
|---|---|---|
| Controller basket exit | `redeem2` returns the reserve basket; selected natural SR-only control returns three tranche entries and no idle cbBTC. It is not a forced cbBTC exit. | Existing basket implementation; no new economic rule required. |
| Controller SR flash exit | The selected target state begins with zero idle SR cbBTC. The Controller transfers SR reserve value into JR, routes JR cbBTC through itself, and pays the holder atomically. Selected fee is zero. | Existing guarded reserve-recovery path is separately LOCAL-CLEANROOM; its external result follows the observed sequence. |
| Underlying single-asset Router | Router redeems Vault notes, combines direct Vault cbBTC with selected-side `flashRedeem2` cbBTC, then enforces `minUnderlyingOut`. Natural Junior and Senior vectors match exactly; observed Senior output is `205750` cbBTC units. | TARGET/LOCAL selected-vector parity confirmed. |
| USD single-asset Router | Historical router flow burns USD Vault notes, combines the direct USD leg with a Perp SR -> Controller -> DEX leg, and enforces aggregate `minOut`. | Target replay and its exact/`+1` failure boundary are retained in `TargetRealHolderExitReplay.t.sol`; no local USD-router redesign is implied. |

## Minimum-output boundary

For the selected target single-asset paths, a minimum equal to the observed output succeeds. A
minimum of output plus one fails atomically; the historical USD Router test preserves the complete
pre-call fingerprint. The observed error for that Router boundary is `SlippageTooHigh()`
(`0x850c6f76`). This is the compatible user protection: a quote may be high-fee or may return a
tranche basket, but it cannot settle below the caller's chosen lower bound.

## What this does and does not establish

- **TARGET-CONFIRMED, bounded:** the listed basket, underlying-router, and USD-router paths;
  their selected exact-minimum success and `+1` atomic failure boundaries; and the selected
  SR-to-JR flash liquidity route.
- **Not established:** every historical state, all possible Router versions, a target-wide
  assertion that no deferred/keeper-mediated exit exists, or a guaranteed external market for a
  returned tranche.
- **LOCAL-CLEANROOM only:** the synthetic high-VM exit-fee survey. Target FeePolicy evaluates the
  same DR input the same way, but bounded target history has not shown that complete lifecycle.

Accordingly, the local high single-asset fee is not a reason to modify the compatible curve or to
insert an unobserved queue. It remains a product/economic risk to disclose if this clean-room
system is ever redesigned for real users.

## No production-contract delta

This closure records a successful compatibility replay, not a source-code defect. No production
Solidity contract changes are made by this evidence update.

