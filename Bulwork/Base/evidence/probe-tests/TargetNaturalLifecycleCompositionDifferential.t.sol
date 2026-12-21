// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

interface ITargetNaturalLifecycleController {
    struct TrancheData {
        uint256 trancheSupply;
        uint256 trancheClaim;
        uint256 totalClaim;
        uint256 volatilityMultiplier;
        uint256 underlyingOpenPrice;
        bool isMature;
        uint64 secondsToMaturity;
        uint64 trancheRatio;
        uint64 valueRatio;
        bytes32 bondID;
        bool isSenior;
        address tranche;
        address counterpart;
        address manager;
    }

    struct ReserveTrancheData {
        TrancheData data;
        uint256 balance;
        uint256 value;
    }

    struct ReserveData {
        uint256 underlyingBal;
        ReserveTrancheData[] trancheData;
    }

    struct PerpState {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
    }

    struct SystemState {
        PerpState perpSr;
        PerpState perpJr;
    }

    function targetSystemRatio() external view returns (uint256);
    function targetPerpJrVM() external view returns (uint256);
    function systemDeviations() external view returns (uint256 subDR, uint256 vmDR);
    function computeDRs(SystemState memory state, uint256 targetSystemRatio_, uint256 targetPerpJrVM_)
        external
        pure
        returns (uint256 subDR, uint256 vmDR);
    function systemReserveState()
        external
        view
        returns (SystemState memory state, ReserveData memory perpSrRd, ReserveData memory perpJrRd);
}

