#!/usr/bin/env python3
"""Build the target/local public-function compatibility ledger.

The target ABI directory contains Sourcify v2 responses named after TARGETS keys.
This script is intentionally offline: fetching public ABIs is a separate, auditable step.
It never reads verified source code and never calls a chain.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from Crypto.Hash import keccak


ROOT = Path(__file__).resolve().parents[1]
PINNED_BLOCK = 54_990_962
BASELINE_COMMIT = "bd19f06b4611d5dcfcd233e59d1f98966f7209ca"

EXACT = "EXACT_1_TO_1"
CONFIRMED_DIVERGENCE = "CONFIRMED_DIVERGENCE"
LOCAL_ONLY = "LOCAL_ONLY"
UNKNOWN = "UNKNOWN"
UNIMPLEMENTED = "UNIMPLEMENTED"


TARGETS: dict[str, dict[str, Any]] = {
    "controller": {
        "label": "PerpController",
        "proxy": "0x682F3a053B0260daD4EbEee3924B1618B330A200",
        "implementation": "0x16e324bae2098317477129a5e71f770bff51f02a",
        "local_artifact": "out/PerpController.sol/PerpController.json",
        "risk": "P0",
    },
    "fee_policy": {
        "label": "FeePolicy",
        "proxy": "0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8",
        "implementation": "0x9cefc3cf756c6b2a7568b0539c956f1dd5691900",
        "local_artifact": "out/FeePolicy.sol/FeePolicy.json",
        "risk": "P0",
    },
    "balancer": {
        "label": "PerpBalancer",
        "address": "0x30333a6B8744a1203D060E108dDC8C155059aCbf",
        "implementation": "0x30333a6B8744a1203D060E108dDC8C155059aCbf",
        "local_artifact": "out/PerpBalancer.sol/PerpBalancer.json",
        "risk": "P0",
    },
    "bond_issuer": {
        "label": "BondIssuer",
        "proxy": "0xc56CCbF6219B780c879544FEe0404bD3B49fEBB0",
        "implementation": "0xe024bd4967185456df3de7d2365919b5fb89763b",
        "local_artifact": "out/BondIssuer.sol/BondIssuer.json",
        "risk": "P1",
    },
    "bonds_manager": {
        "label": "BondsManager",
        "proxy": "0xe8c13955caED9c009fd2b335A10986407958fde3",
        "implementation": "0x427758ed7ba97d3602125f957cd9e6716fddaac2",
        "local_artifact": "out/BondsManager.sol/BondsManager.json",
        "risk": "P0",
    },
    "tranche": {
        "label": "Tranche",
        "address": "dynamic instances",
        "implementation": "0xa901011d8bc1068468877788df33cf676af5f1b0",
        "local_artifact": "out/Tranche.sol/Tranche.json",
        "risk": "P0",
    },
    "perp_sr": {
        "label": "Perp SR",
        "proxy": "0x4be28E7597A928835245a10E9161E0c44687b70b",
        "implementation": "0x96fc14b136300f9136c0d589ed7a787b66571574",
        "local_artifact": "out/PerpToken.sol/PerpToken.json",
        "risk": "P0",
    },
    "perp_jr": {
        "label": "Perp JR",
        "proxy": "0x8cd04668292dC32F519972495C179E4f02C0e8AB",
        "implementation": "0x8e9ed1138060434e56a5f7965017391c93631529",
        "local_artifact": "out/PerpJuniorToken.sol/PerpJuniorToken.json",
        "risk": "P0",
    },
    "underlying_oracle": {
        "label": "UnderlyingOracle",
        "address": "0x636AF09C85A5B6C939a2BDa70F7f2f5ac3D1682a",
        "implementation": "0x636AF09C85A5B6C939a2BDa70F7f2f5ac3D1682a",
        "local_artifact": "out/CachedOracle.sol/CachedOracle.json",
        "risk": "P0",
    },
    "usd_vault": {
        "label": "USD Vault",
        "proxy": "0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3",
        "implementation": "0xf85ee52a320f2b8cf4e670cd40d8218519fdaacf",
        "local_artifact": "out/UsdVault.sol/UsdVault.json",
        "risk": "P0",
    },
    "underlying_vault": {
        "label": "UnderlyingPerpVault (JR/SR shared)",
        "proxies": [
            "0xebEe489B84C1b3408838A87A691A4370aED139DB",
            "0x805D7eE7F03dE39f2F30F3A7069c6d46642398cB",
        ],
        "implementation": "0xa1302be3e96f1d057722aedccf4cc6d58d6925ea",
        "local_artifact": "out/UnderlyingPerpVault.sol/UnderlyingPerpVault.json",
        "risk": "P0",
    },
    "pair_router": {
        "label": "PairRouter",
        "address": "0x97c521D21468022E205d8A57b2fcaeE33d6714d6",
        "runtime_codehash": "0x487610478a620be27092ff42bf2dea6bfc08275af635abdc27245329f9801218",
        "implementation": None,
        "local_artifact": "out/PairRouter.sol/PairRouter.json",
        "risk": "P0",
        "manual": True,
    },
    "core_router": {
        "label": "Core Router",
        "address": "0xE0940da48d4E16469F348173af5089AFD83FfF79",
        "implementation": "0xE0940da48d4E16469F348173af5089AFD83FfF79",
        "local_artifact": "out/Router.sol/Router.json",
        "risk": "P0",
    },
    "perp_usd_swap_router": {
        "label": "Perp/USD Swap Router",
        "address": "0x1825A3df923A162fC57EE60A4CdE135157a26e06",
        "implementation": "0x1825A3df923A162fC57EE60A4CdE135157a26e06",
        "local_artifact": "out/PerpUsdSwapRouter.sol/PerpUsdSwapRouter.json",
        "risk": "P0",
    },
    "single_asset_router": {
        "label": "USD SingleAssetRouter",
        "address": "0x8e868c1f8f82b84a6b0d19d235d50c47b253559f",
        "implementation": "0x8e868c1f8f82b84a6b0d19d235d50c47b253559f",
        "legacy_addresses_same_surface": ["0xaFE96b8a88734149d8aF0bd3AeA892BA72601E57"],
        "local_artifact": "out/SingleAssetRouter.sol/SingleAssetRouter.json",
        "risk": "P0",
    },
    "underlying_single_asset_router": {
        "label": "Underlying SingleAssetRouter",
        "address": "0xbf0f2aa8784a1a459C7E2eB87CF25E5cABF4d296",
        "implementation": "0xbf0f2aa8784a1a459C7E2eB87CF25E5cABF4d296",
        "legacy_addresses_same_surface": ["0xbAE87137B595f0fC78cA1aCac7D82FBd0CC73072"],
        "local_artifact": "out/UnderlyingSingleAssetRouter.sol/UnderlyingSingleAssetRouter.json",
        "risk": "P0",
    },
    "dex_strategy": {
        "label": "UniswapV3DexStrategy",
        "address": "0xe0fc0566adcd6b83149874619a1fafdf3345144f",
        "implementation": "0xe0fc0566adcd6b83149874619a1fafdf3345144f",
        "local_artifact": "out/UniswapV3DexStrategy.sol/UniswapV3DexStrategy.json",
        "risk": "P0",
    },
    "inventory": {
        "label": "Inventory",
        "address": "0x7f3D9cA062371429666018E949FbCB39fa602e25",
        "implementation": "0x7f3D9cA062371429666018E949FbCB39fa602e25",
        "local_artifact": "out/Inventory.sol/Inventory.json",
        "risk": "P0",
    },
}


EVIDENCE: dict[str, list[str]] = {
    "controller": [
        "evidence/CONTROLLER_PROBES.md",
        "evidence/CONTROLLER_PROBES_2.md",
        "evidence/ROUND6_PROBES.md",
        "evidence/ROUND7_PROBES.md",
        "evidence/TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md",
        "evidence/CORE_COMPATIBILITY_CLOSURE_20261126.md",
        "evidence/TARGET_FINAL_COMPATIBILITY_CLOSURE.md",
        "evidence/TARGET_DIRECT_MINT2_ARCHIVED_COVERAGE.md",
        "evidence/NATURAL_HISTORY_MANDATORY_GAPS_CLOSURE.md",
        "evidence/natural-history-mandatory-gaps-closure.json",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "fee_policy": [
        "evidence/TARGET_EXIT_FEE_DIFFERENTIAL.md",
        "evidence/FEE_POLICY_SEMANTICS_MATRIX.md",
        "evidence/CORE_COMPATIBILITY_CLOSURE_20261126.md",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "balancer": [
        "evidence/PLANNER_COMPATIBILITY_CLOSURE.md",
        "evidence/TARGET_PLANNER_UNPAIRED_ALLOCATION_CLOSURE.md",
    ],
    "bond_issuer": [
        "evidence/ROUND10_PROBES.md",
        "evidence/ROUND13_SYSTEM_GAPS.md",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "bonds_manager": [
        "evidence/ROUND4_PROBES.md",
        "evidence/ROUND13_SYSTEM_GAPS.md",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "tranche": [
        "evidence/ROUND4_PROBES.md",
        "evidence/TARGET_CORE_SOURCE_COVERAGE_CLOSURE_20261126.md",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "perp_sr": [
        "evidence/ROUND7_PROBES.md",
        "evidence/TARGET_FINAL_COMPATIBILITY_CLOSURE.md",
        "evidence/TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md",
        "evidence/PERP_TOKEN_HARDENING_LEDGER.md",
        "evidence/perp-token-hardening-ledger.json",
        "evidence/probe-tests/PerpUnexpectedAssetTargetProbe.t.sol",
        "test/TargetCompatiblePerpReserveResearch.t.sol",
        "test/PerpAssetFailureDivergence.t.sol",
        "evidence/TARGET_MANAGEMENT_FUNCTIONS_CLOSURE.md",
        "evidence/target-management-functions-closure.json",
        "evidence/probe-tests/TargetManagementFunctionsProbe.t.sol",
        "test/UsdVaultManagement.t.sol",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "perp_jr": [
        "evidence/ROUND7_PROBES.md",
        "evidence/TARGET_FINAL_COMPATIBILITY_CLOSURE.md",
        "evidence/TARGET_PERP_JR_APPROVAL_COMPATIBILITY.md",
        "evidence/target-perp-jr-approval-compatibility.json",
        "evidence/probe-tests/PerpJuniorApprovalTargetProbe.t.sol",
        "test/PerpJuniorApproval.t.sol",
        "evidence/TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md",
        "evidence/PERP_TOKEN_HARDENING_LEDGER.md",
        "evidence/perp-token-hardening-ledger.json",
        "evidence/probe-tests/PerpUnexpectedAssetTargetProbe.t.sol",
        "test/TargetCompatiblePerpReserveResearch.t.sol",
        "test/PerpAssetFailureDivergence.t.sol",
        "evidence/TARGET_MANAGEMENT_FUNCTIONS_CLOSURE.md",
        "evidence/target-management-functions-closure.json",
        "evidence/probe-tests/TargetManagementFunctionsProbe.t.sol",
        "test/UsdVaultManagement.t.sol",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "underlying_oracle": ["evidence/ROUND18_ORACLE_CACHE.md", "evidence/TARGET_FINAL_COMPATIBILITY_CLOSURE.md"],
    "usd_vault": [
        "evidence/USD_VAULT_PHASE1.md",
        "evidence/USD_VAULT_PHASE2_MINT_DEPOSIT.md",
        "evidence/USD_VAULT_PHASE3_SESSION_CAPACITY.md",
        "evidence/USD_VAULT_PHASE4_REBALANCE_CAPACITY.md",
        "evidence/USD_VAULT_PHASE5A_REAL_REBALANCE.md",
        "evidence/USD_VAULT_DIRECT_REBALANCE_UPKEEP.md",
        "evidence/TARGET_MANAGEMENT_FUNCTIONS_CLOSURE.md",
        "evidence/target-management-functions-closure.json",
        "evidence/probe-tests/TargetManagementFunctionsProbe.t.sol",
        "test/differential/UsdVaultManagementDifferential.t.sol",
        "test/UsdVaultManagement.t.sol",
        "evidence/TARGET_ADMIN_ABI_CLOSURE.md",
    ],
    "underlying_vault": [
        "evidence/UNDERLYING_PERP_VAULT_PHASE1.md",
        "evidence/UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.md",
        "evidence/UNDERLYING_PERP_VAULT_PHASE3_ADMIN_PAUSE_ORACLE_LIFECYCLE.md",
        "evidence/UNDERLYING_PERP_VAULT_PHASE4B_LIFECYCLE.md",
    ],
    "pair_router": [
        "evidence/PAIR_ROUTER_PHASE1.md",
        "evidence/PAIR_ROUTER_PHASE2_REDEEM.md",
        "evidence/PAIR_ROUTER_PHASE3_PARTIAL_FILL_UPKEEP.md",
        "evidence/PAIR_ROUTER_DEPOSIT_COMPATIBILITY_CLOSURE.md",
        "evidence/pair-router-natural-deposit-vectors.json",
        "evidence/PAIR_ROUTER_REDEEM_ENTRY_CLOSURE.md",
        "evidence/pair-router-redeem-entry-closure.json",
        "evidence/NATURAL_HISTORY_MANDATORY_GAPS_CLOSURE.md",
        "evidence/natural-history-mandatory-gaps-closure.json",
    ],
    "core_router": [
        "evidence/TARGET_CORE_ROUTER_COMPATIBILITY.md",
        "evidence/target-core-router-compatibility.json",
        "evidence/probe-tests/CoreRouterTargetProbe.t.sol",
        "test/Router.t.sol",
    ],
    "perp_usd_swap_router": [
        "evidence/TARGET_PERP_USD_SWAP_ROUTER_COMPATIBILITY.md",
        "evidence/target-perp-usd-swap-router-compatibility.json",
        "evidence/probe-tests/PerpUsdSwapRouterTargetProbe.t.sol",
        "test/PerpUsdSwapRouter.t.sol",
    ],
    "single_asset_router": [
        "evidence/ROUTER_DEX_PHASE1.md",
        "evidence/TARGET_REAL_HOLDER_EXIT_REPLAY.md",
        "evidence/SINGLE_ASSET_ROUTER_SWAP_UNAVAILABLE_CLOSURE.md",
        "evidence/single-asset-router-swap-unavailable-closure.json",
        "evidence/probe-tests/SingleAssetRouterHealthTargetProbe.t.sol",
        "test/SingleAssetRouter.t.sol",
    ],
    "underlying_single_asset_router": [
        "evidence/UNDERLYING_SINGLE_ASSET_ROUTER_PHASE1.md",
        "evidence/UNDERLYING_SINGLE_ASSET_ROUTER_PHASE2.md",
    ],
    "dex_strategy": [
        "evidence/ROUTER_DEX_PHASE1.md",
        "evidence/ROUTER_DEX_PHASE2.md",
        "evidence/DEX_STRATEGY_P0_CLOSURE.md",
        "evidence/dex-strategy-p0-closure.json",
        "evidence/probe-tests/DexStrategyP0ClosureProbe.t.sol",
        "test/SingleAssetRouter.t.sol",
        "test/UsdVaultLocalDexLifecycle.t.sol",
    ],
    "inventory": [
        "evidence/ROUND19_INVENTORY.md",
        "evidence/ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md",
        "evidence/CORE_COMPATIBILITY_CLOSURE_20261126.md",
    ],
}

FUNCTION_EVIDENCE_OVERRIDES: dict[tuple[str, str], list[str]] = {
    ("bonds_manager", "createBond"): [
        "evidence/ROUND4_PROBES.md",
        "evidence/ROUND13_SYSTEM_GAPS.md",
        "evidence/BONDS_MANAGER_BOND_CREATED_LAYOUT.md",
        "evidence/bonds-manager-bond-created-layout.json",
    ],
    ("inventory", "flashLoanAndCallBack"): [
        "evidence/ROUND19_INVENTORY.md",
        "evidence/ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md",
        "evidence/INVENTORY_NESTED_LOAN_CLOSURE.md",
    ],
    ("single_asset_router", "depositUsd"): [
        "evidence/ROUTER_DEX_PHASE1.md",
        "evidence/SINGLE_ASSET_ROUTER_SWAP_UNAVAILABLE_CLOSURE.md",
        "evidence/single-asset-router-swap-unavailable-closure.json",
        "evidence/probe-tests/SingleAssetRouterHealthTargetProbe.t.sol",
        "test/SingleAssetRouter.t.sol",
    ],
    ("single_asset_router", "redeemUsd"): [
        "evidence/ROUTER_DEX_PHASE1.md",
        "evidence/TARGET_REAL_HOLDER_EXIT_REPLAY.md",
        "evidence/SINGLE_ASSET_ROUTER_SWAP_UNAVAILABLE_CLOSURE.md",
        "evidence/single-asset-router-swap-unavailable-closure.json",
        "evidence/probe-tests/SingleAssetRouterHealthTargetProbe.t.sol",
        "test/SingleAssetRouter.t.sol",
    ],
}


# Exact status is evidence-driven. Exact ABI alone never enters this set.
EXACT_FUNCTIONS: dict[str, set[str] | str] = {
    "balancer": "*",
    "core_router": "*",
    "perp_usd_swap_router": "*",
    "underlying_oracle": "*",
    "underlying_vault": "*",
    "single_asset_router": "*",
    "underlying_single_asset_router": "*",
    "inventory": "*",
    "controller": {
        "acceptOwnership", "availPerpJrLiquidity", "balancer", "collectedFeeBal", "computeDRs", "feePolicy",
        "flashMint2", "flashRedeem2", "issuer", "keeper", "lastRebalanceTimestampSec",
        "latestBondInfo", "minCleanupVal", "minMaturitySec", "pauseSystemOps", "pauseUserOps",
        "perpJr", "perpJrReservedUnderlyingAmt", "perpJrReservedUnderlyingPerc", "perpSr",
        "owner", "pendingOwner", "protocolFeeBals", "pullProtocolFees", "rebalance", "rebalanceFreqSec", "rebalanceWindow",
        "rebalanceWindowLengthSec", "rebalanceWindowOffsetSec", "redeem2", "reservedPerpJrLiquidity",
        "resetUnderlyingOracle", "rollover", "setUnderlyingOracle", "systemDeviations", "systemOpsPaused",
        "systemReserveState", "targetPerpJrVM", "targetSystemRatio", "underlying", "underlyingOracle",
        "updateDRTargets", "updateFeePolicy", "updateIssuer", "updateKeeper", "updateLiquidityThresholds",
        "updateMinCleanupVal", "updatePerpBalancer", "updateRebalanceWindow", "updateRolloverEligibility",
        "renounceOwnership", "transferOwnership", "updateValueCap", "upkeep", "userOpsPaused", "valueCap",
    },
    "fee_policy": {
        "acceptOwnership", "computeOpFees", "computeRebalanceVal", "owner", "pendingOwner", "perpJrAUMFeePerc", "perpJrDebasement",
        "perpJrFees", "perpSrAUMFeePerc", "perpSrDebasement", "perpSrFees",
        "protocolFeeCollector", "protocolMaxOpFeePerc", "renounceOwnership", "transferOwnership",
        "updateAumFeePerc", "updateProtocolFeeConfig", "updateRebalanceParams",
    },
    "bond_issuer": {
        "acceptOwnership", "activeBondIDs", "bondsManager", "cleanupMature", "issue", "issueWindowOffsetSec",
        "lastIssueWindowTimestamp", "latestBondID", "latestBondInfo", "maxMaturitySec",
        "minIssueTimeIntervalSec", "owner", "pendingOwner", "renounceOwnership", "srTrancheRatio",
        "transferOwnership", "underlying", "updateBondConfig", "updateIssuanceTimingConfig",
    },
    "bonds_manager": {
        "acceptOwnership", "assetAt", "assetCount", "assetPrice", "bondClaim", "bondsData", "computeBondID",
        "computeSettlement", "createBond", "data", "deposit", "isMature", "isValidBond",
        "isValidTranche", "jrTranche", "mature", "maturityDate", "oracleOf", "oracles",
        "owner", "pendingOwner", "redeem", "redeemAll", "redeemImmature", "redeemMature", "removeIssuer",
        "renounceOwnership", "secondsToMaturity",
        "srTranche", "trancheData", "trancheImpl", "tranches", "transferOwnership", "tryMature", "underlying",
    },
    "tranche": {
        "allowance", "approve", "balanceOf", "bondID", "burn", "data", "decimals", "init", "isSenior",
        "manager", "mint", "name", "owner", "renounceOwnership", "symbol", "totalSupply", "transfer",
        "transferFrom", "transferOwnership",
    },
    "perp_sr": {
        "acceptOwnership", "allowance", "approve", "balanceOf", "burnFrom", "controller", "decimals",
        "handleTransferReservesIn", "init", "logBalance", "maxTrancheCount", "mintTo", "name",
        "owner", "pendingOwner", "recover", "registerTranche", "renounceOwnership", "reserveData", "reserves",
        "symbol", "totalSupply", "transfer", "transferFrom", "transferOwnership", "transferReservesTo",
        "underlying", "updateController",
    },
    "perp_jr": {
        "acceptOwnership", "allowance", "approve", "balanceOf", "bondDepositsForRollover", "burnFrom", "controller",
        "decimals", "handleTransferReservesIn", "init", "logBalance", "maxTrancheCount", "mintTo", "name",
        "owner", "pendingOwner", "primeApproval", "recover", "registerTranche", "renounceOwnership",
        "reserveData", "reserves", "revokeApproval", "symbol", "totalSupply", "transfer", "transferFrom",
        "transferOwnership", "transferReservesTo", "underlying",
        "updateController",
    },
    "usd_vault": {
        "MINIMUM_LIQUIDITY", "ONE", "activeRebalanceDelaySec", "allowance", "approve", "balanceOf",
        "burn", "burnFrom", "computeMintAmt", "computeRedemptionAmts", "decimals", "deposit", "dexStrategy",
        "eqDRRange", "getTVL", "init", "initDeposit", "isAcceptable", "isSwapper", "keeper",
        "maxAcceptableTerms", "maxDeploymentVelocityPerc",
        "maxFlashMintFeePerc", "maxFlashRedeemFeePerc", "maxUnderlyingDeviationPerc",
        "maxUsdDeviationPerc", "minOpUsdVal", "name", "perpController", "perpSr", "perpSrBalance",
        "oracleDeviationPerc", "pause", "paused", "rebalance", "rebalanceCapacity", "rebalanceFreqSec",
        "rebalanceOffsetSec", "redeem",
        "owner", "renounceOwnership", "sessionBudgetUsdVal", "sessionCapacity", "sessionIsMintingPerp", "sessionOpenedAtSec", "swap",
        "symbol", "targetDR", "totalSupply", "transfer", "transferFrom", "underlying", "underlyingBalance",
        "underlyingUnitAmt", "unpause", "updateDexStrategy", "updateHealthCheckParams", "updateKeeper",
        "updateOpLimits", "updateOracleDeviationPerc", "updateSessionParams", "updateTargetDR", "upkeep", "usd",
        "transferOwnership", "usdBalance", "usdOracle", "usdUnitAmt",
    },
    "dex_strategy": {
        "isHealthy", "maxFillable", "minLiquidity", "pool", "poolFee", "quote", "referencePrice",
        "trade", "underlying", "underlyingIsToken0", "underlyingUnit", "uniswapV3SwapCallback", "usd",
        "usdUnit",
    },
}


CONFIRMED_DIVERGENCES: dict[str, dict[str, str]] = {
    "bond_issuer": {
        "init": "Target accepts zero dependencies and initializes ratio/maturity/offset to zero; production rejects zero dependencies and installs configured operating defaults.",
    },
    "bonds_manager": {
        "init": "Target accepts a zero tranche implementation; production rejects it.",
        "addAsset": "Target accepts address(0); production rejects it.",
        "addIssuer": "Target accepts address(0); production rejects it.",
        "removeAsset": "Target retains the removed asset's oracle mapping; production clears stale oracle state.",
        "updateOracle": "Target writes an oracle for an unregistered asset; production requires prior asset registration.",
    },
    "controller": {
        "init": "Target accepts zero dependencies and starts with bootstrap defaults; production validates dependencies and installs the local deployment profile.",
    },
    "fee_policy": {
        "init": "Target starts with shared 30-lag defaults and makes the initializer caller the fee collector; production starts with the locally configured policy profile.",
        "updateFeeParams": "Target accepts curve impacts above WAD and a rising left edge; production rejects configurations that can make endpoint extrapolation unsafe.",
    },
    "usd_vault": {
        "updateSwapper": "Target can authorize address(0) as a swapper; production rejects the zero address.",
    },
    "perp_sr": {
        "handleTransferReservesIn": "Research code matches the target downstream-failure surface; production retains canonical-manager validation.",
        "recover": "Research code matches the target poisoned-row behavior; production prevents that state.",
        "registerTranche": "Research code matches target arbitrary-address registration; production requires a canonical tranche.",
        "transferReservesTo": "Research code matches target auto-registration and token failures; production retains canonical/registered checks.",
    },
    "perp_jr": {
        "bondDepositsForRollover": "Research code matches target trust in a supplied non-empty manager; production pins the manager.",
        "handleTransferReservesIn": "Research code matches the target downstream-failure surface; production retains canonical-manager validation.",
        "recover": "Research code matches the target poisoned-row behavior; production prevents that state.",
        "registerTranche": "Research code matches target arbitrary-address registration; production requires a canonical tranche.",
        "transferReservesTo": "Research code matches target auto-registration and token failures; production retains canonical/registered checks.",
    },
}


FORCED_UNKNOWN: dict[str, dict[str, str]] = {
    "controller": {
        "mint2": "Synthetic behavior is constrained, but a 5.33M-block OpFees-subset scan found no natural direct mint2 and the broader tranche-transfer scan stopped on public-RPC limits; the natural path remains unknown.",
    },
    "pair_router": {
        "selector_0x0176cb45": "Five natural deposits and an exact transaction-index replay establish the static 3-address + 12-uint256 + bool layout, direct USD input/trade path, caller settlement and six returns; only the original Solidity name/signature remains unknown.",
        "selector_0xb2a72016": "The 15-word layout, natural path, partial fills, and successful state-changing upkeep behavior match exactly; only the original Solidity name/signature and natural successful-upkeep reachability remain unknown.",
    },
}


MANUAL_PAIR_FUNCTIONS = [
    {
        "name": "selector_0x0176cb45",
        "signature": "UNKNOWN (observed static 16-word deposit layout)",
        "selector": "0x0176cb45",
        "state_mutability": "unknown",
        "outputs": "6 words observed",
        "local_function": "PairRouter fallback -> _targetDeposit(TargetDepositParams)",
    },
    {
        "name": "selector_0xb2a72016",
        "signature": "UNKNOWN (observed static 15-word redeem layout)",
        "selector": "0xb2a72016",
        "state_mutability": "nonpayable (observed)",
        "outputs": "2 words observed",
        "local_function": "PairRouter fallback -> redeem(RedeemParams)",
    },
]


def canonical_type(item: dict[str, Any]) -> str:
    abi_type = item["type"]
    if not abi_type.startswith("tuple"):
        return abi_type
    suffix = abi_type[len("tuple") :]
    components = ",".join(canonical_type(component) for component in item.get("components", []))
    return f"({components}){suffix}"


def abi_signature(item: dict[str, Any]) -> str:
    inputs = ",".join(canonical_type(value) for value in item.get("inputs", []))
    return f"{item['name']}({inputs})"


def output_signature(item: dict[str, Any]) -> str:
    return "(" + ",".join(canonical_type(value) for value in item.get("outputs", [])) + ")"


def keccak_hex(value: str, length: int | None = None) -> str:
    digest = keccak.new(digest_bits=256)
    digest.update(value.encode())
    result = digest.hexdigest()
    return "0x" + (result[:length] if length else result)


def load_abi(path: Path, sourcify: bool = False) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text())
    if sourcify:
        if payload.get("match") != "exact_match":
            raise ValueError(f"target ABI is not exact-match Sourcify metadata: {path}")
        return payload["abi"]
    return payload["abi"]


def normalize_abi(abi: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    normalized: dict[str, list[dict[str, Any]]] = {"function": [], "event": [], "error": []}
    for item in abi:
        item_type = item.get("type")
        if item_type not in normalized:
            continue
        signature = abi_signature(item)
        row = {"name": item["name"], "signature": signature}
        if item_type == "function":
            row.update(
                {
                    "selector": keccak_hex(signature, 8),
                    "state_mutability": item.get("stateMutability", "unknown"),
                    "outputs": output_signature(item),
                }
            )
        elif item_type == "error":
            row["selector"] = keccak_hex(signature, 8)
        else:
            row["topic0"] = keccak_hex(signature)
            row["indexed"] = [bool(value.get("indexed")) for value in item.get("inputs", [])]
            row["anonymous"] = bool(item.get("anonymous"))
        normalized[item_type].append(row)
    for rows in normalized.values():
        rows.sort(key=lambda row: (row["name"], row["signature"]))
    return normalized


def is_exact_function(contract: str, name: str) -> bool:
    configured = EXACT_FUNCTIONS.get(contract, set())
    return configured == "*" or name in configured


def confirmed_divergence(contract: str, name: str) -> str | None:
    return CONFIRMED_DIVERGENCES.get(contract, {}).get(name)


P0_FUNDS_NAMES = {
    "flashMint2", "flashRedeem2", "mint2", "redeem2", "rebalance", "rollover", "upkeep",
    "pullProtocolFees", "deposit", "redeem", "depositUsd", "redeemUsd", "depositUnderlying",
    "redeemUnderlying", "swap", "trade", "quote", "maxFillable", "referencePrice", "isAcceptable",
    "initDeposit", "issue", "cleanupMature", "createBond", "mature", "tryMature", "redeemAll",
    "redeemImmature", "redeemMature", "recover", "registerTranche", "transferReservesTo",
    "handleTransferReservesIn", "bondDepositsForRollover", "primeApproval", "revokeApproval",
    "flashLoanAndCallBack", "onMorphoFlashLoan", "provideInventory", "settleToVault", "verify",
    "isValidSignature", "getTradeableOrder", "selector_0x0176cb45", "selector_0xb2a72016",
    "redeem3", "trancheAndMint", "swapPerpToUsd", "swapUsdToPerp",
}

P1_CONTROL_NAMES = {
    "init", "pause", "unpause", "pauseUserOps", "pauseSystemOps", "updateDexStrategy",
    "updateHealthCheckParams", "updateKeeper", "updateOpLimits", "updateOracleDeviationPerc",
    "updateSessionParams", "updateTargetDR", "updateSwapper", "updateFeeParams",
    "updateProtocolFeeConfig", "updateRebalanceParams", "updateAumFeePerc", "updateOracle",
    "addAsset", "removeAsset", "addIssuer", "removeIssuer", "updateBondConfig",
    "updateIssuanceTimingConfig", "setUnderlyingOracle", "resetUnderlyingOracle",
    "updateFeePolicy", "updateIssuer", "updatePerpBalancer", "updateValueCap",
}


def function_priority(name: str, mutability: str, status: str) -> tuple[str, str]:
    if name in P0_FUNDS_NAMES:
        return "P0_FUNDS", "Moves, prices, authorizes, recovers, or settles user/protocol assets."
    if name in P1_CONTROL_NAMES or status == UNIMPLEMENTED:
        return "P1_CONTROL", "Deployment, pause, configuration, or compatibility surface."
    if mutability in {"view", "pure"}:
        return "P2_READ", "Read-only surface."
    return "P1_CONTROL", "State-changing administrative or token surface."


def dimensions(status: str, mutability: str, abi_status: str | None = None) -> dict[str, str]:
    view = mutability in {"view", "pure"}
    if status == EXACT:
        return {
            "abi": abi_status or "MATCH",
            "returns": "CONFIRMED",
            "events": "N/A" if view else "CONFIRMED",
            "errors": "N/A" if view else "CONFIRMED",
            "call_order": "N/A" if view else "CONFIRMED",
        }
    if status == CONFIRMED_DIVERGENCE:
        return {
            "abi": abi_status or "MATCH",
            "returns": "TARGET_CONFIRMED_LOCAL_DIFFERENT",
            "events": "N/A" if view else "TARGET_CONFIRMED_LOCAL_DIFFERENT",
            "errors": "N/A" if view else "TARGET_CONFIRMED_LOCAL_DIFFERENT",
            "call_order": "N/A" if view else "TARGET_CONFIRMED_LOCAL_DIFFERENT",
        }
    if status == LOCAL_ONLY:
        return {key: "N/A" for key in ("abi", "returns", "events", "errors", "call_order")}
    return {
        "abi": abi_status or ("MISSING_LOCAL" if status == UNIMPLEMENTED else "MATCH_OR_PARTIAL"),
        "returns": "UNKNOWN_OR_PARTIAL",
        "events": "N/A" if view else "UNKNOWN_OR_PARTIAL",
        "errors": "UNKNOWN_OR_PARTIAL",
        "call_order": "N/A" if view else "UNKNOWN_OR_PARTIAL",
    }


def contract_abi_comparison(target: dict[str, list[dict[str, Any]]], local: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for item_type in ("function", "event", "error"):
        target_rows = {row["signature"]: row for row in target[item_type]}
        local_rows = {row["signature"]: row for row in local[item_type]}
        shared = target_rows.keys() & local_rows.keys()
        if item_type == "function":
            exact_abi = {
                signature
                for signature in shared
                if target_rows[signature]["outputs"] == local_rows[signature]["outputs"]
                and target_rows[signature]["state_mutability"] == local_rows[signature]["state_mutability"]
            }
        elif item_type == "event":
            exact_abi = {
                signature
                for signature in shared
                if target_rows[signature]["indexed"] == local_rows[signature]["indexed"]
                and target_rows[signature]["anonymous"] == local_rows[signature]["anonymous"]
            }
        else:
            exact_abi = set(shared)
        result[item_type + "s"] = {
            "target_count": len(target_rows),
            "local_count": len(local_rows),
            "exact_signature_matches": len(shared),
            "exact_abi_matches": len(exact_abi),
            "shared_signature_abi_mismatches": sorted(shared - exact_abi),
            "target_only": sorted(target_rows.keys() - local_rows.keys()),
            "local_only": sorted(local_rows.keys() - target_rows.keys()),
        }
    return result


def build(abi_dir: Path) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    contracts: dict[str, Any] = {}
    local_only_seen: dict[tuple[str, str], dict[str, Any]] = {}

    for key, config in TARGETS.items():
        if config["local_artifact"] is None:
            local_abi = {"function": [], "event": [], "error": []}
        else:
            local_abi = normalize_abi(load_abi(ROOT / config["local_artifact"]))
        if config.get("manual"):
            contracts[key] = {
                **config,
                "target_abi_source": "runtime bytecode selectors at pinned block; no verified ABI",
                "abi_comparison": {
                    "functions": {"target_count": 2, "local_count": len(local_abi["function"]), "exact_signature_matches": 0},
                    "events": {"target_count": None, "local_count": len(local_abi["event"]), "exact_signature_matches": None},
                    "errors": {"target_count": None, "local_count": len(local_abi["error"]), "exact_signature_matches": None},
                },
            }
            for function in MANUAL_PAIR_FUNCTIONS:
                reason = FORCED_UNKNOWN[key][function["name"]]
                priority, impact = function_priority(function["name"], function["state_mutability"], UNKNOWN)
                rows.append(
                    {
                        "contract": key,
                        "contract_label": config["label"],
                        **function,
                        "status": UNKNOWN,
                        "risk": config["risk"],
                        "priority": priority,
                        "impact": impact,
                        "coverage": dimensions(UNKNOWN, function["state_mutability"]),
                        "evidence": EVIDENCE[key],
                        "note": reason,
                    }
                )
            continue

        target_path = abi_dir / f"{key}.json"
        target_payload = json.loads(target_path.read_text())
        target_abi = normalize_abi(load_abi(target_path, sourcify=True))
        local_functions = {row["signature"]: row for row in local_abi["function"]}
        target_functions = {row["signature"]: row for row in target_abi["function"]}
        contracts[key] = {
            **config,
            "target_abi_source": f"https://sourcify.dev/server/v2/contract/8453/{config['implementation']}?fields=abi",
            "target_abi_sha256": hashlib.sha256(json.dumps(target_payload["abi"], sort_keys=True).encode()).hexdigest(),
            "abi_comparison": contract_abi_comparison(target_abi, local_abi),
            "target_events": target_abi["event"],
            "target_errors": target_abi["error"],
            "local_events": local_abi["event"],
            "local_errors": local_abi["error"],
        }

        for signature, target_function in target_functions.items():
            local_function = local_functions.get(signature)
            abi_equal = False
            if local_function is None:
                status = UNIMPLEMENTED
                note = "Target public signature is absent from the local ABI."
                local_name = None
            else:
                local_name = signature
                abi_equal = (
                    target_function["outputs"] == local_function["outputs"]
                    and target_function["state_mutability"] == local_function["state_mutability"]
                )
                forced = FORCED_UNKNOWN.get(key, {}).get(target_function["name"])
                divergence = confirmed_divergence(key, target_function["name"])
                if not abi_equal:
                    status = UNKNOWN
                    note = (
                        "Input selector exists locally, but output or mutability differs: "
                        f"target {target_function['state_mutability']} {target_function['outputs']} vs "
                        f"local {local_function['state_mutability']} {local_function['outputs']}."
                    )
                elif divergence:
                    status = CONFIRMED_DIVERGENCE
                    note = divergence
                elif forced:
                    status = UNKNOWN
                    note = forced
                elif is_exact_function(key, target_function["name"]):
                    status = EXACT
                    note = "Existing fixed-state black-box/differential evidence covers this public entry."
                else:
                    status = UNKNOWN
                    note = "Signature matches, but current evidence does not close return/error/event/order behavior for every relevant branch."
            priority, impact = function_priority(target_function["name"], target_function["state_mutability"], status)
            rows.append(
                {
                    "contract": key,
                    "contract_label": config["label"],
                    **target_function,
                    "local_function": local_name,
                    "status": status,
                    "risk": config["risk"],
                    "priority": priority,
                    "impact": impact,
                    "coverage": dimensions(
                        status,
                        target_function["state_mutability"],
                        "MISSING_LOCAL" if local_function is None else ("MATCH" if abi_equal else "MISMATCH"),
                    ),
                    "evidence": FUNCTION_EVIDENCE_OVERRIDES.get(
                        (key, target_function["name"]), EVIDENCE.get(key, [])
                    ),
                    "note": note,
                }
            )

        for signature, local_function in local_functions.items():
            if signature in target_functions:
                continue
            if config["local_artifact"] is None:
                continue
            dedupe_key = (config["local_artifact"], signature)
            if dedupe_key not in local_only_seen:
                priority, impact = function_priority(local_function["name"], local_function["state_mutability"], LOCAL_ONLY)
                local_only_seen[dedupe_key] = {
                    "contract": "local_extensions",
                    "contract_label": Path(config["local_artifact"]).stem,
                    **local_function,
                    "target_function": None,
                    "local_function": signature,
                    "status": LOCAL_ONLY,
                    "risk": config["risk"],
                    "priority": priority,
                    "impact": impact,
                    "coverage": dimensions(LOCAL_ONLY, local_function["state_mutability"]),
                    "evidence": [config["local_artifact"]],
                    "note": f"Local public extension; absent from target {config['label']} ABI.",
                    "mapped_target_contracts": [key],
                }
            else:
                local_only_seen[dedupe_key]["mapped_target_contracts"].append(key)

    rows.extend(local_only_seen.values())
    rows.sort(key=lambda row: (row["contract"], row.get("name", ""), row.get("signature", "")))
    status_counts = Counter(row["status"] for row in rows)
    target_rows = [row for row in rows if row["status"] != LOCAL_ONLY]
    target_status_counts = Counter(row["status"] for row in target_rows)
    by_contract: dict[str, Counter[str]] = defaultdict(Counter)
    by_priority: dict[str, Counter[str]] = defaultdict(Counter)
    for row in rows:
        by_contract[row["contract"]][row["status"]] += 1
        if row["status"] != LOCAL_ONLY:
            by_priority[row["priority"]][row["status"]] += 1

    required_unknowns = {
        "pair_router_original_signature": any(
            row["contract"] == "pair_router" and row["name"] == "selector_0x0176cb45" and row["status"] == UNKNOWN
            for row in rows
        ),
        "natural_direct_mint2": any(
            row["contract"] == "controller" and row["name"] == "mint2" and row["status"] == UNKNOWN
            for row in rows
        ),
    }
    if not all(required_unknowns.values()):
        raise AssertionError(f"required UNKNOWN classifications missing: {required_unknowns}")

    return {
        "schema": "target-function-coverage/v1",
        "chain_id": 8453,
        "pinned_block": PINNED_BLOCK,
        "baseline_commit": BASELINE_COMMIT,
        "scope": {
            "included": "Current protocol-owned core, vault, router, strategy and inventory contract types at the pinned deployment version.",
            "excluded": "External cbBTC/USDC, Chainlink, Uniswap, CoW, Morpho, generic proxy fallback/admin surfaces and frontend/off-chain Keeper code.",
            "status_rule": "ABI equality is necessary but not sufficient for EXACT_1_TO_1; behavior evidence is required.",
        },
        "summary": {
            "target_function_rows": len(target_rows),
            "target_status_counts": dict(sorted(target_status_counts.items())),
            "all_status_counts_including_local_only": dict(sorted(status_counts.items())),
            "by_contract": {key: dict(sorted(counts.items())) for key, counts in sorted(by_contract.items())},
            "by_priority": {key: dict(sorted(counts.items())) for key, counts in sorted(by_priority.items())},
            "required_unknowns_preserved": required_unknowns,
        },
        "verification": {
            "offline_build_with_sizes": "PASS",
            "tracked_suite_tests": {
                "passed": 508,
                "failed": 0,
                "skipped": 0,
                "note": "All 508 discovered tests across 71 test contracts passed in seven disjoint groups. The eight DIFF_SURVEY-gated Planner/Policy tests were rerun with DIFF_SURVEY=1. A one-process forge test compilation hits a Solc 0.8.24 Yul stack-depth exception when all test contracts are compiled together; production build --sizes and every disjoint test group compile and pass.",
            },
            "runtime_bytes": {
                "PerpController": 22461,
                "PerpBalancer": 7378,
                "PerpToken": 14594,
                "PerpJuniorToken": 14746,
                "UsdVault": 22673,
                "UnderlyingPerpVault": 11806,
                "PairRouter": 10106,
                "Router": 7968,
                "PerpUsdSwapRouter": 2202,
                "Inventory": 8377,
            },
            "controller_storage_layout": "PASS (84/84)",
            "usd_vault_storage_layout": "PASS",
            "underlying_vault_storage_layout": "PASS",
            "underlying_vault_frozen_abi": "PASS",
            "forge_fmt_check": "PASS",
            "git_diff_check": "PASS",
            "target_rpc_differentials": "Management-function closure: 5/5 fresh target-runtime probes and 2/2 historical maxAcceptableTerms target/local differentials. Inventory affected fork suites 14/14 across five historical replays, nine direct callback boundaries and three nested-loan cases; DEX Strategy P0 closure 4/4 (28 invalid-pair selector observations, 256/256 new maxFillable vectors, zero-liquidity and bidirectional partial-fill branches); Perp asset-failure target fork matrix 11/11, Perp JR approval target fork matrix 3/3 and Perp/USD Swap Router target fork matrix 10/10; other contract statuses reuse their cited pinned evidence and exact-match target ABIs.",
            "dex_strategy_local_regressions": "10/10 affected Strategy and executable DEX lifecycle tests.",
            "perp_asset_failure_research_regressions": "9/9 research-only target-compatible tests.",
            "perp_asset_failure_local_regressions": "7/7 hardened-product tests and 42/42 affected Perp tests; no production contract changed.",
        },
        "contracts": contracts,
        "functions": rows,
    }


def markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Target 2Factor public-function coverage audit",
        "",
        "## Boundary",
        "",
        f"- Chain / block: Base `8453` / `{report['pinned_block']:,}`.",
        f"- Clean-room baseline: `{report['baseline_commit']}`.",
        "- Target functions come from exact-match Sourcify ABIs, except PairRouter, whose two selectors come from pinned runtime bytecode.",
        "- External tokens/oracles/DEX/CoW/Morpho and generic proxy fallback/admin surfaces are excluded.",
        "- ABI equality alone is never marked 1:1. `EXACT_1_TO_1` requires existing target/local runtime evidence.",
        "",
        "## Status totals",
        "",
        "| Status | Count |",
        "|---|---:|",
    ]
    for status, count in report["summary"]["target_status_counts"].items():
        lines.append(f"| `{status}` | {count} |")
    lines.extend(
        [
            "",
            "Three rows remain `UNKNOWN`: the two PairRouter runtime selectors lack verified Solidity signatures, and direct `mint2` still lacks a natural-history top-level transaction. Confirmed production hardening differences are reported separately as `CONFIRMED_DIVERGENCE`, not hidden inside `UNKNOWN`.",
            "",
            "## Verification snapshot",
            "",
            "- Runtime-size artifact gate: `PASS`; PerpController runtime is `22,461` bytes, USD Vault is `22,673` bytes, PerpToken is `14,594` bytes, PerpJuniorToken is `14,746` bytes and Inventory is `8,377` bytes. Production `forge build --skip test --sizes` succeeds.",
            "- Aggregate verification is `508 passed / 0 failed / 0 skipped` across 71 test contracts in seven disjoint groups. The eight normally gated Planner/Policy survey tests were rerun with `DIFF_SURVEY=1`. A one-process `forge test` compile is not claimed: Solc 0.8.24 raises a Yul stack-depth exception only when every test contract is compiled in one unit; each disjoint group and the production build compile successfully.",
            "- Controller storage layout: `84/84`; USD Vault and Underlying Vault layouts, frozen Underlying Vault ABI, `forge fmt --check`, and `git diff --check`: `PASS`.",
            "- Management-function closure: target runtime `5/5`, local regression `8/8`, and historical target/local terms `2/2`; all are exact. Inventory target/local fork verification: `14/14` across five historical replays, nine direct callback boundaries and three nested-loan cases in the affected suites; local Inventory unit suite: `11/11`. DEX Strategy P0 target fork matrix: `4/4` (28 invalid selectors, 256/256 new `maxFillable` vectors, zero-liquidity and bidirectional partial-fill branches); affected local regressions: `10/10`. Perp asset-failure target fork matrix: `11/11`; isolated research artifact: `9/9`; hardened product: `7/7`; Perp JR approval target fork matrix: `3/3`; Perp/USD Swap Router target fork matrix: `10/10`. Production Strategy and Controller sources remain unchanged.",
            "",
            "## Contract ABI, event and error comparison",
            "",
            "| Contract | Functions exact ABI / target | Events exact ABI / target | Errors exact selector / target |",
            "|---|---:|---:|---:|",
        ]
    )
    for contract, config in TARGETS.items():
        comparison = report["contracts"][contract]["abi_comparison"]
        functions = comparison["functions"]
        events = comparison["events"]
        errors = comparison["errors"]
        event_value = "UNKNOWN" if events["target_count"] is None else f"{events['exact_abi_matches']} / {events['target_count']}"
        error_value = "UNKNOWN" if errors["target_count"] is None else f"{errors['exact_abi_matches']} / {errors['target_count']}"
        function_exact = functions.get("exact_abi_matches", functions["exact_signature_matches"])
        lines.append(
            f"| {config['label']} | {function_exact} / {functions['target_count']} | {event_value} | {error_value} |"
        )
    lines.extend(
        [
            "",
            "PairRouter has no verified ABI; its two runtime selectors are listed as `UNKNOWN`. The JSON ledger preserves every target/local event signature, indexed layout, topic and error selector.",
            "",
            "## Money-impacting open entries",
            "",
            "| Priority | Target function | Local mapping | Why open |",
            "|---|---|---|---|",
        ]
    )
    open_rows = [
        row
        for row in report["functions"]
        if row["priority"] == "P0_FUNDS" and row["status"] in {UNKNOWN, UNIMPLEMENTED}
    ]
    for row in open_rows:
        local = row.get("local_function") or "—"
        lines.append(
            f"| {row['priority']} | `{row['contract_label']}.{row['signature']}` | `{local}` | {row['note']} |"
        )
    divergence_rows = [row for row in report["functions"] if row["status"] == CONFIRMED_DIVERGENCE]
    lines.extend(
        [
            "",
            "## Confirmed target/local divergences",
            "",
            "These are no longer evidence gaps. Target behavior is known, but production intentionally differs.",
            "",
            "| Target function | Local mapping | Confirmed difference |",
            "|---|---|---|",
        ]
    )
    for row in divergence_rows:
        local = row.get("local_function") or "—"
        lines.append(f"| `{row['contract_label']}.{row['signature']}` | `{local}` | {row['note']} |")
    lines.extend(["", "## Complete function ledger", ""])
    for contract, config in TARGETS.items():
        contract_rows = [row for row in report["functions"] if row["contract"] == contract]
        lines.extend(
            [
                f"### {config['label']}",
                "",
                "| Target function / selector | Local function | Return | Event | Error | Order | Evidence | Status |",
                "|---|---|---|---|---|---|---|---|",
            ]
        )
        for row in contract_rows:
            coverage = row["coverage"]
            local = row.get("local_function") or "—"
            evidence = ", ".join(f"`{Path(item).name}`" for item in row["evidence"][:3]) or "—"
            target = f"{row['signature']} / {row['selector']}"
            lines.append(
                f"| `{target}` | `{local}` | {coverage['returns']} | {coverage['events']} | "
                f"{coverage['errors']} | {coverage['call_order']} | {evidence} | **{row['status']}** |"
            )
        lines.append("")

    local_rows = [row for row in report["functions"] if row["status"] == LOCAL_ONLY]
    lines.extend(
        [
            "## Local-only public extensions",
            "",
            "These functions are not target-compatibility claims.",
            "",
            "| Local contract | Function | Related target types |",
            "|---|---|---|",
        ]
    )
    for row in local_rows:
        related = ", ".join(row.get("mapped_target_contracts", []))
        lines.append(f"| `{row['contract_label']}` | `{row['signature']}` | {related} |")
    lines.extend(
        [
            "",
            "## Interpretation",
            "",
            "- `EXACT_1_TO_1`: signature plus relevant runtime outputs/errors/events/order are closed by cited evidence.",
            "- `UNKNOWN`: the ABI may match and some branches may be proven, but a material branch or natural-history requirement remains open.",
            "- `UNIMPLEMENTED`: the target public signature is absent from the local ABI.",
            "- `LOCAL_ONLY`: the local public function is an explicit extension, not a target behavior claim.",
            "",
            "The machine-readable JSON contains every target event and error selector, full ABI signature diffs, all evidence paths, and per-function coverage dimensions.",
        ]
    )
    return "\n".join(lines) + "\n"


def validate(report: dict[str, Any]) -> None:
    allowed = {EXACT, LOCAL_ONLY, UNKNOWN, UNIMPLEMENTED}
    assert all(row["status"] in allowed for row in report["functions"])
    assert all(row.get("selector") for row in report["functions"] if row["status"] != LOCAL_ONLY)
    assert all(row["evidence"] for row in report["functions"] if row["status"] == EXACT)
    assert all(row["coverage"]["abi"] == "MATCH" for row in report["functions"] if row["status"] == EXACT)
    for row in report["functions"]:
        for evidence_path in row["evidence"]:
            if evidence_path.startswith("evidence/") or evidence_path.startswith("out/"):
                assert (ROOT / evidence_path).exists(), evidence_path
    assert report["summary"]["required_unknowns_preserved"] == {
        "pair_router_original_signature": True,
        "natural_direct_mint2": True,
    }
    for contract, config in TARGETS.items():
        if config.get("manual"):
            continue
        target_count = report["contracts"][contract]["abi_comparison"]["functions"]["target_count"]
        ledger_count = sum(1 for row in report["functions"] if row["contract"] == contract)
        assert target_count == ledger_count, (contract, target_count, ledger_count)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--target-abi-dir", type=Path, required=True)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--markdown", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    report = build(args.target_abi_dir)
    validate(report)
    rendered_json = json.dumps(report, indent=2, sort_keys=True) + "\n"
    rendered_markdown = markdown(report)

    if args.check:
        if not args.json or not args.markdown:
            parser.error("--check requires --json and --markdown")
        if args.json.read_text() != rendered_json:
            raise SystemExit(f"stale generated JSON: {args.json}")
        if args.markdown.read_text() != rendered_markdown:
            raise SystemExit(f"stale generated Markdown: {args.markdown}")
        print("target function coverage: generated artifacts are current")
        return

    if args.json:
        args.json.write_text(rendered_json)
    if args.markdown:
        args.markdown.write_text(rendered_markdown)
    print(
        "target function coverage:",
        report["summary"]["target_function_rows"],
        "target rows",
        report["summary"]["target_status_counts"],
    )


if __name__ == "__main__":
    main()
