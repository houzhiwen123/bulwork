# Base 双金库独立本地验证版

2026-12-18 更新包含退出分库预览、双向做市断线恢复和按最终报价设置最低到账。详见交付包的 checks-p0 目录。早期验收表保留作历史对比。

本版包含 [双向自动做市的使用说明](keeper/README.md)。仅用于独立的本地测试。双库处理和风险以 [两库 126 项核对说明](docs/BASE_126_ZH.md) 为准。下面的 19 项记录和早期覆盖表用于追溯历史。

本包的 Base 默认入口为 `script/DeployBaseLocal.s.sol:DeployBaseLocal`。仅用于本地测试链 31337。两种 Base 启动名称均使用相同实现。详见 [Base 默认入口核对记录](docs/BASE_19_ZH.md) 和压缩包根目录的验收表。以下内容保留原仓的历史记录。对照用例参考了公开验证的合约行为。

# 2Factor Phase 1a clean-room implementation

This repository is a behavioral reimplementation of the 2Factor protocol's Phase 1a components
(Bond layer, Oracle, FeePolicy, and Balancer) based on public ABIs, on-chain observations, and
black-box test vectors. No target source was used. The work is research/experimental, unaudited, and
not for mainnet use.

> **Current classification:** [`docs/TARGET_VS_LOCAL_CLASSIFICATION_ZH.md`](docs/TARGET_VS_LOCAL_CLASSIFICATION_ZH.md)
> separates target-confirmed 1:1 behavior, remaining target unknowns, deliberate local safety
> divergences and local-only product code. The exhaustive machine-readable function ledger is
> [`evidence/target-final-function-coverage.json`](evidence/target-final-function-coverage.json).
> Older Phase/Round sections below are historical checkpoints and do not override the current ledger.

[Base 存取兼容、退款保护与复查步骤（2026-12-17）](docs/BASE_ALIGNMENT_20261217_ZH.md)

## Modules

- `src/oracle/CachedOracle.sol`: Chainlink answer validation, optional sequencer checks, exact
  18-decimal scaling, and an EIP-1153 per-transaction price cache.
- `src/bond/Tranche.sol`: manager-controlled ERC-20 tranche implementation intended for EIP-1167
  clones.
- `src/bond/BondsManager.sol`: oracle registry, issuer allow-list, bond creation and deposits,
  fractional immature redemptions, two-ceiling maturity settlement, and side-specific mature claims.
- `src/bond/BondIssuer.sol`: weekly issue-window scheduling and mature-bond cleanup.
- `src/policy/FeePolicy.sol`: piecewise-linear fees and bounded reserve-rebalance values.
- `src/policy/PerpBalancer.sol`: underlying-first rebalance plan, then tranche withdrawals ordered
  by time to maturity.
- `src/vault/UsdVault.sol`: clean-room USD Senior Vault core with exact paired mint quotes,
  USDC/Perp SR deposits, pro-rata exits, target-observed session capacity, authorized inventory
  swaps and a permissionless delayed direct-rebalance fallback. Target-unconfirmed external
  settlement remains outside the Vault.
- `test/ref/`: independent integer settlement and rebalance models.
- `test/mocks/`: 8-decimal ERC-20, mutable Chainlink/sequencer feeds, and a settable price oracle.

Upgradeable contracts use OpenZeppelin v5.4.0 and are exercised behind
`TransparentUpgradeableProxy` instances. The tranche initializer follows the target public ABI
(`init(manager, bondID, underlying, maturityDate, isSenior)`), resolving a difference from the
prose signature in the Phase 1a description.

## Run

```sh
forge build src script --no-dynamic-test-linking --sizes
python3 script/run_foundry_suites.py
```

CI pins Foundry v1.10.1 and Solidity 0.8.24. It builds the deployable sources and scripts, then runs each test file with its own compiler input. The runner discovers every `test/**/*.t.sol` and fails if any selected file has no runnable suite. The source grouping keeps peak compiler memory bounded and identifies the failing file directly.

The dependency-free off-chain Keeper is documented in [`keeper/README.md`](keeper/README.md). It
simulates all public maintenance tasks at one fixed block, supports read-RPC failover, submits at
most one task, and reconciles its receipt before rescanning. It is dry-run by default and never
handles private keys.

The complete clean-room stack can be deployed to an ephemeral loopback Anvil with one command. The
command emits a machine-readable manifest for all 24 components and runs the local Keeper lifecycle;
the matching Foundry drill covers PairRouter deposit, three price-varied Bond epochs, rollover,
redemption and exact asset accounting. See
[`docs/LOCAL_FULL_PROTOCOL_DEPLOYMENT.md`](docs/LOCAL_FULL_PROTOCOL_DEPLOYMENT.md).

The test suite includes the supplied settlement, tranche value-ratio/VM, two-ceiling, FeePolicy
(`computeOpFees` and rebalance), and Balancer plan vectors, plus fuzz properties and independent
reference-model comparisons. Foundry's default fuzz run count is used.

## Unverified behaviors and implementation choices

- Fee curves are extended linearly beyond their first/last x coordinates. The VM `1.0 → 0.8`
  disabled-operation vector returns 100% only under this extrapolation behavior.
- For equal pre/post deviation, the selected direction is the Up curve and its point value is used.
  This agrees with the zero-at-target observations; non-target equal-point fees have no golden vector.
- `flashBasePerc` replaces `basePerc` for flash operations rather than adding to it; the supplied
  vectors all use zero base fees and are not discriminating.
