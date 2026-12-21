# Target 2Factor public-function coverage audit

## Boundary

- Chain / block: Base `8453` / `54,990,962`.
- Clean-room baseline: `bd19f06b4611d5dcfcd233e59d1f98966f7209ca`.
- Target functions come from exact-match Sourcify ABIs, except PairRouter, whose two selectors come from pinned runtime bytecode.
- External tokens/oracles/DEX/CoW/Morpho and generic proxy fallback/admin surfaces are excluded.
- ABI equality alone is never marked 1:1. `EXACT_1_TO_1` requires existing target/local runtime evidence.

## Status totals

| Status | Count |
|---|---:|
| `CONFIRMED_DIVERGENCE` | 19 |
| `EXACT_1_TO_1` | 373 |
| `UNKNOWN` | 3 |

Three rows remain `UNKNOWN`: the two PairRouter runtime selectors lack verified Solidity signatures, and direct `mint2` still lacks a natural-history top-level transaction. Confirmed production hardening differences are reported separately as `CONFIRMED_DIVERGENCE`, not hidden inside `UNKNOWN`.

## Verification snapshot

- Runtime-size artifact gate: `PASS`; PerpController runtime is `22,461` bytes, USD Vault is `22,673` bytes, PerpToken is `14,594` bytes, PerpJuniorToken is `14,746` bytes and Inventory is `8,377` bytes. Production `forge build --skip test --sizes` succeeds.
- Aggregate verification is `508 passed / 0 failed / 0 skipped` across 71 test contracts in seven disjoint groups. The eight normally gated Planner/Policy survey tests were rerun with `DIFF_SURVEY=1`. A one-process `forge test` compile is not claimed: Solc 0.8.24 raises a Yul stack-depth exception only when every test contract is compiled in one unit; each disjoint group and the production build compile successfully.
- Controller storage layout: `84/84`; USD Vault and Underlying Vault layouts, frozen Underlying Vault ABI, `forge fmt --check`, and `git diff --check`: `PASS`.
- Management-function closure: target runtime `5/5`, local regression `8/8`, and historical target/local terms `2/2`; all are exact. Inventory target/local fork verification: `14/14` across five historical replays, nine direct callback boundaries and three nested-loan cases in the affected suites; local Inventory unit suite: `11/11`. DEX Strategy P0 target fork matrix: `4/4` (28 invalid selectors, 256/256 new `maxFillable` vectors, zero-liquidity and bidirectional partial-fill branches); affected local regressions: `10/10`. Perp asset-failure target fork matrix: `11/11`; isolated research artifact: `9/9`; hardened product: `7/7`; Perp JR approval target fork matrix: `3/3`; Perp/USD Swap Router target fork matrix: `10/10`. Production Strategy and Controller sources remain unchanged.

## Contract ABI, event and error comparison

| Contract | Functions exact ABI / target | Events exact ABI / target | Errors exact selector / target |
|---|---:|---:|---:|
| PerpController | 58 / 58 | 6 / 6 | 23 / 23 |
| FeePolicy | 20 / 20 | 3 / 3 | 10 / 10 |
| PerpBalancer | 6 / 6 | 1 / 1 | 4 / 4 |
| BondIssuer | 20 / 20 | 3 / 3 | 7 / 7 |
| BondsManager | 40 / 40 | 7 / 7 | 21 / 21 |
| Tranche | 19 / 19 | 4 / 4 | 11 / 11 |
| Perp SR | 28 / 28 | 6 / 6 | 13 / 14 |
| Perp JR | 31 / 31 | 6 / 6 | 13 / 14 |
| UnderlyingOracle | 8 / 8 | 0 / 0 | 4 / 4 |
| USD Vault | 69 / 69 | 9 / 9 | 23 / 25 |
| UnderlyingPerpVault (JR/SR shared) | 49 / 49 | 9 / 9 | 24 / 25 |
| PairRouter | 0 / 2 | UNKNOWN | UNKNOWN |
| Core Router | 6 / 6 | 0 / 0 | 3 / 3 |
| Perp/USD Swap Router | 2 / 2 | 0 / 0 | 3 / 3 |
| USD SingleAssetRouter | 2 / 2 | 0 / 0 | 3 / 3 |
| Underlying SingleAssetRouter | 2 / 2 | 0 / 0 | 2 / 2 |
| UniswapV3DexStrategy | 14 / 14 | 0 / 0 | 3 / 5 |
| Inventory | 19 / 19 | 0 / 0 | 7 / 7 |

PairRouter has no verified ABI; its two runtime selectors are listed as `UNKNOWN`. The JSON ledger preserves every target/local event signature, indexed layout, topic and error selector.

## Money-impacting open entries

| Priority | Target function | Local mapping | Why open |
|---|---|---|---|
| P0_FUNDS | `PerpController.mint2((address,uint256),(address,uint256),uint256,uint256)` | `mint2((address,uint256),(address,uint256),uint256,uint256)` | Synthetic behavior is constrained, but a 5.33M-block OpFees-subset scan found no natural direct mint2 and the broader tranche-transfer scan stopped on public-RPC limits; the natural path remains unknown. |
| P0_FUNDS | `PairRouter.UNKNOWN (observed static 16-word deposit layout)` | `PairRouter fallback -> target deposit layout` | Five natural deposits and an exact transaction-index replay establish the static 3-address + 12-uint256 + bool layout, direct USD input/trade path, caller settlement and six returns; only the original Solidity name/signature remains unknown. |
| P0_FUNDS | `PairRouter.UNKNOWN (observed static 15-word redeem layout)` | `PairRouter fallback -> redeem(RedeemParams)` | The 15-word layout, natural path, partial fills, and successful state-changing upkeep behavior match exactly; only the original Solidity name/signature and natural successful-upkeep reachability remain unknown. |

## Confirmed target/local divergences

These are no longer evidence gaps. Target behavior is known, but production intentionally differs.

