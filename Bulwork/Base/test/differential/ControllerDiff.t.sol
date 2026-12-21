// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";
import {StdStorage, stdStorage} from "forge-std/StdStorage.sol";
import {FeePolicy} from "../../src/policy/FeePolicy.sol";
import {PerpBalancer} from "../../src/policy/PerpBalancer.sol";
import {IBondIssuerController, PerpController} from "../../src/controller/PerpController.sol";
import {PerpToken} from "../../src/perp/PerpToken.sol";
import {IPerpToken} from "../../src/interfaces/IPerpToken.sol";
import {DiffBase} from "./DiffBase.sol";
import {DiffFeePolicy} from "./DiffFeePolicy.sol";

interface IDiffControllerOracle {
    function FEED() external view returns (address);
}

contract ControllerDiffTest is DiffBase {
    using stdStorage for StdStorage;

    address private constant TARGET_CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant MIRROR_HOLDER = address(0xA11CE);
    address private constant USER = address(0xBEEF);

    struct NormalizedEvent {
        string emitterRole;
        address emitter;
        string eventName;
        bytes32[] topics;
        bytes data;
    }

    struct Observation {
        bool success;
        bytes returnData;
        int256[] userDeltas;
        int256 srSupplyDelta;
        int256 jrSupplyDelta;
        bytes reservesAfter;
        uint256[] collectedFees;
        uint256[] protocolFees;
        bytes32 logsHash;
        NormalizedEvent[] events;
    }

    PerpController private target;
    PerpController private local;
    PerpToken private localSr;
    PerpToken private localJr;
    address private targetSr;
    address private targetJr;
    address private underlying;
    address private targetOwner;
    address private targetKeeper;
    address private targetManager;
    StdStorage private _slots;

    function setUp() public override {
        super.setUp();
        if (!forkReady) return;
        _deployMirror();
        _copyReserveState();
        _copyControllerBalances();
        _copyLastRebalance();
        _assertSeeded();
    }

    function testFuzz_ControllerOperations(uint32 amountSeed, uint16 shareSeed) public {
        _requireFork();
        _resetDiffResults();
        uint256 amount = uint256(amountSeed) % 1_000_000 + 1;
        uint256 sharePart = uint256(shareSeed) % 1_000 + 1;
        _prepareUnderlying(amount * 8 + 2_000_000_000);

        _run("flashMint2_sr", abi.encodeCall(PerpController.flashMint2, (amount, 0, 0, 0)));
        _run("flashMint2_jr", abi.encodeCall(PerpController.flashMint2, (0, amount, 0, 0)));
        _run("flashMint2_both", abi.encodeCall(PerpController.flashMint2, (amount, amount, 0, 0)));

        uint256 srRedeem = _shareAmount(targetSr, sharePart);
        uint256 jrRedeem = _shareAmount(targetJr, sharePart);
        _preparePerpShares(srRedeem, jrRedeem);
        _run("flashRedeem2_sr", abi.encodeCall(PerpController.flashRedeem2, (srRedeem, 0, 0)));
        _run("flashRedeem2_jr", abi.encodeCall(PerpController.flashRedeem2, (0, jrRedeem, 0)));
        _run("flashRedeem2_both", abi.encodeCall(PerpController.flashRedeem2, (srRedeem, jrRedeem, 0)));
        _run("redeem2", abi.encodeCall(PerpController.redeem2, (srRedeem, jrRedeem, 0)));

        _runMint2(amount);
        _runValueCapBoundary();
        _runRebalance();
        _runPausedOperations();
        _assertNoDiffMismatches();
    }

    function testSourceReviewZeroAmountGuardsMatchTarget() public {
        _requireFork();
        _resetDiffResults();
        _setUserOpsPaused(false);

        _run("zero_flash_mint", abi.encodeCall(PerpController.flashMint2, (0, 0, 0, 0)));
        _run("zero_flash_redeem", abi.encodeCall(PerpController.flashRedeem2, (0, 0, 0)));
        _run(
            "zero_mint",
            abi.encodeCall(
                PerpController.mint2,
                (PerpController.TokenAmount(address(0), 0), PerpController.TokenAmount(address(0), 0), 0, 0)
            )
        );
        _run("zero_redeem", abi.encodeCall(PerpController.redeem2, (0, 0, 0)));

        _setUserOpsPaused(true);
        _runWithoutSeedCheck("paused_zero_flash_mint", abi.encodeCall(PerpController.flashMint2, (0, 0, 0, 0)));
        _runWithoutSeedCheck("paused_zero_flash_redeem", abi.encodeCall(PerpController.flashRedeem2, (0, 0, 0)));
        _runWithoutSeedCheck(
            "paused_zero_mint",
            abi.encodeCall(
                PerpController.mint2,
                (PerpController.TokenAmount(address(0), 0), PerpController.TokenAmount(address(0), 0), 0, 0)
            )
        );
        _runWithoutSeedCheck("paused_zero_redeem", abi.encodeCall(PerpController.redeem2, (0, 0, 0)));
        _assertNoDiffMismatches();
    }

    function testSourceReviewOracleFailurePriorityMatchesTarget() public {
        _requireFork();
        _resetDiffResults();
        _setUserOpsPaused(false);
        _setSystemOpsPaused(false);
        _mockOracleFailure();

        _runCallOnly("oracle_flash_mint", abi.encodeCall(PerpController.flashMint2, (1, 0, 0, 0)));
        _runCallOnly("oracle_flash_redeem", abi.encodeCall(PerpController.flashRedeem2, (1, 0, 0)));
        PerpController.BondInfo memory latest = target.latestBondInfo();
        _runCallOnly(
            "oracle_mint2",
            abi.encodeCall(
                PerpController.mint2,
                (PerpController.TokenAmount(latest.srTranche, 1), PerpController.TokenAmount(latest.jrTranche, 0), 0, 0)
            )
        );
        _runCallOnly("oracle_redeem2", abi.encodeCall(PerpController.redeem2, (1, 0, 0)));
        _runCallOnly("oracle_rebalance", abi.encodeCall(PerpController.rebalance, ()));
        _runCallOnly("oracle_upkeep", abi.encodeCall(PerpController.upkeep, ()));
        _runCallOnly("oracle_rollover", abi.encodeCall(PerpController.rollover, ()));

        _runCallOnly("oracle_zero_flash_mint", abi.encodeCall(PerpController.flashMint2, (0, 0, 0, 0)));
        _runCallOnly(
            "oracle_zero_mint2",
            abi.encodeCall(
                PerpController.mint2,
                (PerpController.TokenAmount(address(0), 0), PerpController.TokenAmount(address(0), 0), 0, 0)
            )
        );

        uint64 lastRebalance = target.lastRebalanceTimestampSec();
        uint32 rebalanceFreq = target.rebalanceFreqSec();
        uint32 rebalanceOffset = target.rebalanceWindowOffsetSec();
        vm.warp(uint256(lastRebalance) + rebalanceFreq);
        _runCallOnly("oracle_rebalance_ready", abi.encodeCall(PerpController.rebalance, ()));

        vm.startPrank(targetOwner);
        target.updateRebalanceWindow(rebalanceFreq, rebalanceOffset, 3_600);
        local.updateRebalanceWindow(rebalanceFreq, rebalanceOffset, 3_600);
        vm.stopPrank();
        vm.warp(uint256(lastRebalance) + rebalanceFreq + 3_600);
        _runCallOnly("oracle_rebalance_out_of_window", abi.encodeCall(PerpController.rebalance, ()));

        _setUserOpsPaused(true);
        _runCallOnly("oracle_paused_flash_mint", abi.encodeCall(PerpController.flashMint2, (1, 0, 0, 0)));
        _setSystemOpsPaused(true);
        _runCallOnly("oracle_paused_rebalance", abi.encodeCall(PerpController.rebalance, ()));
        _runCallOnly("oracle_paused_upkeep", abi.encodeCall(PerpController.upkeep, ()));
        _runCallOnly("oracle_paused_rollover", abi.encodeCall(PerpController.rollover, ()));
        _assertNoDiffMismatches();
    }

    function testSourceReviewMint2ValidatesInactiveTokenAddress() public {
        _requireFork();
        _resetDiffResults();
        _setUserOpsPaused(false);
        PerpController.BondInfo memory latest = target.latestBondInfo();
        deal(latest.srTranche, USER, 1, false);
        deal(latest.jrTranche, USER, 1, false);
        vm.startPrank(USER);
        IERC20(latest.srTranche).approve(address(target), type(uint256).max);
        IERC20(latest.srTranche).approve(address(local), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(target), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(local), type(uint256).max);
        vm.stopPrank();

        _run(
            "mint_sr_invalid_inactive_jr_token",
            abi.encodeCall(
                PerpController.mint2,
                (PerpController.TokenAmount(latest.srTranche, 1), PerpController.TokenAmount(address(0), 0), 0, 0)
            )
        );
        _run(
            "mint_jr_invalid_inactive_sr_token",
            abi.encodeCall(
                PerpController.mint2,
                (PerpController.TokenAmount(address(0), 0), PerpController.TokenAmount(latest.jrTranche, 1), 0, 0)
            )
        );
        _assertNoDiffMismatches();
    }

    function testSourceReviewMint2SlippagePrecedesValueCap() public {
        _requireFork();
        _resetDiffResults();
        _setUserOpsPaused(false);
        PerpController.BondInfo memory latest = target.latestBondInfo();
        uint256 trancheAmount = 1_000_000;
        deal(latest.srTranche, USER, trancheAmount, false);
        deal(latest.jrTranche, USER, trancheAmount, false);
        vm.startPrank(USER);
        IERC20(latest.srTranche).approve(address(target), type(uint256).max);
        IERC20(latest.srTranche).approve(address(local), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(target), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(local), type(uint256).max);
        vm.stopPrank();

        (PerpController.SystemState memory state,,) = target.systemReserveState();
        uint256 exactCurrentValue = state.perpSr.reserveValue + state.perpJr.reserveValue;
        vm.startPrank(targetKeeper);
        target.updateValueCap(exactCurrentValue);
        local.updateValueCap(exactCurrentValue);
        vm.stopPrank();

        _run(
            "mint_slippage_before_cap",
            abi.encodeCall(
                PerpController.mint2,
                (
                    PerpController.TokenAmount(latest.srTranche, trancheAmount),
                    PerpController.TokenAmount(latest.jrTranche, trancheAmount),
                    type(uint256).max,
                    type(uint256).max
                )
            )
        );
        _assertNoDiffMismatches();
    }

    function testSourceReviewFlashRedeemOutputOrderingAndSlippage() public {
        _requireFork();
        _resetDiffResults();
        _setUserOpsPaused(false);
        (PerpController.SystemState memory state,,) = target.systemReserveState();
        uint256 desiredGross = target.availPerpJrLiquidity() + 1;
        uint256 jrShares = Math.ceilDiv(desiredGross * state.perpJr.totalSupply, state.perpJr.reserveValue);
        while (jrShares * state.perpJr.reserveValue / state.perpJr.totalSupply < desiredGross) ++jrShares;
        uint256 srShares = Math.ceilDiv(jrShares * state.perpSr.totalSupply, state.perpJr.totalSupply);
        deal(targetSr, USER, srShares, false);
        deal(address(localSr), USER, srShares, false);
        deal(targetJr, USER, jrShares, false);
        deal(address(localJr), USER, jrShares, false);

        _run(
            "flash_redeem_output_before_slippage",
            abi.encodeCall(PerpController.flashRedeem2, (srShares, jrShares, type(uint256).max))
        );
        _assertNoDiffMismatches();
    }

    function testSourceReviewPerpReturnDataMatchesTarget() public {
        _requireFork();
        _resetDiffResults();
        PerpController.BondInfo memory latest = target.latestBondInfo();

        vm.prank(address(target));
        (bool targetSuccess, bytes memory targetReturn) =
            targetSr.call(abi.encodeWithSignature("registerTranche(address)", latest.srTranche));
        vm.prank(address(local));
        (bool localSuccess, bytes memory localReturn) =
            address(localSr).call(abi.encodeWithSignature("registerTranche(address)", latest.srTranche));
        _recordResult(
            "perp_register_duplicate_return",
            abi.encodeWithSignature("registerTranche(address)", latest.srTranche),
            Obs(targetSuccess, targetReturn),
            Obs(localSuccess, localReturn),
            false
        );

        vm.prank(address(target));
        (targetSuccess, targetReturn) = targetSr.call(abi.encodeWithSignature("logBalance(address)", underlying));
        vm.prank(address(local));
        (localSuccess, localReturn) = address(localSr).call(abi.encodeWithSignature("logBalance(address)", underlying));
        _recordResult(
            "perp_log_balance_return",
            abi.encodeWithSignature("logBalance(address)", underlying),
            Obs(targetSuccess, targetReturn),
            Obs(localSuccess, localReturn),
            false
        );

        _compareCall(
            "perp_max_tranche_count_return",
            targetSr,
            address(localSr),
            abi.encodeWithSignature("maxTrancheCount()"),
            false
        );
        _assertNoDiffMismatches();
    }

    function testMint2FeePercentagesUsePostState() public {
        _requireFork();
        _assertMint2FeePolicyInputs(2, 2);
        _assertMint2FeePolicyInputs(2, 0);
        _assertMint2FeePolicyInputs(0, 2);
    }

    function testFlashRedeem2FeeRoundingMatchesTarget() public {
        _requireFork();
        uint256 srAmount = _shareAmount(targetSr, 667);
        _preparePerpShares(srAmount, 0);
        uint256 snapshot = vm.snapshotState();
        (PerpController.SystemState memory targetPreState,,) = target.systemReserveState();
        vm.prank(USER);
        (uint256 targetUnderlyingOut, PerpController.FeePerc memory targetSrFee,) = target.flashRedeem2(srAmount, 0, 0);
        (PerpController.SystemState memory targetPostState,,) = target.systemReserveState();
        (uint256 targetSubPre, uint256 targetVmPre) =
            target.computeDRs(targetPreState, target.targetSystemRatio(), target.targetPerpJrVM());
        (uint256 targetSubPost, uint256 targetVmPost) =
            target.computeDRs(targetPostState, target.targetSystemRatio(), target.targetPerpJrVM());
        emit log_named_uint("fee_rounding_probe.sr_amount", srAmount);
        emit log_named_uint("fee_rounding_probe.target_sub_pre", targetSubPre);
        emit log_named_uint("fee_rounding_probe.target_sub_post", targetSubPost);
        emit log_named_uint("fee_rounding_probe.target_vm_pre", targetVmPre);
        emit log_named_uint("fee_rounding_probe.target_vm_post", targetVmPost);
        emit log_named_uint("fee_rounding_probe.target_fee", targetSrFee.totalFeePerc);
        require(vm.revertToState(snapshot), "target flash redeem fee probe snapshot restore failed");

        (PerpController.SystemState memory localPreState,,) = local.systemReserveState();
        vm.prank(USER);
        (uint256 localUnderlyingOut, PerpController.FeePerc memory localSrFee,) = local.flashRedeem2(srAmount, 0, 0);
        (PerpController.SystemState memory localPostState,,) = local.systemReserveState();
        (uint256 localSubPre, uint256 localVmPre) =
            local.computeDRs(localPreState, local.targetSystemRatio(), local.targetPerpJrVM());
        (uint256 localSubPost, uint256 localVmPost) =
            local.computeDRs(localPostState, local.targetSystemRatio(), local.targetPerpJrVM());
        emit log_named_uint("fee_rounding_probe.local_sub_pre", localSubPre);
        emit log_named_uint("fee_rounding_probe.local_sub_post", localSubPost);
        emit log_named_uint("fee_rounding_probe.local_vm_pre", localVmPre);
        emit log_named_uint("fee_rounding_probe.local_vm_post", localVmPost);
        emit log_named_uint("fee_rounding_probe.local_fee", localSrFee.totalFeePerc);
        assertEq(localSubPre, targetSubPre, "flash redeem subDR pre");
        assertEq(localSubPost, targetSubPost, "flash redeem subDR post");
        assertEq(localVmPre, targetVmPre, "flash redeem vmDR pre");
        assertEq(localVmPost, targetVmPost, "flash redeem vmDR post");
        assertEq(localUnderlyingOut, targetUnderlyingOut, "flash redeem underlying output");
        assertEq(localSrFee.totalFeePerc, targetSrFee.totalFeePerc, "flash redeem fee percentage");
        require(vm.revertToState(snapshot), "local flash redeem fee probe snapshot restore failed");
    }

    function _assertMint2FeePolicyInputs(uint256 srAmount, uint256 jrAmount) private {
        uint256 snapshot = vm.snapshotState();
        PerpController.BondInfo memory latest = target.latestBondInfo();
        deal(latest.srTranche, USER, srAmount, true);
        deal(latest.jrTranche, USER, jrAmount, true);
        vm.startPrank(USER);
        IERC20(latest.srTranche).approve(address(target), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(target), type(uint256).max);
        (PerpController.SystemState memory preState,,) = target.systemReserveState();
        (,, PerpController.FeePerc memory targetSrFee, PerpController.FeePerc memory targetJrFee) = target.mint2(
            PerpController.TokenAmount(latest.srTranche, srAmount),
            PerpController.TokenAmount(latest.jrTranche, jrAmount),
            0,
            0
        );
        vm.stopPrank();

        (PerpController.SystemState memory postState,,) = target.systemReserveState();
        emit log_named_uint("mint2_fee_probe.sr_amount", srAmount);
        emit log_named_uint("mint2_fee_probe.jr_amount", jrAmount);
        emit log_named_uint("mint2_fee_probe.target_sr_fee", targetSrFee.totalFeePerc);
        emit log_named_uint("mint2_fee_probe.target_jr_fee", targetJrFee.totalFeePerc);
        _logMint2State("target_pre", preState);
        _logMint2State("target_post", postState);
        (uint256 subPre, uint256 vmPre) =
            target.computeDRs(preState, target.targetSystemRatio(), target.targetPerpJrVM());
        (uint256 subPost, uint256 vmPost) =
            target.computeDRs(postState, target.targetSystemRatio(), target.targetPerpJrVM());
        uint256 targetDirectFee = _logMint2DirectFees("target", target.feePolicy(), subPre, subPost, vmPre, vmPost);
        require(targetSrFee.totalFeePerc == targetDirectFee || srAmount == 0, "target SR fee input mismatch");
        require(targetJrFee.totalFeePerc == targetDirectFee || jrAmount == 0, "target JR fee input mismatch");
        require(targetSrFee.totalFeePerc == 0 || srAmount != 0, "target SR fee for empty leg");
        require(targetJrFee.totalFeePerc == 0 || jrAmount != 0, "target JR fee for empty leg");
        require(vm.revertToState(snapshot), "target mint2 fee probe snapshot restore failed");

        deal(latest.srTranche, USER, srAmount, true);
        deal(latest.jrTranche, USER, jrAmount, true);
        vm.startPrank(USER);
        IERC20(latest.srTranche).approve(address(local), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(local), type(uint256).max);
        (preState,,) = local.systemReserveState();
        (,, PerpController.FeePerc memory localSrFee, PerpController.FeePerc memory localJrFee) = local.mint2(
            PerpController.TokenAmount(latest.srTranche, srAmount),
            PerpController.TokenAmount(latest.jrTranche, jrAmount),
            0,
            0
        );
        vm.stopPrank();

        (postState,,) = local.systemReserveState();
        emit log_named_uint("mint2_fee_probe.local_sr_fee", localSrFee.totalFeePerc);
        emit log_named_uint("mint2_fee_probe.local_jr_fee", localJrFee.totalFeePerc);
        _logMint2State("local_pre", preState);
        _logMint2State("local_post", postState);
        (subPre, vmPre) = local.computeDRs(preState, local.targetSystemRatio(), local.targetPerpJrVM());
        (subPost, vmPost) = local.computeDRs(postState, local.targetSystemRatio(), local.targetPerpJrVM());
        uint256 localDirectFee = _logMint2DirectFees("local", local.feePolicy(), subPre, subPost, vmPre, vmPost);
        require(localSrFee.totalFeePerc == targetSrFee.totalFeePerc, "local SR fee differs from target");
        require(localJrFee.totalFeePerc == targetJrFee.totalFeePerc, "local JR fee differs from target");
        require(localDirectFee == targetDirectFee, "local post-state FeePolicy result differs from target");
        require(vm.revertToState(snapshot), "local mint2 fee probe snapshot restore failed");
    }

    function _logMint2State(string memory label, PerpController.SystemState memory state) private {
        emit log_named_uint(string.concat("mint2_fee_probe.", label, ".sr_supply"), state.perpSr.totalSupply);
        emit log_named_uint(string.concat("mint2_fee_probe.", label, ".jr_supply"), state.perpJr.totalSupply);
        emit log_named_uint(string.concat("mint2_fee_probe.", label, ".sr_value"), state.perpSr.reserveValue);
        emit log_named_uint(string.concat("mint2_fee_probe.", label, ".jr_value"), state.perpJr.reserveValue);
        emit log_named_uint(string.concat("mint2_fee_probe.", label, ".jr_vm"), state.perpJr.vm);
    }

    function _logMint2DirectFees(
        string memory label,
        address policy,
        uint256 subPre,
        uint256 subPost,
        uint256 vmPre,
        uint256 vmPost
    ) private returns (uint256 feePerc) {
        return _logDirectOpFee(label, policy, false, false, subPre, subPost, vmPre, vmPost);
    }

    function _logDirectOpFee(
        string memory label,
        address policy,
        bool isSr,
        bool isFlash,
        uint256 subPre,
        uint256 subPost,
        uint256 vmPre,
        uint256 vmPost
    ) private returns (uint256 feePerc) {
        FeePolicy.OpFeeInput memory input = FeePolicy.OpFeeInput({
            isPerpSrOp: isSr,
            isFlashOp: isFlash,
            systemDeviation: FeePolicy.OpSystemChange(subPre, subPost, vmPre, vmPost)
        });
        FeePolicy.OpFees memory fees = FeePolicy(policy).computeOpFees(input);
        emit log_named_uint(string.concat("mint2_fee_probe.", label, ".direct_fee"), fees.totalFeePerc);
        return fees.totalFeePerc;
    }

    function testTargetLazyRolloverInsufficientBoundary() public {
        _requireFork();
        _prepareUnderlying(500_000_000);
        (bool lowSuccess, bytes4 lowSelector) = _probeTargetFlashMint(250_000_000, 0);
        (bool highSuccess, bytes4 highSelector) = _probeTargetFlashMint(500_000_000, 0);
        require(!lowSuccess && lowSelector == PerpController.OpDisabled.selector, "non-rollover failure bracket");
        require(
            !highSuccess && highSelector == PerpController.InsufficientRollover.selector, "rollover failure bracket"
        );

        uint256 low = 250_000_000;
        uint256 high = 500_000_000;
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            (bool success, bytes4 selector) = _probeTargetFlashMint(mid, 0);
            if (!success && selector == PerpController.InsufficientRollover.selector) {
                high = mid;
            } else {
                low = mid;
            }
        }
        (bool belowSuccess, bytes4 belowSelector) = _probeTargetFlashMint(low, 0);
        (bool firstFailureSuccess, bytes4 firstFailureSelector) = _probeTargetFlashMint(high, 0);
        require(!firstFailureSuccess && firstFailureSelector == PerpController.InsufficientRollover.selector);
        require(belowSuccess || belowSelector != PerpController.InsufficientRollover.selector);
        emit log_named_uint("sr_probe.largest_non_insufficient", low);
        emit log_string(string.concat("sr_probe.largest_non_insufficient_selector=", vm.toString(belowSelector)));
        emit log_named_uint("sr_probe.first_insufficient_rollover", high);
        emit log_named_uint("sr_probe.cleanup_threshold", target.minCleanupVal());
        emit log_named_uint("sr_probe.value_cap", target.valueCap());
        emit log_named_uint("sr_probe.initial_underlying", IERC20(underlying).balanceOf(targetSr));
        _logRolloverPlannerOutputs(low);
        _logRolloverPlannerOutputs(high);
        _logRolloverPlannerOutputs(500_000_000);
        (bool lazySuccess,, uint256 srUnderlyingAfter) = _probeTargetFlashMintWithSrBalance(10_000_000, 0);
        require(lazySuccess, "SR rollover-success vector");
        emit log_named_uint("sr_probe.successful_rollover_input", 10_000_000);
        emit log_named_uint("sr_probe.successful_rollover_sr_underlying_after", srUnderlyingAfter);
        emit log_string("sr_probe.successful_rollover_result=success");
    }

    function _deployMirror() private {
        target = PerpController(TARGET_CONTROLLER);
        targetSr = target.perpSr();
        targetJr = target.perpJr();
        underlying = target.underlying();
        targetOwner = target.owner();
        targetKeeper = target.keeper();
        targetManager = IBondIssuerController(target.issuer()).bondsManager();

        FeePolicy targetPolicy = FeePolicy(target.feePolicy());
        FeePolicy policyImplementation = new FeePolicy();
        vm.prank(targetOwner);
        ERC1967Proxy policyProxy = new ERC1967Proxy(address(policyImplementation), abi.encodeCall(FeePolicy.init, ()));
        FeePolicy localPolicy = FeePolicy(address(policyProxy));
        vm.startPrank(targetOwner);
        localPolicy.updateFeeParams(
            DiffFeePolicy.readFees(targetPolicy, true), DiffFeePolicy.readFees(targetPolicy, false)
        );
        localPolicy.updateAumFeePerc(targetPolicy.perpSrAUMFeePerc(), targetPolicy.perpJrAUMFeePerc());
        localPolicy.updateProtocolFeeConfig(targetPolicy.protocolMaxOpFeePerc(), targetPolicy.protocolFeeCollector());
        localPolicy.updateRebalanceParams(
            DiffFeePolicy.readDebasement(targetPolicy, true), DiffFeePolicy.readDebasement(targetPolicy, false)
        );
        vm.stopPrank();

        localSr = new PerpToken("Mirror SR", "mSR", underlying, targetManager, address(0), false, targetOwner);
        localJr = new PerpToken("Mirror JR", "mJR", underlying, targetManager, address(0), true, targetOwner);
        PerpController implementation = new PerpController();
        vm.prank(targetOwner);
        ERC1967Proxy controllerProxy = new ERC1967Proxy(
            address(implementation),
            abi.encodeCall(PerpController.init, (underlying, address(localSr), address(localJr)))
        );
        local = PerpController(address(controllerProxy));

        vm.startPrank(targetOwner);
        localSr.updateController(address(local));
        localJr.updateController(address(local));
        local.updateFeePolicy(address(localPolicy));
        local.updatePerpBalancer(address(new PerpBalancer()));
        local.updateIssuer(target.issuer());
        _copyLatestBondInfo();
        local.setUnderlyingOracle();
        local.updateKeeper(targetKeeper);
        local.updateDRTargets(target.targetSystemRatio(), target.targetPerpJrVM());
        local.updateLiquidityThresholds(target.perpJrReservedUnderlyingAmt(), target.perpJrReservedUnderlyingPerc());
        local.updateMinCleanupVal(target.minCleanupVal());
        local.updateRolloverEligibility(target.minMaturitySec());
        local.updateRebalanceWindow(
            target.rebalanceFreqSec(), target.rebalanceWindowOffsetSec(), target.rebalanceWindowLengthSec()
        );
        vm.stopPrank();
        assertEq(local.underlyingOracle(), target.underlyingOracle(), "underlyingOracle");
        assertEq(local.targetSystemRatio(), target.targetSystemRatio(), "targetSystemRatio");
        assertEq(local.targetPerpJrVM(), target.targetPerpJrVM(), "targetPerpJrVM");
        assertEq(local.minMaturitySec(), target.minMaturitySec(), "minMaturitySec");
        assertEq(local.minCleanupVal(), target.minCleanupVal(), "minCleanupVal");
        assertEq(local.perpJrReservedUnderlyingAmt(), target.perpJrReservedUnderlyingAmt(), "reserved amount");
        assertEq(local.perpJrReservedUnderlyingPerc(), target.perpJrReservedUnderlyingPerc(), "reserved percentage");
        assertEq(local.valueCap(), target.valueCap(), "valueCap");
        assertEq(local.rebalanceFreqSec(), target.rebalanceFreqSec(), "rebalance frequency");
        assertEq(local.rebalanceWindowOffsetSec(), target.rebalanceWindowOffsetSec(), "rebalance offset");
        assertEq(local.rebalanceWindowLengthSec(), target.rebalanceWindowLengthSec(), "rebalance window length");

        vm.startPrank(targetKeeper);
        local.updateValueCap(target.valueCap());
        local.pauseUserOps(target.userOpsPaused());
        local.pauseSystemOps(target.systemOpsPaused());
        vm.stopPrank();
    }

    function _copyLatestBondInfo() private {
        PerpController.BondInfo memory latest = target.latestBondInfo();
        vm.store(address(local), bytes32(uint256(17)), bytes32(uint256(uint160(latest.manager))));
        vm.store(address(local), bytes32(uint256(18)), latest.bondID);
        vm.store(address(local), bytes32(uint256(19)), bytes32(uint256(uint160(latest.srTranche))));
        vm.store(address(local), bytes32(uint256(20)), bytes32(uint256(uint160(latest.jrTranche))));
    }

    function _setUserOpsPaused(bool paused) private {
        if (target.userOpsPaused() == paused && local.userOpsPaused() == paused) return;
        vm.startPrank(targetKeeper);
        target.pauseUserOps(paused);
        local.pauseUserOps(paused);
        vm.stopPrank();
    }

    function _setSystemOpsPaused(bool paused) private {
        if (target.systemOpsPaused() == paused && local.systemOpsPaused() == paused) return;
        vm.startPrank(targetKeeper);
        target.pauseSystemOps(paused);
        local.pauseSystemOps(paused);
        vm.stopPrank();
    }

    function _mockOracleFailure() private {
        address feed = IDiffControllerOracle(target.underlyingOracle()).FEED();
        vm.mockCallRevert(
            feed, abi.encodeWithSignature("latestRoundData()"), abi.encodeWithSignature("OracleCallFailure()")
        );
    }

    function _copyReserveState() private {
        _copyPerpReserve(targetSr, address(localSr));
        _copyPerpReserve(targetJr, address(localJr));
        deal(address(localSr), MIRROR_HOLDER, IPerpToken(targetSr).totalSupply(), true);
        deal(address(localJr), MIRROR_HOLDER, IPerpToken(targetJr).totalSupply(), true);
    }

    function _copyPerpReserve(address source, address destination) private {
        deal(underlying, destination, IERC20(underlying).balanceOf(source));
        address[] memory tranches = _reserveTranches(source);
        for (uint256 i; i < tranches.length; ++i) {
            vm.prank(address(local));
            PerpToken(destination).registerTranche(tranches[i]);
            deal(tranches[i], destination, IERC20(tranches[i]).balanceOf(source));
        }
    }

    function _copyControllerBalances() private {
        address[] memory srTranches = _reserveTranches(targetSr);
        address[] memory jrTranches = _reserveTranches(targetJr);
        address[] memory keys = new address[](3 + srTranches.length + jrTranches.length);
        keys[0] = underlying;
        keys[1] = targetSr;
        keys[2] = targetJr;
        for (uint256 i; i < srTranches.length; ++i) {
            keys[i + 3] = srTranches[i];
        }
        for (uint256 i; i < jrTranches.length; ++i) {
            keys[i + 3 + srTranches.length] = jrTranches[i];
        }

        for (uint256 i; i < keys.length; ++i) {
            address localKey = keys[i] == targetSr ? address(localSr) : keys[i] == targetJr ? address(localJr) : keys[i];
            uint256 tokenBalance = IERC20(keys[i]).balanceOf(address(target));
            deal(localKey, address(local), tokenBalance, false);
            _slots.target(address(local))
                .sig("collectedFeeBal(address)")
                .with_key(localKey)
                .checked_write(target.collectedFeeBal(keys[i]));
            _slots.target(address(local))
                .sig("protocolFeeBals(address)")
                .with_key(localKey)
                .checked_write(target.protocolFeeBals(keys[i]));
        }
    }

    function _reserveTranches(address perp) private view returns (address[] memory tranches) {
        PerpBalancer.ReserveData memory reserve = IPerpToken(perp).reserveData();
        tranches = new address[](reserve.trancheData.length);
        for (uint256 i; i < tranches.length; ++i) {
            tranches[i] = reserve.trancheData[i].data.tranche;
        }
    }

    function _copyLastRebalance() private {
        bytes32 slot = bytes32(uint256(13));
        uint256 packed = uint256(vm.load(address(local), slot));
        uint256 timestampMask = uint256(type(uint64).max) << 192;
        uint256 updated = (packed & ~timestampMask) | (uint256(target.lastRebalanceTimestampSec()) << 192);
        vm.store(address(local), slot, bytes32(updated));
    }

    function _assertSeeded() private view {
        assertEq(_systemState(address(target)), _systemState(address(local)), "systemReserveState seed mismatch");
    }

    function _systemState(address controller) private view returns (bytes memory) {
        (
            PerpController.SystemState memory state,
            PerpBalancer.ReserveData memory sr,
            PerpBalancer.ReserveData memory jr
        ) = PerpController(controller).systemReserveState();
        return abi.encode(state, sr, jr);
    }

    function _prepareUnderlying(uint256 amount) private {
        deal(underlying, USER, amount, true);
        vm.startPrank(USER);
        IERC20(underlying).approve(address(target), type(uint256).max);
        IERC20(underlying).approve(address(local), type(uint256).max);
        vm.stopPrank();
    }

    function _probeTargetFlashMint(uint256 srAmount, uint256 jrAmount) private returns (bool, bytes4) {
        (bool success, bytes4 selector,) = _probeTargetFlashMintWithSrBalance(srAmount, jrAmount);
        return (success, selector);
    }

    function _probeTargetFlashMintWithSrBalance(uint256 srAmount, uint256 jrAmount)
        private
        returns (bool, bytes4, uint256)
    {
        uint256 snapshot = vm.snapshotState();
        vm.prank(USER);
        (bool success, bytes memory returndata) =
            address(target).call(abi.encodeCall(PerpController.flashMint2, (srAmount, jrAmount, 0, 0)));
        bytes4 selector;
        if (!success && returndata.length >= 4) {
            assembly ("memory-safe") {
                selector := mload(add(returndata, 0x20))
            }
        }
        uint256 srUnderlying = IERC20(underlying).balanceOf(targetSr);
        require(vm.revertToState(snapshot), "target probe snapshot restore failed");
        return (success, selector, srUnderlying);
    }

    function _logRolloverPlannerOutputs(uint256 srAmount) private {
        uint256 snapshot = vm.snapshotState();
        deal(underlying, targetSr, IERC20(underlying).balanceOf(targetSr) + srAmount);
        deal(underlying, address(localSr), IERC20(underlying).balanceOf(address(localSr)) + srAmount);
        PerpBalancer.ReserveData memory targetSrReserves = IPerpToken(targetSr).reserveData();
        PerpBalancer.ReserveData memory targetJrReserves = IPerpToken(targetJr).reserveData();
        PerpBalancer.ReserveData memory localSrReserves = IPerpToken(address(localSr)).reserveData();
        PerpBalancer.ReserveData memory localJrReserves = IPerpToken(address(localJr)).reserveData();
        (PerpController.SystemState memory state,,) = target.systemReserveState();
        uint256 percentage = state.perpJr.reserveValue * target.perpJrReservedUnderlyingPerc() / 1e18;
        uint256 reserved =
            percentage > target.perpJrReservedUnderlyingAmt() ? percentage : target.perpJrReservedUnderlyingAmt();
        PerpBalancer.RolloverExecution memory targetPlan = PerpBalancer(target.balancer())
            .computePerpSrRolloverPlan(
                targetSrReserves, targetJrReserves, targetManager, target.minMaturitySec(), reserved
            );
        PerpBalancer.RolloverExecution memory localPlanOnTargetState = PerpBalancer(local.balancer())
            .computePerpSrRolloverPlan(
                targetSrReserves, targetJrReserves, targetManager, target.minMaturitySec(), reserved
            );
        PerpBalancer.RolloverExecution memory localPlan = PerpBalancer(local.balancer())
            .computePerpSrRolloverPlan(
                localSrReserves, localJrReserves, targetManager, target.minMaturitySec(), reserved
            );
        emit log_named_uint("rollover_plan.probe_amount", srAmount);
        emit log_named_uint("rollover_plan.target_rolled", targetPlan.underlyingValRolled);
        emit log_named_uint("rollover_plan.local_on_target_state_rolled", localPlanOnTargetState.underlyingValRolled);
        emit log_named_uint("rollover_plan.local_rolled", localPlan.underlyingValRolled);
        require(vm.revertToState(snapshot), "rollover plan snapshot restore failed");
    }

    function _preparePerpShares(uint256 srAmount, uint256 jrAmount) private {
        deal(targetSr, USER, srAmount, true);
        deal(address(localSr), USER, srAmount, true);
        deal(targetJr, USER, jrAmount, true);
        deal(address(localJr), USER, jrAmount, true);
    }

    function _shareAmount(address perp, uint256 part) private view returns (uint256) {
        uint256 amount = IPerpToken(perp).totalSupply() * part / 10_000;
        return amount == 0 ? 1 : amount;
    }

    function _runMint2(uint256 amount) private {
        PerpController.BondInfo memory latest = target.latestBondInfo();
        require(latest.srTranche != address(0) && latest.jrTranche != address(0), "target latest pair missing");
        assertEq(local.latestBondInfo().srTranche, latest.srTranche, "local latest SR tranche");
        assertEq(local.latestBondInfo().jrTranche, latest.jrTranche, "local latest JR tranche");

        uint256 trAmount = amount % 100 + 1;
        if (local.userOpsPaused()) {
            vm.prank(targetKeeper);
            local.pauseUserOps(false);
        }
        deal(latest.srTranche, USER, trAmount, true);
        deal(latest.jrTranche, USER, trAmount, true);
        vm.startPrank(USER);
        IERC20(latest.srTranche).approve(address(target), type(uint256).max);
        IERC20(latest.srTranche).approve(address(local), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(target), type(uint256).max);
        IERC20(latest.jrTranche).approve(address(local), type(uint256).max);
        vm.stopPrank();
        _run(
            "mint2_latest_pair",
            abi.encodeCall(
                PerpController.mint2,
                (
                    PerpController.TokenAmount(latest.srTranche, trAmount),
                    PerpController.TokenAmount(latest.jrTranche, trAmount),
                    0,
                    0
                )
            )
        );
        if (target.userOpsPaused()) {
            vm.prank(targetKeeper);
            local.pauseUserOps(true);
        }
    }

    function _runValueCapBoundary() private {
        uint256 configuredCap = target.valueCap();
        uint256 amount = configuredCap + 1;
        _prepareUnderlying(amount);
        (PerpController.SystemState memory targetState,,) = target.systemReserveState();
        (PerpController.SystemState memory localState,,) = local.systemReserveState();
        emit log_named_uint("value_cap.configured", configuredCap);
        emit log_named_uint("value_cap.input_at", configuredCap);
        emit log_named_uint("value_cap.input_over", amount);
        emit log_named_uint("value_cap.target_pre_sr_value", targetState.perpSr.reserveValue);
        emit log_named_uint("value_cap.target_pre_jr_value", targetState.perpJr.reserveValue);
        emit log_named_uint("value_cap.local_pre_sr_value", localState.perpSr.reserveValue);
        emit log_named_uint("value_cap.local_pre_jr_value", localState.perpJr.reserveValue);
        _run("value_cap_at", abi.encodeCall(PerpController.flashMint2, (configuredCap, 0, 0, 0)));
        _run("value_cap_over", abi.encodeCall(PerpController.flashMint2, (amount, 0, 0, 0)));

        uint256 isolatedCap = targetState.perpSr.reserveValue + targetState.perpJr.reserveValue;
        vm.startPrank(targetKeeper);
        target.updateValueCap(isolatedCap);
        local.updateValueCap(isolatedCap);
        vm.stopPrank();
        _prepareUnderlying(10_000_000);
        _run("value_cap_sr_rollover", abi.encodeCall(PerpController.flashMint2, (10_000_000, 0, 0, 0)));
        _run("value_cap_jr_over", abi.encodeCall(PerpController.flashMint2, (0, 1, 0, 0)));
        vm.startPrank(targetKeeper);
        target.updateValueCap(configuredCap);
        local.updateValueCap(configuredCap);
        vm.stopPrank();
    }

    function _runRebalance() private {
        _assertSeeded();
        (uint64 windowStart, uint64 windowEnd) = target.rebalanceWindow(block.timestamp);
        if (block.timestamp < windowStart || block.timestamp >= windowEnd) vm.warp(uint256(windowStart) + 1);
        uint64 lastRebalance = uint64(block.timestamp - target.rebalanceFreqSec());
        _setLastRebalance(address(target), lastRebalance);
        _setLastRebalance(address(local), lastRebalance);
        assertEq(target.lastRebalanceTimestampSec(), lastRebalance, "target rebalance seed");
        assertEq(local.lastRebalanceTimestampSec(), lastRebalance, "local rebalance seed");
        _run("rebalance", abi.encodeCall(PerpController.rebalance, ()));
    }

    function _setLastRebalance(address controller, uint64 timestamp) private {
        vm.record();
        uint64 current = PerpController(controller).lastRebalanceTimestampSec();
        (bytes32[] memory reads,) = vm.accesses(controller);
        for (uint256 i; i < reads.length; ++i) {
            uint256 packed = uint256(vm.load(controller, reads[i]));
            for (uint256 offset; offset <= 192; offset += 8) {
                if (uint64(packed >> offset) != current) continue;
                uint256 mask = uint256(type(uint64).max) << offset;
                vm.store(controller, reads[i], bytes32((packed & ~mask) | (uint256(timestamp) << offset)));
                return;
            }
        }
        revert("last rebalance storage field not found");
    }

    function _runPausedOperations() private {
        vm.startPrank(targetKeeper);
        target.pauseUserOps(true);
        local.pauseUserOps(true);
        vm.stopPrank();
        _runWithoutSeedCheck("paused_flashMint2", abi.encodeCall(PerpController.flashMint2, (1, 0, 0, 0)));

        vm.startPrank(targetKeeper);
        target.pauseSystemOps(true);
        local.pauseSystemOps(true);
        vm.stopPrank();
        _runWithoutSeedCheck("paused_rebalance", abi.encodeCall(PerpController.rebalance, ()));
    }

    function _run(string memory caseName, bytes memory input) private {
        _assertSeeded();
        _runWithoutSeedCheck(caseName, input);
    }

    function _runWithoutSeedCheck(string memory caseName, bytes memory input) private {
        uint256 snapshot = vm.snapshotState();
        Observation memory targetObs = _execute(address(target), targetSr, targetJr, true, input);
        require(vm.revertToState(snapshot), "target snapshot restore failed");
        Observation memory localObs = _execute(address(local), address(localSr), address(localJr), false, input);
        require(vm.revertToState(snapshot), "local snapshot restore failed");

        bytes memory targetReturn = abi.encode(
            targetObs.userDeltas,
            targetObs.srSupplyDelta,
            targetObs.jrSupplyDelta,
            targetObs.reservesAfter,
            targetObs.collectedFees,
            targetObs.protocolFees,
            targetObs.logsHash,
            targetObs.events
        );
        bytes memory localReturn = abi.encode(
            localObs.userDeltas,
            localObs.srSupplyDelta,
            localObs.jrSupplyDelta,
            localObs.reservesAfter,
            localObs.collectedFees,
            localObs.protocolFees,
            localObs.logsHash,
            localObs.events
        );
        (bool matched,) = _recordResult(
            string.concat("controller_", caseName),
            input,
            Obs(targetObs.success, abi.encode(targetObs.returnData, targetReturn)),
            Obs(localObs.success, abi.encode(localObs.returnData, localReturn)),
            false
        );
        emit log_string(string.concat(
                "DIFF_CONTROLLER_CASE case=",
                caseName,
                " result=",
                matched ? "match" : "mismatch",
                " calldata=",
                _toHex(input)
            ));
        if (!targetObs.success || !localObs.success) {
            emit log_string(string.concat(
                    "DIFF_REVERT case=",
                    caseName,
                    " target=",
                    targetObs.success ? "success" : _toHex(targetObs.returnData),
                    " local=",
                    localObs.success ? "success" : _toHex(localObs.returnData)
                ));
        }
        if (!_sameEvents(targetObs.events, localObs.events)) {
            _logEventDifference(caseName, targetObs.events, localObs.events);
        }
    }

    function _runCallOnly(string memory caseName, bytes memory input) private {
        uint256 snapshot = vm.snapshotState();
        vm.prank(USER);
        (bool targetSuccess, bytes memory targetReturn) = address(target).call(input);
        require(vm.revertToState(snapshot), "target call-only snapshot restore failed");

        vm.prank(USER);
        (bool localSuccess, bytes memory localReturn) = address(local).call(input);
        require(vm.revertToState(snapshot), "local call-only snapshot restore failed");

        (bool matched,) = _recordResult(
            string.concat("controller_", caseName),
            input,
            Obs(targetSuccess, targetReturn),
            Obs(localSuccess, localReturn),
            false
        );
        emit log_string(string.concat(
                "DIFF_CONTROLLER_CALL_ONLY case=",
                caseName,
                " result=",
                matched ? "match" : "mismatch",
                " target=",
                targetSuccess ? "success" : _toHex(targetReturn),
                " local=",
                localSuccess ? "success" : _toHex(localReturn)
            ));
    }

    function _execute(address controller, address sr, address jr, bool targetSide, bytes memory input)
        private
        returns (Observation memory result)
    {
        uint256[] memory beforeBalances = _userBalances(sr, jr);
        uint256 srSupplyBefore = IPerpToken(sr).totalSupply();
        uint256 jrSupplyBefore = IPerpToken(jr).totalSupply();
        vm.recordLogs();
        vm.prank(USER);
        (result.success, result.returnData) = controller.call(input);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256[] memory afterBalances = _userBalances(sr, jr);
        result.userDeltas = new int256[](beforeBalances.length);
        for (uint256 i; i < beforeBalances.length; ++i) {
            result.userDeltas[i] = _delta(afterBalances[i], beforeBalances[i]);
        }
        result.srSupplyDelta = _delta(IPerpToken(sr).totalSupply(), srSupplyBefore);
        result.jrSupplyDelta = _delta(IPerpToken(jr).totalSupply(), jrSupplyBefore);
        result.reservesAfter = abi.encode(IPerpToken(sr).reserveData(), IPerpToken(jr).reserveData());
        (result.collectedFees, result.protocolFees) = _feeBalances(targetSide);
        result.events = _normalizeEvents(logs);
        result.logsHash = keccak256(abi.encode(result.events));
    }

    function _userBalances(address sr, address jr) private view returns (uint256[] memory balances) {
        address[] memory tranches = _reserveTranches(targetSr);
        balances = new uint256[](3 + tranches.length);
        balances[0] = IERC20(underlying).balanceOf(USER);
        balances[1] = IERC20(sr).balanceOf(USER);
        balances[2] = IERC20(jr).balanceOf(USER);
        for (uint256 i; i < tranches.length; ++i) {
            balances[i + 3] = IERC20(tranches[i]).balanceOf(USER);
        }
    }

    function _feeBalances(bool targetSide)
        private
        view
        returns (uint256[] memory collected, uint256[] memory protocol)
    {
        address[] memory tranches = _reserveTranches(targetSr);
        collected = new uint256[](3 + tranches.length);
        protocol = new uint256[](3 + tranches.length);
        for (uint256 i; i < collected.length; ++i) {
            address targetKey = i == 0 ? underlying : i == 1 ? targetSr : i == 2 ? targetJr : tranches[i - 3];
            address key = targetSide
                ? targetKey
                : targetKey == targetSr ? address(localSr) : targetKey == targetJr ? address(localJr) : targetKey;
            PerpController controller = targetSide ? target : local;
            collected[i] = controller.collectedFeeBal(key);
            protocol[i] = controller.protocolFeeBals(key);
        }
    }

    function _normalizeEvents(Vm.Log[] memory logs) private view returns (NormalizedEvent[] memory normalized) {
        normalized = new NormalizedEvent[](logs.length);
        for (uint256 i; i < logs.length; ++i) {
            bytes32[] memory topics = new bytes32[](logs[i].topics.length);
            for (uint256 j; j < topics.length; ++j) {
                topics[j] = _normalizeWord(logs[i].topics[j]);
            }
            normalized[i] = NormalizedEvent({
                emitterRole: _emitterRole(logs[i].emitter),
                emitter: _normalizeAddress(logs[i].emitter),
                eventName: _eventName(topics),
                topics: topics,
                data: _normalizeData(logs[i].data)
            });
        }
    }

    function _sameEvents(NormalizedEvent[] memory a, NormalizedEvent[] memory b) private pure returns (bool) {
        return keccak256(abi.encode(a)) == keccak256(abi.encode(b));
    }

    function _logEventDifference(
        string memory caseName,
        NormalizedEvent[] memory targetEvents,
        NormalizedEvent[] memory localEvents
    ) private {
        uint256 firstDifference;
        uint256 minLength = targetEvents.length < localEvents.length ? targetEvents.length : localEvents.length;
        while (
            firstDifference < minLength
                && keccak256(abi.encode(targetEvents[firstDifference]))
                    == keccak256(abi.encode(localEvents[firstDifference]))
        ) {
            ++firstDifference;
        }
        emit log_string(string.concat(
                "DIFF_EVENT_MISMATCH case=",
                caseName,
                " first_index=",
                vm.toString(firstDifference),
                " target_count=",
                vm.toString(targetEvents.length),
                " local_count=",
                vm.toString(localEvents.length)
            ));
        _logEventSequence("target", targetEvents);
        _logEventSequence("local", localEvents);
    }

    function _logEventSequence(string memory side, NormalizedEvent[] memory events_) private {
        emit log_string(string.concat("DIFF_EVENT_SEQUENCE side=", side, " count=", vm.toString(events_.length)));
        for (uint256 i; i < events_.length; ++i) {
            NormalizedEvent memory item = events_[i];
            string memory topic0 = item.topics.length == 0 ? "none" : _toHex(abi.encodePacked(item.topics[0]));
            emit log_string(string.concat(
                    "DIFF_EVENT side=",
                    side,
                    " index=",
                    vm.toString(i),
                    " emitter_role=",
                    item.emitterRole,
                    " emitter=",
                    vm.toString(item.emitter),
                    " topic0=",
                    topic0,
                    " name=",
                    item.eventName,
                    " topics=",
                    _topicsHex(item.topics),
                    " data=",
                    _toHex(item.data)
                ));
        }
    }

    function _topicsHex(bytes32[] memory topics) private pure returns (string memory result) {
        result = "[";
        for (uint256 i; i < topics.length; ++i) {
            if (i != 0) result = string.concat(result, ",");
            result = string.concat(result, _toHex(abi.encodePacked(topics[i])));
        }
        result = string.concat(result, "]");
    }

    function _emitterRole(address emitter) private view returns (string memory) {
        if (emitter == TARGET_CONTROLLER || emitter == address(local)) return "controller";
        if (emitter == targetSr || emitter == address(localSr)) return "perp_sr";
        if (emitter == targetJr || emitter == address(localJr)) return "perp_jr";
        return "external";
    }

    function _eventName(bytes32[] memory topics) private pure returns (string memory) {
        if (topics.length == 0) return "unknown";
        bytes32 topic0 = topics[0];
        if (topic0 == keccak256("Transfer(address,address,uint256)")) return "Transfer";
        if (topic0 == keccak256("Approval(address,address,uint256)")) return "Approval";
        if (topic0 == keccak256("AumFees(address,uint256)")) return "AumFees";
        if (topic0 == keccak256("OpFees(address,uint256,uint256)")) return "OpFees";
        if (topic0 == keccak256("Rebalance(uint256,bool)")) return "Rebalance";
        if (topic0 == keccak256("ReserveSynced(address,uint256)")) return "ReserveSynced";
        if (topic0 == keccak256("BondDeposit(bytes32,uint256,uint256,uint256)")) return "BondDeposit";
        if (topic0 == keccak256("BondMature(bytes32,uint256,uint256,uint256)")) return "BondMature";
        if (topic0 == keccak256("TranchesRedeemed(bytes32,uint256,uint256,uint256)")) return "TranchesRedeemed";
        if (topic0 == keccak256("BondCreated(bytes32,address,uint64,uint64,address,address,uint256)")) {
            return "BondCreated";
        }
        return "unknown";
    }

    function _normalizeData(bytes memory data) private view returns (bytes memory) {
        for (uint256 i; i + 32 <= data.length; i += 32) {
            bytes32 word;
            assembly ("memory-safe") {
                word := mload(add(add(data, 0x20), i))
            }
            word = _normalizeWord(word);
            assembly ("memory-safe") {
                mstore(add(add(data, 0x20), i), word)
            }
        }
        return data;
    }

    function _normalizeWord(bytes32 word) private view returns (bytes32) {
        if ((uint256(word) >> 160) != 0) return word;
        address value = address(uint160(uint256(word)));
        address normalized = _normalizeAddress(value);
        return normalized == value ? word : bytes32(uint256(uint160(normalized)));
    }

    function _normalizeAddress(address value) private view returns (address) {
        if (value == TARGET_CONTROLLER || value == address(local)) return address(0xC01);
        if (value == targetSr || value == address(localSr)) return address(0x5A1);
        if (value == targetJr || value == address(localJr)) return address(0x5A2);
        return value;
    }

    function _delta(uint256 afterValue, uint256 beforeValue) private pure returns (int256) {
        return afterValue >= beforeValue ? int256(afterValue - beforeValue) : -int256(beforeValue - afterValue);
    }
}