- `TrancheData` edge handling is not observed: a capped Senior claim uses a WAD Senior multiplier and
  zero Junior multiplier; when total claim is zero, value ratios fall back to the configured
  tranche ratio and Senior volatility is zero. A zero Junior fallback ratio yields multiplier zero.
- The `redeem` convenience entry point (maturely redeeming both sides) and exact token metadata
  naming for arbitrary underlying assets lack dedicated target vectors. A mature claim with zero
  tranche supply remains unallocated and cannot be redeemed; this edge is also unobserved.
- `BondIssuer.updateIssuanceTimingConfig` rejects a zero interval and offsets greater than or equal
  to the interval; those invalid-configuration edges were not observed.
- The behavior notes describe 19 `computeRebalanceVal` vectors, but the authoritative
  `RECON_FINDINGS.md` contains 14 explicit numeric inputs. Tests also cover five fixed checks from
  the provided CoreInvariants test inputs; the CoreInvariants values overlap some of those 14.

These notes are behavioral boundaries, not security claims.

## Phase 1b scope

The pre-split 84/84 verification point, dependency revisions, runtime sizes and proxy storage
layout are frozen in [`docs/BASELINE_84.md`](docs/BASELINE_84.md). CI enforces formatting, the
24,000-byte general runtime ceiling, the 22,500-byte Controller ceiling and the frozen Controller
storage layout. The current stateless-math extraction and size verification are recorded in
[`docs/CONTROLLER_SIZE_REFACTOR.md`](docs/CONTROLLER_SIZE_REFACTOR.md).

`src/perp/PerpToken.sol` and `src/controller/PerpController.sol` implement the evidenced core
operations. The status matrix and explicit pending-evidence boundaries are in
[`docs/PHASE1B_STATUS.md`](docs/PHASE1B_STATUS.md). The public standard-rollover branch is now
implemented with the Round 9 call order and vectors. Rounds 13–14 close and implement backup
selection/execution, upkeep, the oracle configuration entries, and SR lazy rollover. Rounds 15–17
close `mint2`'s zero-input-side fee guard, observable `updateIssuer` approval rotation, exact
post-operation value-cap equality, extreme VM behavior, and a non-0.5 backup rollover executed
through the target Controller. The target's deployment-time genesis mechanism remains outside the
compatibility evidence. This repository now has a separate defensive local Genesis design with a
paused Controller, balanced tranche bootstrap, a bounded JR idle-underlying top-up to reach target
VM, locked minimum shares and a secret-free simulation;
see [`docs/GENESIS_INITIALIZATION.md`](docs/GENESIS_INITIALIZATION.md). It is a clean-room safety
design, not a claim about third-party deployment behavior. Round 12 closed the previously open Perp
recovery and reserve-array removal/order rules for the captured paths.

Round 6 fork probes confirmed permissionless rebalance calls, an inclusive-start/exclusive-end
rebalance window, input-side-only `OpDisabled` checks for `flashMint2`, `flashRedeem2`, and `redeem2`,
and zero-amount AUM fee events when the configured rate is positive. See
[`evidence/ROUND6_PROBES.md`](evidence/ROUND6_PROBES.md) for raw values and logs.

The first USD Vault implementation phase is recorded in
[`evidence/USD_VAULT_PHASE1.md`](evidence/USD_VAULT_PHASE1.md). It matches the version-locked
historical redemption vector, event order, floor rounding and insufficient-balance boundary. Its
proxy initializer and defensive guards are identified separately as local clean-room choices; the
unobserved operating state machines are not implemented. Phase 2 is recorded in
[`evidence/USD_VAULT_PHASE2_MINT_DEPOSIT.md`](evidence/USD_VAULT_PHASE2_MINT_DEPOSIT.md); it adds
five exact historical mint vectors, the target's two-stage Perp valuation rounding, paired asset
movement and deposit event order. At that checkpoint, session/capacity and full target deposit
preflight remained deferred. Phase 3 is recorded in
[`evidence/USD_VAULT_PHASE3_SESSION_CAPACITY.md`](evidence/USD_VAULT_PHASE3_SESSION_CAPACITY.md); it
adds the active/inactive session state machine, exact expiry and DR-equality boundaries, and target
evidence that deposits neither enforce nor consume the rebalance session minimum/direction/budget.
At that checkpoint, rebalance execution, DEX/oracle health checks and keeper/admin/pause behavior
were still deferred.

Phase 4 freezes the target capacity formulas, inclusive DR deadband, minimum-size guards, budget
clipping and post-success session commit in
[`evidence/USD_VAULT_PHASE4_REBALANCE_CAPACITY.md`](evidence/USD_VAULT_PHASE4_REBALANCE_CAPACITY.md).
Phase 5A records two natural inventory transactions, exact transfer/event order, the direct-delay
boundary and dependency-failure rollback in
[`evidence/USD_VAULT_PHASE5A_REAL_REBALANCE.md`](evidence/USD_VAULT_PHASE5A_REAL_REBALANCE.md).
Phase 5B implements those execution seams and is verified in
[`evidence/USD_VAULT_PHASE5B_REBALANCE_EXECUTION.md`](evidence/USD_VAULT_PHASE5B_REBALANCE_EXECUTION.md).
It also locks the target's inclusive USD-peg, Oracle/DEX-deviation and mint/redeem flash-fee
boundaries with synthetic target-fork probes and matching local atomic-rollback regressions.
The target-unconfirmed state-changing `upkeep` branch, target initializer/admin/pause controls and
the external inventory/DEX settlement component remain deferred rather than inferred.
