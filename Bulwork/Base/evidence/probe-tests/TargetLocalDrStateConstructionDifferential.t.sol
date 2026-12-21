// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

interface ITargetDrStateController {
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

/// @notice TARGET-CONFIRMED bounded public-state evidence. This probe only reads public Base state
/// from local Foundry forks. It never signs, broadcasts, calls deal/store, or changes target storage.
contract TargetLocalDrStateConstructionDifferentialTest is Test {
    uint256 private constant WAD = 1e18;
    uint256 private constant CHAIN_ID = 8453;

    address private constant TARGET_CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant TARGET_CONTROLLER_IMPL = 0x16e324BAe2098317477129a5E71f770bFf51f02a;
    bytes32 private constant TARGET_CONTROLLER_PROXY_CODEHASH =
        0x2439ee0ade6a1d06e3704a98bcd13ba2efd1426e8bf25d3456caa16f741f2e2e;
    bytes32 private constant TARGET_CONTROLLER_IMPL_CODEHASH =
        0xc18d3bcb6fb9e0f54b93f7d431901e13ee879a86502da786841e2f12d9606e31;
    bytes32 private constant NATURAL_SR_EXIT_TX = 0x69303607f150b7ccd9e3137a1e621cc18437405f7788dfc35dc122537148be44;

    ITargetDrStateController private constant controller = ITargetDrStateController(TARGET_CONTROLLER);

    function testTargetBoundedJrVmComposition() public {
        uint256[4] memory blocks = [uint256(52_250_000), 53_243_583, 54_990_962, 57_015_384];
        string memory rpcUrl = vm.envString("BASE_RPC_URL");
        for (uint256 i; i < blocks.length; ++i) {
            vm.createSelectFork(rpcUrl, blocks[i]);
            _assertVersionLock();
            _assertAndLogTargetCheckpoint(string.concat("block_", vm.toString(blocks[i])));
        }
    }

    function testTargetNaturalSrExitPrestateJrVmComposition() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), NATURAL_SR_EXIT_TX);
        _assertVersionLock();
        _assertAndLogTargetCheckpoint("natural_sr_exit_tx_prestate");
    }

    function _assertVersionLock() private view {
        assertEq(block.chainid, CHAIN_ID);
        assertEq(TARGET_CONTROLLER.codehash, TARGET_CONTROLLER_PROXY_CODEHASH);
        assertEq(TARGET_CONTROLLER_IMPL.codehash, TARGET_CONTROLLER_IMPL_CODEHASH);
    }

    function _assertAndLogTargetCheckpoint(string memory label) private {
        (
            ITargetDrStateController.SystemState memory state,
            ITargetDrStateController.ReserveData memory srRd,
            ITargetDrStateController.ReserveData memory jrRd
        ) = controller.systemReserveState();
        (uint256 subDr, uint256 vmDr) = controller.systemDeviations();

        uint256 derivedSrValue = srRd.underlyingBal;
        for (uint256 i; i < srRd.trancheData.length; ++i) {
            derivedSrValue += srRd.trancheData[i].value;
        }

        uint256 derivedJrValue = jrRd.underlyingBal;
        uint256 jrWeightedVmNumerator = jrRd.underlyingBal * WAD;
        emit log_string(string.concat("TARGET_DR_CHECKPOINT ", label));
        emit log_named_uint("block number", block.number);
        emit log_named_uint("block timestamp", block.timestamp);
        emit log_named_uint("subDR", subDr);
        emit log_named_uint("vmDR", vmDr);
        emit log_named_uint("SR reserve value", state.perpSr.reserveValue);
        emit log_named_uint("SR VM", state.perpSr.vm);
        emit log_named_uint("JR reserve value", state.perpJr.reserveValue);
        emit log_named_uint("JR VM", state.perpJr.vm);
        emit log_named_uint("JR idle underlying", jrRd.underlyingBal);
        emit log_named_uint("JR tranche count", jrRd.trancheData.length);

        for (uint256 i; i < jrRd.trancheData.length; ++i) {
            ITargetDrStateController.ReserveTrancheData memory item = jrRd.trancheData[i];
            uint256 weightedContribution = item.value * item.data.volatilityMultiplier;
            derivedJrValue += item.value;
            jrWeightedVmNumerator += weightedContribution;

            string memory prefix = string.concat("JR tranche ", vm.toString(i), " ");
            emit log_named_address(string.concat(prefix, "token"), item.data.tranche);
            emit log_named_uint(string.concat(prefix, "balance"), item.balance);
            emit log_named_uint(string.concat(prefix, "value"), item.value);
            emit log_named_uint(string.concat(prefix, "value ratio"), item.data.valueRatio);
            emit log_named_uint(string.concat(prefix, "VM"), item.data.volatilityMultiplier);
            emit log_named_uint(string.concat(prefix, "weighted contribution"), weightedContribution);
            emit log_named_uint(string.concat(prefix, "open price"), item.data.underlyingOpenPrice);
            emit log_named_uint(string.concat(prefix, "seconds to maturity"), item.data.secondsToMaturity);
        }

        uint256 derivedJrVm = derivedJrValue == 0 ? 0 : jrWeightedVmNumerator / derivedJrValue;
        (uint256 derivedSubDr, uint256 derivedVmDr) =
            controller.computeDRs(state, controller.targetSystemRatio(), controller.targetPerpJrVM());

        emit log_named_uint("JR weighted VM numerator", jrWeightedVmNumerator);
        emit log_named_uint("target system ratio", controller.targetSystemRatio());
        emit log_named_uint("target JR VM", controller.targetPerpJrVM());
        assertEq(derivedSrValue, state.perpSr.reserveValue, "target SR reserve value formula drift");
        assertEq(derivedJrValue, state.perpJr.reserveValue, "target JR reserve value formula drift");
        assertEq(derivedJrVm, state.perpJr.vm, "target JR weighted VM formula drift");
        assertEq(derivedSubDr, subDr, "target subDR formula drift");
        assertEq(derivedVmDr, vmDr, "target vmDR formula drift");
    }
}