| Target function | Local mapping | Confirmed difference |
|---|---|---|
| `BondIssuer.init(address,address)` | `init(address,address)` | Target accepts zero dependencies and initializes ratio/maturity/offset to zero; production rejects zero dependencies and installs configured operating defaults. |
| `BondsManager.addAsset(address)` | `addAsset(address)` | Target accepts address(0); production rejects it. |
| `BondsManager.addIssuer(address)` | `addIssuer(address)` | Target accepts address(0); production rejects it. |
| `BondsManager.init(address)` | `init(address)` | Target accepts a zero tranche implementation; production rejects it. |
| `BondsManager.removeAsset(address)` | `removeAsset(address)` | Target retains the removed asset's oracle mapping; production clears stale oracle state. |
| `BondsManager.updateOracle(address,address)` | `updateOracle(address,address)` | Target writes an oracle for an unregistered asset; production requires prior asset registration. |
| `PerpController.init(address,address,address)` | `init(address,address,address)` | Target accepts zero dependencies and starts with bootstrap defaults; production validates dependencies and installs the local deployment profile. |
| `FeePolicy.init()` | `init()` | Target starts with shared 30-lag defaults and makes the initializer caller the fee collector; production starts with the locally configured policy profile. |
| `FeePolicy.updateFeeParams((((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64),(((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64))` | `updateFeeParams((((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64),(((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64))` | Target accepts curve impacts above WAD and a rising left edge; production rejects configurations that can make endpoint extrapolation unsafe. |
| `Perp JR.bondDepositsForRollover(address,(bytes32,uint256)[])` | `bondDepositsForRollover(address,(bytes32,uint256)[])` | Research code matches target trust in a supplied non-empty manager; production pins the manager. |
| `Perp JR.handleTransferReservesIn((uint256,(address,uint256)[]))` | `handleTransferReservesIn((uint256,(address,uint256)[]))` | Research code matches the target downstream-failure surface; production retains canonical-manager validation. |
| `Perp JR.recover()` | `recover()` | Research code matches the target poisoned-row behavior; production prevents that state. |
| `Perp JR.registerTranche(address)` | `registerTranche(address)` | Research code matches target arbitrary-address registration; production requires a canonical tranche. |
| `Perp JR.transferReservesTo(address,(uint256,(address,uint256)[]))` | `transferReservesTo(address,(uint256,(address,uint256)[]))` | Research code matches target auto-registration and token failures; production retains canonical/registered checks. |
| `Perp SR.handleTransferReservesIn((uint256,(address,uint256)[]))` | `handleTransferReservesIn((uint256,(address,uint256)[]))` | Research code matches the target downstream-failure surface; production retains canonical-manager validation. |
| `Perp SR.recover()` | `recover()` | Research code matches the target poisoned-row behavior; production prevents that state. |
| `Perp SR.registerTranche(address)` | `registerTranche(address)` | Research code matches target arbitrary-address registration; production requires a canonical tranche. |
| `Perp SR.transferReservesTo(address,(uint256,(address,uint256)[]))` | `transferReservesTo(address,(uint256,(address,uint256)[]))` | Research code matches target auto-registration and token failures; production retains canonical/registered checks. |
| `USD Vault.updateSwapper(address,bool)` | `updateSwapper(address,bool)` | Target can authorize address(0) as a swapper; production rejects the zero address. |

## Complete function ledger