/// @notice Replays only five previously archived natural Base transactions. Each fork starts from
/// the exact transaction prestate. The probe never signs, broadcasts, calls deal/store, or scans
/// for additional transactions.
contract TargetNaturalLifecycleCompositionDifferentialTest is Test {
    uint256 private constant WAD = 1e18;
    uint256 private constant CHAIN_ID = 8453;

    address private constant TARGET_CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant TARGET_CONTROLLER_IMPL = 0x16e324BAe2098317477129a5E71f770bFf51f02a;
    bytes32 private constant TARGET_CONTROLLER_PROXY_CODEHASH =
        0x2439ee0ade6a1d06e3704a98bcd13ba2efd1426e8bf25d3456caa16f741f2e2e;
    bytes32 private constant TARGET_CONTROLLER_IMPL_CODEHASH =
        0xc18d3bcb6fb9e0f54b93f7d431901e13ee879a86502da786841e2f12d9606e31;

    bytes32 private constant SENIOR_VAULT_MINT_TX = 0x07114c7e3baca7be676b961fe55548e688f830b0a6d99116cdc04c25b8c542ff;
    bytes32 private constant JUNIOR_VAULT_MINT_TX = 0x8eda4df97e08f8afc1d16ac0685f0d47527ebde30fbd4bbc8b5c177c97e778e0;
    bytes32 private constant JUNIOR_VAULT_REDEEM_TX =
        0x3562298f878658f89d970f77da8bc7ae8c0e0d14fa389ee6f794c8b814e9259b;
    bytes32 private constant JUNIOR_SINGLE_ASSET_ROUTER_DEPOSIT_TX =
        0x14d7b798cfd88264135cc1e343c6d4cdb0ce45ab461a9d9c1adae64b449361fa;
    bytes32 private constant USD_PAIR_ROUTER_DEPOSIT_TX =
        0x9332e8818524e3e791f77877df8e1bfca3017483af3aaeaf017ca12c641456f7;

    ITargetNaturalLifecycleController private constant controller =
        ITargetNaturalLifecycleController(TARGET_CONTROLLER);

    struct JrComposition {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
        uint256 idleUnderlying;
        uint256 trancheCount;
        uint256 weightedVmNumerator;
        uint256 subDr;
        uint256 vmDr;
        bytes32 trancheFingerprint;
    }

    function testNaturalSeniorVaultMintCompositionDelta() public {
        (JrComposition memory pre, JrComposition memory post) =
            _replayAndLog("senior_vault_flash_mint", SENIOR_VAULT_MINT_TX, 51_753_826, 26);

        assertEq(post.totalSupply, pre.totalSupply, "senior mint must not change JR supply");
        assertEq(post.reserveValue, pre.reserveValue, "senior mint must not change JR reserve value");
        assertEq(post.idleUnderlying, pre.idleUnderlying, "senior mint must not change JR idle underlying");
        assertEq(post.vm, pre.vm, "senior mint must not change JR VM");
        assertEq(post.vmDr, pre.vmDr, "senior mint must not change vmDR");
        assertEq(post.trancheFingerprint, pre.trancheFingerprint, "senior mint must not change JR tranches");
    }

    function testNaturalJuniorVaultMintCompositionDelta() public {
        (JrComposition memory pre, JrComposition memory post) =
            _replayAndLog("junior_vault_flash_mint", JUNIOR_VAULT_MINT_TX, 51_777_393, 141);

        assertEq(post.totalSupply - pre.totalSupply, 72_081_351_896, "junior mint supply delta drift");
        assertEq(post.reserveValue - pre.reserveValue, 856_406, "junior mint reserve delta drift");
        assertEq(post.idleUnderlying - pre.idleUnderlying, 856_406, "junior mint idle delta drift");
        assertEq(post.vmDr, 991_639_223_764_435_075, "junior mint post vmDR drift");
        assertEq(post.trancheFingerprint, pre.trancheFingerprint, "junior mint must not change JR tranches");
    }

    function testNaturalJuniorVaultRedeemCompositionDelta() public {
        (JrComposition memory pre, JrComposition memory post) =
            _replayAndLog("junior_vault_flash_redeem", JUNIOR_VAULT_REDEEM_TX, 52_543_960, 64);

        assertEq(pre.totalSupply - post.totalSupply, 244_104_743_210, "junior redeem supply delta drift");
        assertEq(pre.reserveValue - post.reserveValue, 2_896_806, "junior redeem reserve delta drift");
        assertEq(pre.idleUnderlying - post.idleUnderlying, 2_896_806, "junior redeem idle delta drift");
        assertEq(post.vmDr, 999_558_697_998_811_684, "junior redeem post vmDR drift");
        assertEq(post.trancheFingerprint, pre.trancheFingerprint, "junior redeem must not change JR tranches");
    }

    function testNaturalJuniorSingleAssetRouterDepositCompositionDelta() public {
        (JrComposition memory pre, JrComposition memory post) =
            _replayAndLog("junior_single_asset_router_deposit", JUNIOR_SINGLE_ASSET_ROUTER_DEPOSIT_TX, 53_372_806, 52);

        assertEq(post.totalSupply - pre.totalSupply, 14_411_197_784, "router deposit supply delta drift");
        assertEq(post.reserveValue - pre.reserveValue, 166_464, "router deposit reserve delta drift");
        assertEq(post.idleUnderlying - pre.idleUnderlying, 166_464, "router deposit idle delta drift");
        assertEq(post.vmDr, 1_002_746_416_740_027_322, "router deposit post vmDR drift");
        assertEq(post.trancheFingerprint, pre.trancheFingerprint, "router deposit must not change JR tranches");
    }

    function testNaturalUsdPairRouterDualVaultDepositCompositionDelta() public {
        (JrComposition memory pre, JrComposition memory post) =
            _replayAndLog("usd_pair_router_dual_vault_deposit", USD_PAIR_ROUTER_DEPOSIT_TX, 52_951_098, 93);

        assertEq(post.totalSupply - pre.totalSupply, 3_991_757_196, "pair router supply delta drift");
        assertEq(post.reserveValue - pre.reserveValue, 46_799, "pair router reserve delta drift");
        assertEq(post.idleUnderlying - pre.idleUnderlying, 46_799, "pair router idle delta drift");
        assertEq(post.vmDr, 1_002_894_667_332_216_205, "pair router post vmDR drift");
        assertEq(post.trancheFingerprint, pre.trancheFingerprint, "pair router must not change JR tranches");
    }

    function _replayAndLog(string memory label, bytes32 txHash, uint256 expectedBlock, uint256 transactionIndex)
        private
        returns (JrComposition memory pre, JrComposition memory post)
    {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), txHash);
        _assertVersionLock();
        assertEq(block.number, expectedBlock, "archived transaction block drift");

        pre = _captureAndLog(string.concat(label, "_pre"));
        vm.transact(txHash);
        post = _captureAndLog(string.concat(label, "_post"));

        emit log_string(string.concat("TARGET_NATURAL_LIFECYCLE_DELTA ", label));
        emit log_named_bytes32("transaction hash", txHash);
        emit log_named_uint("transaction index", transactionIndex);
        emit log_named_int("JR supply delta", _signedDelta(post.totalSupply, pre.totalSupply));
        emit log_named_int("JR reserve value delta", _signedDelta(post.reserveValue, pre.reserveValue));
        emit log_named_int("JR idle underlying delta", _signedDelta(post.idleUnderlying, pre.idleUnderlying));
        emit log_named_int("JR VM delta", _signedDelta(post.vm, pre.vm));
        emit log_named_int("subDR delta", _signedDelta(post.subDr, pre.subDr));
        emit log_named_int("vmDR delta", _signedDelta(post.vmDr, pre.vmDr));
        emit log_named_bytes32("pre tranche fingerprint", pre.trancheFingerprint);
        emit log_named_bytes32("post tranche fingerprint", post.trancheFingerprint);
    }

    function _captureAndLog(string memory label) private returns (JrComposition memory snapshot) {
        (
            ITargetNaturalLifecycleController.SystemState memory state,
            ITargetNaturalLifecycleController.ReserveData memory srRd,
            ITargetNaturalLifecycleController.ReserveData memory jrRd
        ) = controller.systemReserveState();
        (uint256 subDr, uint256 vmDr) = controller.systemDeviations();

        uint256 derivedSrValue = srRd.underlyingBal;
        for (uint256 i; i < srRd.trancheData.length; ++i) {
            derivedSrValue += srRd.trancheData[i].value;
        }

        uint256 derivedJrValue = jrRd.underlyingBal;
        uint256 weightedVmNumerator = jrRd.underlyingBal * WAD;
        bytes32 trancheFingerprint;
        emit log_string(string.concat("TARGET_NATURAL_LIFECYCLE_CHECKPOINT ", label));
        emit log_named_uint("block number", block.number);
        emit log_named_uint("block timestamp", block.timestamp);
        emit log_named_uint("subDR", subDr);
        emit log_named_uint("vmDR", vmDr);
        emit log_named_uint("JR supply", state.perpJr.totalSupply);
        emit log_named_uint("JR reserve value", state.perpJr.reserveValue);
        emit log_named_uint("JR VM", state.perpJr.vm);
        emit log_named_uint("JR idle underlying", jrRd.underlyingBal);
        emit log_named_uint("JR tranche count", jrRd.trancheData.length);

        for (uint256 i; i < jrRd.trancheData.length; ++i) {
            ITargetNaturalLifecycleController.ReserveTrancheData memory item = jrRd.trancheData[i];
            uint256 weightedContribution = item.value * item.data.volatilityMultiplier;
            derivedJrValue += item.value;
            weightedVmNumerator += weightedContribution;
            trancheFingerprint = keccak256(
                abi.encode(
                    trancheFingerprint,
                    item.data.tranche,
                    item.balance,
                    item.value,
                    item.data.volatilityMultiplier,
                    item.data.underlyingOpenPrice
                )
            );

            string memory prefix = string.concat("JR tranche ", vm.toString(i), " ");
            emit log_named_address(string.concat(prefix, "token"), item.data.tranche);
            emit log_named_uint(string.concat(prefix, "balance"), item.balance);
            emit log_named_uint(string.concat(prefix, "value"), item.value);
            emit log_named_uint(string.concat(prefix, "VM"), item.data.volatilityMultiplier);
            emit log_named_uint(string.concat(prefix, "weighted contribution"), weightedContribution);
        }

        uint256 derivedJrVm = derivedJrValue == 0 ? 0 : weightedVmNumerator / derivedJrValue;
        (uint256 derivedSubDr, uint256 derivedVmDr) =
            controller.computeDRs(state, controller.targetSystemRatio(), controller.targetPerpJrVM());
        assertEq(derivedSrValue, state.perpSr.reserveValue, "target SR reserve value formula drift");
        assertEq(derivedJrValue, state.perpJr.reserveValue, "target JR reserve value formula drift");
        assertEq(derivedJrVm, state.perpJr.vm, "target JR weighted VM formula drift");
        assertEq(derivedSubDr, subDr, "target subDR formula drift");
        assertEq(derivedVmDr, vmDr, "target vmDR formula drift");

        snapshot = JrComposition({
            totalSupply: state.perpJr.totalSupply,
            reserveValue: state.perpJr.reserveValue,
            vm: state.perpJr.vm,
            idleUnderlying: jrRd.underlyingBal,
            trancheCount: jrRd.trancheData.length,
            weightedVmNumerator: weightedVmNumerator,
            subDr: subDr,
            vmDr: vmDr,
            trancheFingerprint: trancheFingerprint
        });
    }

    function _assertVersionLock() private view {
        assertEq(block.chainid, CHAIN_ID);
        assertEq(TARGET_CONTROLLER.codehash, TARGET_CONTROLLER_PROXY_CODEHASH);
        assertEq(TARGET_CONTROLLER_IMPL.codehash, TARGET_CONTROLLER_IMPL_CODEHASH);
    }

    function _signedDelta(uint256 post, uint256 pre) private pure returns (int256) {
        if (post >= pre) return int256(post - pre);
        return -int256(pre - post);
    }
}
