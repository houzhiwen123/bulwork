# Target natural lifecycle composition differential

## Result

Five bounded, previously archived **natural Base transactions** were replayed from their exact transaction prestates. All five pass exact regression assertions. In the four selected product flows that change Junior reserves, the full Junior delta is an idle-cbBTC delta and the ordered tranche fingerprint is unchanged. The selected Senior flash mint does not change Junior reserves.

This is **TARGET-CONFIRMED for these five vectors only**. It supports the narrower conclusion that the sampled Vault/Router product flows route their Junior-side change through `flashMint2` or `flashRedeem2`-style idle-underlying movement rather than by adding/removing Junior tranche inventory. It does not show that a direct tranche-funded Controller mint is impossible, unused in other history, or prohibited by the target.

The PairRouter row was initially considered a possible no-Controller control. That is incorrect: its archived arguments include `jrUnderlyingIn = 46,799`, and the replay confirms the same 46,799-unit Junior idle-underlying increase. It is a second dual-vault product-flow vector, not a control.

## Evidence boundary

- Target: public Base (`chainId 8453`) only, replayed on a local Foundry fork at the original transaction prestate (`createSelectFork(rpc, txHash)` followed by `vm.transact(txHash)`).
- Target Controller proxy: `0x682F3a053B0260daD4EbEee3924B1618B330A200`, codehash `0x2439ee0ade6a1d06e3704a98bcd13ba2efd1426e8bf25d3456caa16f741f2e2e`.
- Target implementation: `0x16e324BAe2098317477129a5E71f770bFf51f02a`, codehash `0xc18d3bcb6fb9e0f54b93f7d431901e13ee879a86502da786841e2f12d9606e31`.
- No target storage/balance mutation (`deal`/`store`), wallet, private key, signature, broadcast, target source, or frontend bundle was used.
- The vector inventory was limited to five already archived transactions. This is not a new full-chain scan.

## Exact replay observations

| Natural route | Block / tx index | Transaction | Junior supply delta | Junior reserve / idle delta | Post `vmDR` | Junior tranches |
|---|---:|---|---:|---:|---:|---|
| Senior Vault flash mint | 51,753,826 / 26 | `0x07114c…542ff` | 0 | 0 / 0 | 0.997801289674796603 | unchanged |
| Junior Vault flash mint | 51,777,393 / 141 | `0x8eda4d…778e0` | +72,081,351,896 | +856,406 / +856,406 | 0.991639223764435075 | unchanged |
| Junior Vault flash redeem | 52,543,960 / 64 | `0x356229…9259b` | -244,104,743,210 | -2,896,806 / -2,896,806 | 0.999558697998811684 | unchanged |
| Junior single-asset Router deposit | 53,372,806 / 52 | `0x14d7b7…361fa` | +14,411,197,784 | +166,464 / +166,464 | 1.002746416740027322 | unchanged |
| PairRouter dual-vault deposit | 52,951,098 / 93 | `0x9332e8…456f7` | +3,991,757,196 | +46,799 / +46,799 | 1.002894667332216205 | unchanged |

For every pre/post checkpoint, the probe independently proves, per wei:

```text
reserveValue = idleUnderlying + sum(trancheValue)

jrVm = floor((idleUnderlying * 1e18
              + sum(trancheValue * trancheVolatilityMultiplier)) / reserveValue)
```

It also recomputes `subDR` and `vmDR` using the target's public `computeDRs` view. The stored state and all derived values agree per wei before and after every replay.

## What this changes

`TARGET_LOCAL_DR_STATE_CONSTRUCTION_DIFFERENTIAL.md` already establishes that the local high-VM state was constructed by repeated **tranche-only** epochs, not by either tested local rollover. This new target evidence closes part of the product-lifecycle gap: the five chosen natural Vault/Router entry and exit paths do not add that tranche exposure; they change the idle share instead.

It does **not** close the remaining compatibility/economic question. No archived natural direct `mint2` transaction was in the bounded vector set, so direct-mint prevalence and any operator or Vault policy that limits it remain UNKNOWN. The local exit-safety issue remains a LOCAL-CLEANROOM risk until a full local lifecycle policy and a separately bounded target comparison establish the relevant composition limits.

## Reproduce

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path \
  evidence/probe-tests/TargetNaturalLifecycleCompositionDifferential.t.sol -vv
```

## Validation

- Target fork replay: **5 passed, 0 failed, 0 skipped**.
- Every replay has exact supply/reserve/idle/`vmDR` assertions and an unchanged ordered Junior tranche fingerprint assertion.
- Current `GenesisDeploymentTest`: **27 passed, 0 failed, 0 skipped**.
- Complete offline repository suite: **38 suites, 323 passed, 0 failed, 0 skipped**.
- `forge fmt --check`, `jq empty`, and `git diff --check` passed.
- The probe was compiled with Solidity `0.8.24`; no production contract was modified.