### PerpController

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `acceptOwnership() / 0x79ba5097` | `acceptOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `availPerpJrLiquidity() / 0xb32d0f4c` | `availPerpJrLiquidity()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `balancer() / 0xe563037e` | `balancer()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `collectedFeeBal(address) / 0xff2faa77` | `collectedFeeBal(address)` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `computeDRs(((uint256,uint256,uint256),(uint256,uint256,uint256)),uint256,uint256) / 0x80bb4faf` | `computeDRs(((uint256,uint256,uint256),(uint256,uint256,uint256)),uint256,uint256)` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `feePolicy() / 0x82589038` | `feePolicy()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `flashMint2(uint256,uint256,uint256,uint256) / 0x00a9fae0` | `flashMint2(uint256,uint256,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `flashRedeem2(uint256,uint256,uint256) / 0x6366884c` | `flashRedeem2(uint256,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `init(address,address,address) / 0x184b9559` | `init(address,address,address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `issuer() / 0x1d143848` | `issuer()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `keeper() / 0xaced1661` | `keeper()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `lastRebalanceTimestampSec() / 0x3f280af8` | `lastRebalanceTimestampSec()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `latestBondInfo() / 0x0afecb5c` | `latestBondInfo()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `minCleanupVal() / 0x54e2c352` | `minCleanupVal()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `minMaturitySec() / 0xa91eff18` | `minMaturitySec()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `mint2((address,uint256),(address,uint256),uint256,uint256) / 0x4ae1f92d` | `mint2((address,uint256),(address,uint256),uint256,uint256)` | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **UNKNOWN** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pauseSystemOps(bool) / 0x7d0ab850` | `pauseSystemOps(bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `pauseUserOps(bool) / 0x6a882a3a` | `pauseUserOps(bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `pendingOwner() / 0xe30c3978` | `pendingOwner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `perpJr() / 0x9417cf84` | `perpJr()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `perpJrReservedUnderlyingAmt() / 0xc2f14e32` | `perpJrReservedUnderlyingAmt()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `perpJrReservedUnderlyingPerc() / 0x9afe1c97` | `perpJrReservedUnderlyingPerc()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `perpSr() / 0x1cbe1565` | `perpSr()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `protocolFeeBals(address) / 0x5ff690f7` | `protocolFeeBals(address)` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `pullProtocolFees(address,address,uint256) / 0x575c082b` | `pullProtocolFees(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `rebalance() / 0x7d7c2a1c` | `rebalance()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `rebalanceFreqSec() / 0xead5f630` | `rebalanceFreqSec()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `rebalanceWindow(uint256) / 0x89669d3a` | `rebalanceWindow(uint256)` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `rebalanceWindowLengthSec() / 0x70a3a113` | `rebalanceWindowLengthSec()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `rebalanceWindowOffsetSec() / 0x6df41058` | `rebalanceWindowOffsetSec()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `redeem2(uint256,uint256,uint256) / 0x01c99395` | `redeem2(uint256,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `reservedPerpJrLiquidity() / 0x265cb8c5` | `reservedPerpJrLiquidity()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `resetUnderlyingOracle() / 0x62ea3856` | `resetUnderlyingOracle()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `rollover() / 0xb056b49a` | `rollover()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `setUnderlyingOracle() / 0xfe0effdc` | `setUnderlyingOracle()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `systemDeviations() / 0xf44cd123` | `systemDeviations()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `systemOpsPaused() / 0x282e21b1` | `systemOpsPaused()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `systemReserveState() / 0xf1238945` | `systemReserveState()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `targetPerpJrVM() / 0x46b16687` | `targetPerpJrVM()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `targetSystemRatio() / 0xd0b976d1` | `targetSystemRatio()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `underlyingOracle() / 0x12c46e61` | `underlyingOracle()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateDRTargets(uint256,uint256) / 0xee1ab223` | `updateDRTargets(uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateFeePolicy(address) / 0x69f6f92c` | `updateFeePolicy(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateIssuer(address) / 0x78312435` | `updateIssuer(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateKeeper(address) / 0x97790217` | `updateKeeper(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateLiquidityThresholds(uint256,uint64) / 0x875bbd14` | `updateLiquidityThresholds(uint256,uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateMinCleanupVal(uint256) / 0x2476d601` | `updateMinCleanupVal(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updatePerpBalancer(address) / 0x596209d5` | `updatePerpBalancer(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateRebalanceWindow(uint32,uint32,uint32) / 0x6af088fd` | `updateRebalanceWindow(uint32,uint32,uint32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateRolloverEligibility(uint32) / 0xa2e66247` | `updateRolloverEligibility(uint32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `updateValueCap(uint256) / 0x9e004be5` | `updateValueCap(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `upkeep() / 0x2cf4704a` | `upkeep()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `userOpsPaused() / 0x917b7b42` | `userOpsPaused()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |
| `valueCap() / 0xce33458d` | `valueCap()` | CONFIRMED | N/A | N/A | N/A | `CONTROLLER_PROBES.md`, `CONTROLLER_PROBES_2.md`, `ROUND6_PROBES.md` | **EXACT_1_TO_1** |

### FeePolicy

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `acceptOwnership() / 0x79ba5097` | `acceptOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `computeOpFees((bool,bool,(uint256,uint256,uint256,uint256))) / 0xd3e30326` | `computeOpFees((bool,bool,(uint256,uint256,uint256,uint256)))` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `computeRebalanceVal(uint256,uint256,uint256) / 0x99d6cbe2` | `computeRebalanceVal(uint256,uint256,uint256)` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `init() / 0xe1c7392a` | `init()` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pendingOwner() / 0xe30c3978` | `pendingOwner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `perpJrAUMFeePerc() / 0x0165e6fc` | `perpJrAUMFeePerc()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `perpJrDebasement() / 0x1b310936` | `perpJrDebasement()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `perpJrFees() / 0xc402283b` | `perpJrFees()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `perpSrAUMFeePerc() / 0xee580cb5` | `perpSrAUMFeePerc()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `perpSrDebasement() / 0xe1d04ddf` | `perpSrDebasement()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `perpSrFees() / 0x00a74604` | `perpSrFees()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `protocolFeeCollector() / 0x850a1501` | `protocolFeeCollector()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `protocolMaxOpFeePerc() / 0x751284fe` | `protocolMaxOpFeePerc()` | CONFIRMED | N/A | N/A | N/A | `TARGET_EXIT_FEE_DIFFERENTIAL.md`, `FEE_POLICY_SEMANTICS_MATRIX.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `updateAumFeePerc(uint64,uint64) / 0x7c30dac0` | `updateAumFeePerc(uint64,uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `updateFeeParams((((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64),(((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64)) / 0x9258a65e` | `updateFeeParams((((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64),(((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),((uint256,uint256),(uint256,uint256),(uint256,uint256),(uint256,uint256)),uint64,uint64))` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `updateProtocolFeeConfig(uint64,address) / 0xd0128eb2` | `updateProtocolFeeConfig(uint64,address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `updateRebalanceParams((uint64,(uint256,uint256)),(uint64,(uint256,uint256))) / 0x92505b25` | `updateRebalanceParams((uint64,(uint256,uint256)),(uint64,(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |

### PerpBalancer

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `computeBackupRolloverPolicy((uint256,uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[],((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256) / 0x1bb1f809` | `computeBackupRolloverPolicy((uint256,uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[],((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256)` | CONFIRMED | N/A | N/A | N/A | `PLANNER_COMPATIBILITY_CLOSURE.md`, `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` | **EXACT_1_TO_1** |
| `computePerpJrLiquidity((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),(uint256,uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[],((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256) / 0x10d43fc4` | `computePerpJrLiquidity((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),(uint256,uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[],((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256)` | CONFIRMED | N/A | N/A | N/A | `PLANNER_COMPATIBILITY_CLOSURE.md`, `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` | **EXACT_1_TO_1** |
| `computePerpSrRolloverPlan((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),(uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),address,uint32,uint256) / 0x103ad7f0` | `computePerpSrRolloverPlan((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),(uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),address,uint32,uint256)` | CONFIRMED | N/A | N/A | N/A | `PLANNER_COMPATIBILITY_CLOSURE.md`, `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` | **EXACT_1_TO_1** |
| `computePerpSrRolloverState((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint32,address) / 0x00f8f018` | `computePerpSrRolloverState((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint32,address)` | CONFIRMED | N/A | N/A | N/A | `PLANNER_COMPATIBILITY_CLOSURE.md`, `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` | **EXACT_1_TO_1** |
| `computeRolloverPolicy((uint256,uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[],((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256[],uint256) / 0xc1a30d92` | `computeRolloverPolicy((uint256,uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[],((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256[],uint256)` | CONFIRMED | N/A | N/A | N/A | `PLANNER_COMPATIBILITY_CLOSURE.md`, `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` | **EXACT_1_TO_1** |
| `computeSystemRebalancePlan((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256) / 0x0ec27e16` | `computeSystemRebalancePlan((uint256,((uint256,uint256,uint256,uint256,uint256,bool,uint64,uint64,uint64,bytes32,bool,address,address,address),uint256,uint256)[]),uint256)` | CONFIRMED | N/A | N/A | N/A | `PLANNER_COMPATIBILITY_CLOSURE.md`, `TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md` | **EXACT_1_TO_1** |

### BondIssuer

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `acceptOwnership() / 0x79ba5097` | `acceptOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `activeBondIDs() / 0x0c74a46e` | `activeBondIDs()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `bondsManager() / 0xcb5fae76` | `bondsManager()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `cleanupMature() / 0x2221e04c` | `cleanupMature()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `init(address,address) / 0xf09a4016` | `init(address,address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `issue() / 0xd383f646` | `issue()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `issueWindowOffsetSec() / 0xd3cf9e30` | `issueWindowOffsetSec()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `lastIssueWindowTimestamp() / 0x7c46dc2b` | `lastIssueWindowTimestamp()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `latestBondID() / 0xb40fb6bc` | `latestBondID()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `latestBondInfo() / 0x0afecb5c` | `latestBondInfo()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `maxMaturitySec() / 0xb1aa4b29` | `maxMaturitySec()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `minIssueTimeIntervalSec() / 0xe1b43ba2` | `minIssueTimeIntervalSec()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pendingOwner() / 0xe30c3978` | `pendingOwner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `srTrancheRatio() / 0xd535876c` | `srTrancheRatio()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `ROUND10_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `updateBondConfig(uint64,uint32) / 0x4eda3a3c` | `updateBondConfig(uint64,uint32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `updateIssuanceTimingConfig(uint32,uint32) / 0x370a1f85` | `updateIssuanceTimingConfig(uint32,uint32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |

### BondsManager

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `acceptOwnership() / 0x79ba5097` | `acceptOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `addAsset(address) / 0x298410e5` | `addAsset(address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `addIssuer(address) / 0x20694db0` | `addIssuer(address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `assetAt(uint256) / 0xaa9239f5` | `assetAt(uint256)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `assetCount() / 0xeafe7a74` | `assetCount()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `assetPrice(address) / 0xb883b058` | `assetPrice(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `bondClaim(bytes32) / 0x2db7bb85` | `bondClaim(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `bondsData(bytes32) / 0x2123060a` | `bondsData(bytes32)` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `computeBondID(address,address,uint64,uint64,uint256) / 0x33789b4f` | `computeBondID(address,address,uint64,uint64,uint256)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `computeSettlement(uint64,uint256,uint256,uint256) / 0xf45ed65a` | `computeSettlement(uint64,uint256,uint256,uint256)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `createBond(address,uint64,uint64) / 0x5be3676a` | `createBond(address,uint64,uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md`, `BONDS_MANAGER_BOND_CREATED_LAYOUT.md` | **EXACT_1_TO_1** |
| `data(bytes32) / 0x0147fb0c` | `data(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `deposit(bytes32,uint256) / 0x1de26e16` | `deposit(bytes32,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `init(address) / 0x19ab453c` | `init(address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `isMature(bytes32) / 0xcea3a4a2` | `isMature(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `isValidBond(bytes32) / 0x11220719` | `isValidBond(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `isValidTranche(address) / 0x1e917fba` | `isValidTranche(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `jrTranche(bytes32) / 0x0e70d821` | `jrTranche(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `mature(bytes32) / 0x18c72027` | `mature(bytes32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `maturityDate(bytes32) / 0x065dad8f` | `maturityDate(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `oracleOf(address) / 0xf890e286` | `oracleOf(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `oracles(address) / 0xaddd5099` | `oracles(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pendingOwner() / 0xe30c3978` | `pendingOwner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `redeem(bytes32,uint256,uint256) / 0xd2b29d70` | `redeem(bytes32,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `redeemAll((bytes32,uint256,uint256)[]) / 0x43027cbf` | `redeemAll((bytes32,uint256,uint256)[])` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `redeemImmature(bytes32,uint256,uint256) / 0xdcd6be77` | `redeemImmature(bytes32,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `redeemMature(bytes32,bool,uint256) / 0xa6ae5f2f` | `redeemMature(bytes32,bool,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `removeAsset(address) / 0x4a5e42b1` | `removeAsset(address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `removeIssuer(address) / 0x47bc7093` | `removeIssuer(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `secondsToMaturity(bytes32) / 0x2bbe4bea` | `secondsToMaturity(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `srTranche(bytes32) / 0xa63e9cf6` | `srTranche(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `trancheData(bytes32,bool) / 0x117df45d` | `trancheData(bytes32,bool)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `trancheImpl() / 0x2b4e6657` | `trancheImpl()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `tranches(bytes32) / 0xddebe60d` | `tranches(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `tryMature(bytes32) / 0x65f54e3a` | `tryMature(bytes32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `underlying(bytes32) / 0x20c6e397` | `underlying(bytes32)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `ROUND13_SYSTEM_GAPS.md` | **EXACT_1_TO_1** |
| `updateOracle(address,address) / 0x83d998ae` | `updateOracle(address,address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |

### Tranche

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `allowance(address,address) / 0xdd62ed3e` | `allowance(address,address)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `approve(address,uint256) / 0x095ea7b3` | `approve(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `balanceOf(address) / 0x70a08231` | `balanceOf(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `bondID() / 0x51441fb3` | `bondID()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `burn(address,uint256) / 0x9dc29fac` | `burn(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `data() / 0x73d4a13a` | `data()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `decimals() / 0x313ce567` | `decimals()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `init(address,bytes32,address,uint64,bool) / 0x78b3c2e1` | `init(address,bytes32,address,uint64,bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `isSenior() / 0x99ac9774` | `isSenior()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `manager() / 0x481c6a75` | `manager()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `mint(address,uint256) / 0x40c10f19` | `mint(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `name() / 0x06fdde03` | `name()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `symbol() / 0x95d89b41` | `symbol()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `totalSupply() / 0x18160ddd` | `totalSupply()` | CONFIRMED | N/A | N/A | N/A | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `transfer(address,uint256) / 0xa9059cbb` | `transfer(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `transferFrom(address,address,uint256) / 0x23b872dd` | `transferFrom(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND4_PROBES.md`, `TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |

### Perp SR

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `acceptOwnership() / 0x79ba5097` | `acceptOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `allowance(address,address) / 0xdd62ed3e` | `allowance(address,address)` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `approve(address,uint256) / 0x095ea7b3` | `approve(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `balanceOf(address) / 0x70a08231` | `balanceOf(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `burnFrom(address,uint256) / 0x79cc6790` | `burnFrom(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `controller() / 0xf77c4791` | `controller()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `decimals() / 0x313ce567` | `decimals()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `handleTransferReservesIn((uint256,(address,uint256)[])) / 0x4bb279fb` | `handleTransferReservesIn((uint256,(address,uint256)[]))` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `init(string,string,address,address) / 0x0e07f854` | `init(string,string,address,address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `logBalance(address) / 0xdb067b1b` | `logBalance(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `maxTrancheCount() / 0x650c699a` | `maxTrancheCount()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `mintTo(address,uint256) / 0x449a52f8` | `mintTo(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `name() / 0x06fdde03` | `name()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pendingOwner() / 0xe30c3978` | `pendingOwner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `recover() / 0xce746024` | `recover()` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `registerTranche(address) / 0x4230cc0d` | `registerTranche(address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `reserveData() / 0x289cc9c8` | `reserveData()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `reserves() / 0x75172a8b` | `reserves()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `symbol() / 0x95d89b41` | `symbol()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `totalSupply() / 0x18160ddd` | `totalSupply()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `transfer(address,uint256) / 0xa9059cbb` | `transfer(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `transferFrom(address,address,uint256) / 0x23b872dd` | `transferFrom(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `transferReservesTo(address,(uint256,(address,uint256)[])) / 0x29e81bd0` | `transferReservesTo(address,(uint256,(address,uint256)[]))` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `updateController(address) / 0x06cb5b66` | `updateController(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md` | **EXACT_1_TO_1** |

### Perp JR

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `acceptOwnership() / 0x79ba5097` | `acceptOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `allowance(address,address) / 0xdd62ed3e` | `allowance(address,address)` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `approve(address,uint256) / 0x095ea7b3` | `approve(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `balanceOf(address) / 0x70a08231` | `balanceOf(address)` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `bondDepositsForRollover(address,(bytes32,uint256)[]) / 0xb57b3436` | `bondDepositsForRollover(address,(bytes32,uint256)[])` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `burnFrom(address,uint256) / 0x79cc6790` | `burnFrom(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `controller() / 0xf77c4791` | `controller()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `decimals() / 0x313ce567` | `decimals()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `handleTransferReservesIn((uint256,(address,uint256)[])) / 0x4bb279fb` | `handleTransferReservesIn((uint256,(address,uint256)[]))` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `init(string,string,address,address) / 0x0e07f854` | `init(string,string,address,address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `logBalance(address) / 0xdb067b1b` | `logBalance(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `maxTrancheCount() / 0x650c699a` | `maxTrancheCount()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `mintTo(address,uint256) / 0x449a52f8` | `mintTo(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `name() / 0x06fdde03` | `name()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pendingOwner() / 0xe30c3978` | `pendingOwner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `primeApproval(address) / 0x397e327f` | `primeApproval(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `recover() / 0xce746024` | `recover()` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `registerTranche(address) / 0x4230cc0d` | `registerTranche(address)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `reserveData() / 0x289cc9c8` | `reserveData()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `reserves() / 0x75172a8b` | `reserves()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `revokeApproval(address) / 0x484685b0` | `revokeApproval(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `symbol() / 0x95d89b41` | `symbol()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `totalSupply() / 0x18160ddd` | `totalSupply()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `transfer(address,uint256) / 0xa9059cbb` | `transfer(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `transferFrom(address,address,uint256) / 0x23b872dd` | `transferFrom(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `transferReservesTo(address,(uint256,(address,uint256)[])) / 0x29e81bd0` | `transferReservesTo(address,(uint256,(address,uint256)[]))` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **CONFIRMED_DIVERGENCE** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |
| `updateController(address) / 0x06cb5b66` | `updateController(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND7_PROBES.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md`, `TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md` | **EXACT_1_TO_1** |

### UnderlyingOracle

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `DECIMALS() / 0x2e0f2625` | `DECIMALS()` | CONFIRMED | N/A | N/A | N/A | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `FEED() / 0x0beaf38c` | `FEED()` | CONFIRMED | N/A | N/A | N/A | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `GRACE_PERIOD() / 0xc1a287e2` | `GRACE_PERIOD()` | CONFIRMED | N/A | N/A | N/A | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `SEQUENCER_FEED() / 0xf9405e63` | `SEQUENCER_FEED()` | CONFIRMED | N/A | N/A | N/A | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `STALE_AFTER() / 0x08ccb24f` | `STALE_AFTER()` | CONFIRMED | N/A | N/A | N/A | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `cachePrice() / 0xdb0aa122` | `cachePrice()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `getValidPrice() / 0x27c17194` | `getValidPrice()` | CONFIRMED | N/A | N/A | N/A | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |
| `resetCache() / 0x5b25b33e` | `resetCache()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND18_ORACLE_CACHE.md`, `TARGET_FINAL_COMPATIBILITY_CLOSURE.md` | **EXACT_1_TO_1** |

### USD Vault

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `MINIMUM_LIQUIDITY() / 0xba9a7a56` | `MINIMUM_LIQUIDITY()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `ONE() / 0xc2ee3a08` | `ONE()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `activeRebalanceDelaySec() / 0x134ec9d7` | `activeRebalanceDelaySec()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `allowance(address,address) / 0xdd62ed3e` | `allowance(address,address)` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `approve(address,uint256) / 0x095ea7b3` | `approve(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `balanceOf(address) / 0x70a08231` | `balanceOf(address)` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `burn(uint256) / 0x42966c68` | `burn(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `burnFrom(address,uint256) / 0x79cc6790` | `burnFrom(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `computeMintAmt(uint256,uint256) / 0x33bce7f7` | `computeMintAmt(uint256,uint256)` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `computeRedemptionAmts(uint256) / 0xef98f884` | `computeRedemptionAmts(uint256)` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `decimals() / 0x313ce567` | `decimals()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `deposit(uint256,uint256) / 0xe2bbb158` | `deposit(uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `dexStrategy() / 0x3db7cbb5` | `dexStrategy()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `eqDRRange() / 0xea10f2fb` | `eqDRRange()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `getTVL() / 0x97b3fcaa` | `getTVL()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `init(string,string,address,address,address) / 0x78f3ae74` | `init(string,string,address,address,address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `initDeposit(uint256) / 0x4d8dcc7a` | `initDeposit(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `isAcceptable((address,address,uint256,uint256)) / 0x4ef8e2d2` | `isAcceptable((address,address,uint256,uint256))` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `isSwapper(address) / 0xb64230ba` | `isSwapper(address)` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `keeper() / 0xaced1661` | `keeper()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `maxAcceptableTerms() / 0xf37e531a` | `maxAcceptableTerms()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `maxDeploymentVelocityPerc() / 0x00a72ad7` | `maxDeploymentVelocityPerc()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `maxFlashMintFeePerc() / 0x7f66989b` | `maxFlashMintFeePerc()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `maxFlashRedeemFeePerc() / 0x2704dae5` | `maxFlashRedeemFeePerc()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `maxUnderlyingDeviationPerc() / 0x97833e5f` | `maxUnderlyingDeviationPerc()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `maxUsdDeviationPerc() / 0xa34c0080` | `maxUsdDeviationPerc()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `minOpUsdVal() / 0x9ce558dd` | `minOpUsdVal()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `name() / 0x06fdde03` | `name()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `oracleDeviationPerc() / 0x812d6ad5` | `oracleDeviationPerc()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `pause() / 0x8456cb59` | `pause()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `paused() / 0x5c975abb` | `paused()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `perpController() / 0x5a502764` | `perpController()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `perpSr() / 0x1cbe1565` | `perpSr()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `perpSrBalance() / 0x77b2ad30` | `perpSrBalance()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `rebalance() / 0x7d7c2a1c` | `rebalance()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `rebalanceCapacity() / 0x2e719f5d` | `rebalanceCapacity()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `rebalanceFreqSec() / 0xead5f630` | `rebalanceFreqSec()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `rebalanceOffsetSec() / 0xd3c52fe3` | `rebalanceOffsetSec()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `redeem(uint256) / 0xdb006a75` | `redeem(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `sessionBudgetUsdVal() / 0x54a044e7` | `sessionBudgetUsdVal()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `sessionCapacity() / 0xae476d7b` | `sessionCapacity()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `sessionIsMintingPerp() / 0xdb3f8b98` | `sessionIsMintingPerp()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `sessionOpenedAtSec() / 0xd0cad06b` | `sessionOpenedAtSec()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `swap(address,address,uint256,uint256) / 0xfe029156` | `swap(address,address,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `symbol() / 0x95d89b41` | `symbol()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `targetDR() / 0x97337835` | `targetDR()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `totalSupply() / 0x18160ddd` | `totalSupply()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `transfer(address,uint256) / 0xa9059cbb` | `transfer(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `transferFrom(address,address,uint256) / 0x23b872dd` | `transferFrom(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `underlyingBalance() / 0x59356c5c` | `underlyingBalance()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `underlyingUnitAmt() / 0x084b6512` | `underlyingUnitAmt()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |
| `unpause() / 0x3f4ba83a` | `unpause()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateDexStrategy(address) / 0xe67d01ff` | `updateDexStrategy(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateHealthCheckParams(address,uint64,uint64) / 0x25be85c4` | `updateHealthCheckParams(address,uint64,uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateKeeper(address) / 0x97790217` | `updateKeeper(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateOpLimits(uint128,uint64,uint64) / 0x3e392177` | `updateOpLimits(uint128,uint64,uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateOracleDeviationPerc(int64) / 0x2b7573e5` | `updateOracleDeviationPerc(int64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateSessionParams(uint32,uint32,uint32,uint64) / 0x7cebfa45` | `updateSessionParams(uint32,uint32,uint32,uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `updateSwapper(address,bool) / 0x064da6f5` | `updateSwapper(address,bool)` | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | TARGET_CONFIRMED_LOCAL_DIFFERENT | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **CONFIRMED_DIVERGENCE** |
| `updateTargetDR(uint96,(uint96,uint96)) / 0x45c57816` | `updateTargetDR(uint96,(uint96,uint96))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `upkeep() / 0x2cf4704a` | `upkeep()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `usd() / 0xd63a6ccd` | `usd()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `usdBalance() / 0x048e1399` | `usdBalance()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `usdOracle() / 0xc8a4271f` | `usdOracle()` | CONFIRMED | N/A | N/A | N/A | `USD_VAULT_PHASE1.md`, `USD_VAULT_PHASE2_MINT_DEPOSIT.md`, `USD_VAULT_PHASE3_SESSION_CAPACITY.md` | **EXACT_1_TO_1** |
| `usdUnitAmt() / 0x07e773d7` | `usdUnitAmt()` | CONFIRMED | N/A | N/A | N/A | `TARGET_ADMIN_ABI_CLOSURE.md`, `target-admin-abi-closure.json`, `TargetOwnershipMatrixProbe.t.sol` | **EXACT_1_TO_1** |

### UnderlyingPerpVault (JR/SR shared)

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `MINIMUM_LIQUIDITY() / 0xba9a7a56` | `MINIMUM_LIQUIDITY()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `ONE() / 0xc2ee3a08` | `ONE()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `allowance(address,address) / 0xdd62ed3e` | `allowance(address,address)` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `approve(address,uint256) / 0x095ea7b3` | `approve(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `balanceOf(address) / 0x70a08231` | `balanceOf(address)` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `burn(uint256) / 0x42966c68` | `burn(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `burnFrom(address,uint256) / 0x79cc6790` | `burnFrom(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `computeMintAmt(uint256,uint256) / 0x33bce7f7` | `computeMintAmt(uint256,uint256)` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `computeRebalanceAmount() / 0x409304db` | `computeRebalanceAmount()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `computeRedemptionAmts(uint256) / 0xef98f884` | `computeRedemptionAmts(uint256)` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `decimals() / 0x313ce567` | `decimals()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `deposit(uint256,uint256) / 0xe2bbb158` | `deposit(uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `eqDRRange() / 0xea10f2fb` | `eqDRRange()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `getTVL() / 0x97b3fcaa` | `getTVL()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `init(string,string,address,address,bool,bool) / 0xc3d9e2fd` | `init(string,string,address,address,bool,bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `initDeposit(uint256) / 0x4d8dcc7a` | `initDeposit(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `isPerpSrVault() / 0xad0e88fc` | `isPerpSrVault()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `keeper() / 0xaced1661` | `keeper()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `lastRebalanceTimestampSec() / 0x3f280af8` | `lastRebalanceTimestampSec()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `maxFlashFeePerc() / 0x329a8d84` | `maxFlashFeePerc()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `minRebalanceVal() / 0x2ef6e70e` | `minRebalanceVal()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `mintsAboveTarget() / 0x6a1e8ee1` | `mintsAboveTarget()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `name() / 0x06fdde03` | `name()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `owner() / 0x8da5cb5b` | `owner()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `pause() / 0x8456cb59` | `pause()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `paused() / 0x5c975abb` | `paused()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `perp() / 0xbfa4c00c` | `perp()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `perpBalance() / 0x20991f30` | `perpBalance()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `perpController() / 0x5a502764` | `perpController()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `rebalance() / 0x7d7c2a1c` | `rebalance()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `rebalanceFreqSec() / 0xead5f630` | `rebalanceFreqSec()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `rebalanceOffsetSec() / 0xd3c52fe3` | `rebalanceOffsetSec()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `redeem(uint256) / 0xdb006a75` | `redeem(uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `renounceOwnership() / 0x715018a6` | `renounceOwnership()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `symbol() / 0x95d89b41` | `symbol()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `targetDR() / 0x97337835` | `targetDR()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `totalSupply() / 0x18160ddd` | `totalSupply()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `transfer(address,uint256) / 0xa9059cbb` | `transfer(address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `transferFrom(address,address,uint256) / 0x23b872dd` | `transferFrom(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `transferOwnership(address) / 0xf2fde38b` | `transferOwnership(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `underlyingBalance() / 0x59356c5c` | `underlyingBalance()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `underlyingUnitAmt() / 0x084b6512` | `underlyingUnitAmt()` | CONFIRMED | N/A | N/A | N/A | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `unpause() / 0x3f4ba83a` | `unpause()` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `updateKeeper(address) / 0x97790217` | `updateKeeper(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `updateMaxFlashFeePerc(uint64) / 0xf6de79c6` | `updateMaxFlashFeePerc(uint64)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `updateMinRebalanceAmt(uint128) / 0x6ae695b7` | `updateMinRebalanceAmt(uint128)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `updateRebalanceTimingParams(uint32,uint32) / 0xfe4ddddf` | `updateRebalanceTimingParams(uint32,uint32)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |
| `updateTargetDR(uint96,(uint96,uint96)) / 0x45c57816` | `updateTargetDR(uint96,(uint96,uint96))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_PERP_VAULT_PHASE1.md`, `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md`, `UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md` | **EXACT_1_TO_1** |

### PairRouter

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `UNKNOWN (observed static 16-word deposit layout) / 0x0176cb45` | `PairRouter fallback -> _targetDeposit(TargetDepositParams)` | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | `PAIR_ROUTER_PHASE1.md`, `PAIR_ROUTER_DEPOSIT_COMPATIBILITY_CLOSURE.md`, `PAIR_ROUTER_PHASE3_PARTIAL_FILL_UPKEEP.md` | **UNKNOWN** |
| `UNKNOWN (observed static 15-word redeem layout) / 0xb2a72016` | `PairRouter fallback -> redeem(RedeemParams)` | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | UNKNOWN_OR_PARTIAL | `PAIR_ROUTER_PHASE1.md`, `PAIR_ROUTER_PHASE2_REDEEM.md`, `PAIR_ROUTER_PHASE3_PARTIAL_FILL_UPKEEP.md` | **UNKNOWN** |

### Core Router

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `flashMint2(address,uint256,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256))) / 0xd8d5146d` | `flashMint2(address,uint256,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_CORE_ROUTER_COMPATIBILITY.md`, `target-core-router-compatibility.json`, `CoreRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |
| `flashRedeem2(address,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256))) / 0x63f2cfa0` | `flashRedeem2(address,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_CORE_ROUTER_COMPATIBILITY.md`, `target-core-router-compatibility.json`, `CoreRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |
| `mint2(address,(address,uint256),(address,uint256),uint256,uint256,((uint256,uint256),(uint256,uint256))) / 0x11ec5b3d` | `mint2(address,(address,uint256),(address,uint256),uint256,uint256,((uint256,uint256),(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_CORE_ROUTER_COMPATIBILITY.md`, `target-core-router-compatibility.json`, `CoreRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |
| `redeem2(address,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256))) / 0x29311f51` | `redeem2(address,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_CORE_ROUTER_COMPATIBILITY.md`, `target-core-router-compatibility.json`, `CoreRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |
| `redeem3(address,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256))) / 0x04ee8fce` | `redeem3(address,uint256,uint256,uint256,((uint256,uint256),(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_CORE_ROUTER_COMPATIBILITY.md`, `target-core-router-compatibility.json`, `CoreRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |
| `trancheAndMint(address,uint256,uint256,uint256,bool,bool,bool,((uint256,uint256),(uint256,uint256))) / 0xfa31b684` | `trancheAndMint(address,uint256,uint256,uint256,bool,bool,bool,((uint256,uint256),(uint256,uint256)))` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_CORE_ROUTER_COMPATIBILITY.md`, `target-core-router-compatibility.json`, `CoreRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |

### Perp/USD Swap Router

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `swapPerpToUsd(address,address,address,address,address,uint256,uint256,bool,bool) / 0x27544a94` | `swapPerpToUsd(address,address,address,address,address,uint256,uint256,bool,bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_PERP_USD_SWAP_ROUTER_COMPATIBILITY.md`, `target-perp-usd-swap-router-compatibility.json`, `PerpUsdSwapRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |
| `swapUsdToPerp(address,address,address,address,address,uint256,uint256,bool,bool) / 0xfb2f117f` | `swapUsdToPerp(address,address,address,address,address,uint256,uint256,bool,bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `TARGET_PERP_USD_SWAP_ROUTER_COMPATIBILITY.md`, `target-perp-usd-swap-router-compatibility.json`, `PerpUsdSwapRouterTargetProbe.t.sol` | **EXACT_1_TO_1** |

### USD SingleAssetRouter

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `depositUsd(address,address,uint256,uint256,uint256,bool) / 0xce999bb0` | `depositUsd(address,address,uint256,uint256,uint256,bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUTER_DEX_PHASE1.md`, `SINGLE_ASSET_ROUTER_SWAP_UNAVAILABLE_CLOSURE.md`, `single-asset-router-swap-unavailable-closure.json` | **EXACT_1_TO_1** |
| `redeemUsd(address,address,uint256,uint256,bool,bool) / 0xbc944eae` | `redeemUsd(address,address,uint256,uint256,bool,bool)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUTER_DEX_PHASE1.md`, `TARGET_REAL_HOLDER_EXIT_REPLAY.md`, `SINGLE_ASSET_ROUTER_SWAP_UNAVAILABLE_CLOSURE.md` | **EXACT_1_TO_1** |

### Underlying SingleAssetRouter

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `depositUnderlying(address,uint256,uint256,uint256) / 0x13297e55` | `depositUnderlying(address,uint256,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_SINGLE_ASSET_ROUTER_PHASE1.md`, `UNDERLYING_SINGLE_ASSET_ROUTER_PHASE2.md` | **EXACT_1_TO_1** |
| `redeemUnderlying(address,uint256,uint256) / 0x62c73c62` | `redeemUnderlying(address,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `UNDERLYING_SINGLE_ASSET_ROUTER_PHASE1.md`, `UNDERLYING_SINGLE_ASSET_ROUTER_PHASE2.md` | **EXACT_1_TO_1** |

### UniswapV3DexStrategy

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `isHealthy() / 0xe4020804` | `isHealthy()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `maxFillable(address,address,uint256,uint256) / 0xf5381e90` | `maxFillable(address,address,uint256,uint256)` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `minLiquidity() / 0x252cf2d2` | `minLiquidity()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `pool() / 0x16f0115b` | `pool()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `poolFee() / 0x089fe6aa` | `poolFee()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `quote(address,address,uint256) / 0xb6466384` | `quote(address,address,uint256)` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `referencePrice(address,address) / 0xe64b5b05` | `referencePrice(address,address)` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `trade(address,address,uint256) / 0x5253baae` | `trade(address,address,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `underlyingIsToken0() / 0xb88d903c` | `underlyingIsToken0()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `underlyingUnit() / 0x53ceb01c` | `underlyingUnit()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `uniswapV3SwapCallback(int256,int256,bytes) / 0xfa461e33` | `uniswapV3SwapCallback(int256,int256,bytes)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `usd() / 0xd63a6ccd` | `usd()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |
| `usdUnit() / 0xc3f01a19` | `usdUnit()` | CONFIRMED | N/A | N/A | N/A | `ROUTER_DEX_PHASE1.md`, `ROUTER_DEX_PHASE2.md`, `DEX_STRATEGY_P0_CLOSURE.md` | **EXACT_1_TO_1** |

### Inventory

| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `SALT_UNDERLYING_IN() / 0x8dc57804` | `SALT_UNDERLYING_IN()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `SALT_USD_IN() / 0x1d0d495a` | `SALT_USD_IN()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `VALID_TO_BUFFER_SEC() / 0x6ddc382b` | `VALID_TO_BUFFER_SEC()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `composableCow() / 0x93504c52` | `composableCow()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `cowRelayer() / 0x8faeeee0` | `cowRelayer()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `cowRouter() / 0x302a83c6` | `cowRouter()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `flashLoanAndCallBack(address,address,uint256,bytes) / 0x5678d216` | `flashLoanAndCallBack(address,address,uint256,bytes)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `INVENTORY_NESTED_LOAN_CLOSURE.md` | **EXACT_1_TO_1** |
| `getTradeableOrder(address,address,bytes32,bytes,bytes) / 0xb8296fc4` | `getTradeableOrder(address,address,bytes32,bytes,bytes)` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `hooksTrampoline() / 0x81e6d3ce` | `hooksTrampoline()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `isValidSignature(bytes32,bytes) / 0x1626ba7e` | `isValidSignature(bytes32,bytes)` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `lender() / 0xbcead63e` | `lender()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `onMorphoFlashLoan(uint256,bytes) / 0x31f57072` | `onMorphoFlashLoan(uint256,bytes)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `provideInventory(address,address,uint256,uint256) / 0x59fba55b` | `provideInventory(address,address,uint256,uint256)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `settleToVault(address) / 0xee31abc1` | `settleToVault(address)` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `settlement() / 0x51160630` | `settlement()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `underlying() / 0x6f307dc3` | `underlying()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `usd() / 0xd63a6ccd` | `usd()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `vault() / 0xfbfa77cf` | `vault()` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |
| `verify(address,address,bytes32,bytes32,bytes32,bytes,bytes,(address,address,address,uint256,uint256,uint32,bytes32,uint256,bytes32,bool,bytes32,bytes32)) / 0x14a2a784` | `verify(address,address,bytes32,bytes32,bytes32,bytes,bytes,(address,address,address,uint256,uint256,uint32,bytes32,uint256,bytes32,bool,bytes32,bytes32))` | CONFIRMED | N/A | N/A | N/A | `ROUND19_INVENTORY.md`, `ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`, `CORE_COMPATIBILITY_CLOSURE_20261126.md` | **EXACT_1_TO_1** |

## Local-only public extensions

These functions are not target-compatibility claims.

| Local contract | Function | Related target types |
|---|---|---|
| `PerpToken` | `bondDepositsForRollover(address,(bytes32,uint256)[])` | perp_sr |
| `PerpToken` | `bondsManager()` | perp_sr |
| `PerpJuniorToken` | `bondsManager()` | perp_jr |
| `PerpToken` | `handleMint2TrancheIn(address)` | perp_sr |
| `PerpJuniorToken` | `handleMint2TrancheIn(address)` | perp_jr |
| `UsdVault` | `initExecution(string,string,address,address,address,address,address,address,address)` | usd_vault |
| `UsdVault` | `initLocal(string,string,address,address,address,address)` | usd_vault |
| `PerpToken` | `isJunior()` | perp_sr |
| `PerpJuniorToken` | `isJunior()` | perp_jr |
| `PerpToken` | `trancheTokens()` | perp_sr |
| `PerpJuniorToken` | `trancheTokens()` | perp_jr |

## Interpretation

- `EXACT_1_TO_1`: signature plus relevant runtime outputs/errors/events/order are closed by cited evidence.
- `UNKNOWN`: the ABI may match and some branches may be proven, but a material branch or natural-history requirement remains open.
- `UNIMPLEMENTED`: the target public signature is absent from the local ABI.
- `LOCAL_ONLY`: the local public function is an explicit extension, not a target behavior claim.

The machine-readable JSON contains every target event and error selector, full ABI signature diffs, all evidence paths, and per-function coverage dimensions.
