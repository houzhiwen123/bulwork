// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";

contract PlannerOrderRegressionTest is Test {
    address private constant MANAGER = address(0xB0B);
    address private constant TOKEN_A = address(0x111);
    address private constant TOKEN_B = address(0x112);
    address private constant TOKEN_F = address(0x121);
    address private constant TOKEN_G = address(0x122);
    uint32 private constant MIN_MATURITY = 604_800;

    PerpBalancer private balancer;

    function setUp() public {
        balancer = new PerpBalancer();
    }

    function test_BackupDirectMatchesTargetVector() public view {
        PerpBalancer.RolloverExecution memory result = balancer.computeBackupRolloverPolicy(backupState(), 1_199);

        assertEq(result.stale.underlyingAmt, 100);
        assertEq(result.stale.trancheAmts.length, 2);
        _assertTokenAmount(result.stale.trancheAmts[0], TOKEN_A, 1_000);
        _assertTokenAmount(result.stale.trancheAmts[1], TOKEN_B, 598);
        assertEq(result.freshBondDepositAmts.length, 1);
        assertEq(result.freshBondDepositAmts[0].bondID, bytes32(uint256(22)));
        assertEq(result.freshBondDepositAmts[0].underlyingAmt, 1_199);
        assertEq(result.freshSrTrAmts.length, 1);
        _assertTokenAmount(result.freshSrTrAmts[0], TOKEN_G, 1_199);
        assertEq(result.underlyingValRolled, 599);
    }

    function test_RolloverStateOrderingMatchesTargetVector() public view {
        PerpBalancer.PerpSrRolloverState memory result =
            balancer.computePerpSrRolloverState(srReserves(), MIN_MATURITY, MANAGER);

        assertEq(result.staleUnderlyingBal, 100);
        assertEq(result.totalStaleVal, 600);
        assertEq(result.staleSrTrs.length, 2);
        assertEq(result.staleSrTrs[0].data.tranche, TOKEN_B);
        assertEq(result.staleSrTrs[0].data.secondsToMaturity, 100);
        assertEq(result.staleSrTrs[0].balance, 600);
        assertEq(result.staleSrTrs[0].value, 300);
        assertEq(result.staleSrTrs[1].data.tranche, TOKEN_A);
        assertEq(result.staleSrTrs[1].data.secondsToMaturity, 200);
        assertEq(result.staleSrTrs[1].balance, 1_000);
        assertEq(result.staleSrTrs[1].value, 200);
        assertEq(result.freshSrTrs.length, 2);
        assertEq(result.freshSrTrs[0].data.tranche, TOKEN_F);
        assertEq(result.freshSrTrs[0].data.secondsToMaturity, 1_000_000);
        assertEq(result.freshSrTrs[1].data.tranche, TOKEN_G);
        assertEq(result.freshSrTrs[1].data.secondsToMaturity, 2_000_000);
    }

    function test_SystemRebalanceMatchesTargetVector() public view {
        PerpBalancer.ReserveAmounts memory result = balancer.computeSystemRebalancePlan(systemReserves(), 399);

        assertEq(result.underlyingAmt, 100);
        assertEq(result.trancheAmts.length, 1);
        _assertTokenAmount(result.trancheAmts[0], TOKEN_B, 598);
    }

    function test_UnpairedStaleRowsMatchTargetFullAndScaledBranches() public view {
        // TARGET-CONFIRMED: insufficient liquidity scales the paired value and removes fully
        // excluded stale rows, while sufficient liquidity returns the complete primary plan.
        PerpBalancer.RolloverExecution memory backup = _rolloverPlan(1_000);
        assertEq(backup.stale.underlyingAmt, 100);
        assertEq(backup.stale.trancheAmts.length, 0);
        assertEq(backup.freshBondDepositAmts.length, 2);
        assertEq(backup.freshBondDepositAmts[0].bondID, bytes32(uint256(21)));
        assertEq(backup.freshBondDepositAmts[0].underlyingAmt, 99);
        assertEq(backup.freshBondDepositAmts[1].bondID, bytes32(uint256(22)));
        assertEq(backup.freshBondDepositAmts[1].underlyingAmt, 99);
        assertEq(backup.freshSrTrAmts.length, 2);
        _assertTokenAmount(backup.freshSrTrAmts[0], TOKEN_F, 99);
        _assertTokenAmount(backup.freshSrTrAmts[1], TOKEN_G, 99);
        assertEq(backup.underlyingValRolled, 100);

        PerpBalancer.RolloverExecution memory standard = _rolloverPlan(5_000);
        assertEq(standard.stale.underlyingAmt, 100);
        assertEq(standard.stale.trancheAmts.length, 2);
        _assertTokenAmount(standard.stale.trancheAmts[0], TOKEN_B, 600);
        _assertTokenAmount(standard.stale.trancheAmts[1], TOKEN_A, 1_000);
        assertEq(standard.freshBondDepositAmts.length, 2);
        assertEq(standard.freshBondDepositAmts[0].bondID, bytes32(uint256(21)));
        assertEq(standard.freshBondDepositAmts[0].underlyingAmt, 600);
        assertEq(standard.freshBondDepositAmts[1].bondID, bytes32(uint256(22)));
        assertEq(standard.freshBondDepositAmts[1].underlyingAmt, 600);
        assertEq(standard.freshSrTrAmts.length, 2);
        _assertTokenAmount(standard.freshSrTrAmts[0], TOKEN_F, 600);
        _assertTokenAmount(standard.freshSrTrAmts[1], TOKEN_G, 600);
        assertEq(standard.underlyingValRolled, 600);
    }

    function backupState() private pure returns (PerpBalancer.PerpSrRolloverState memory state) {
        state.staleUnderlyingBal = 100;
        state.totalStaleVal = 600;
        state.staleSrTrs = new PerpBalancer.ReserveTrancheData[](2);
        state.staleSrTrs[0] = row(bytes32(uint256(11)), TOKEN_A, 200, 1_000, 200, 5e17);
        state.staleSrTrs[1] = row(bytes32(uint256(12)), TOKEN_B, 100, 600, 300, 5e17);
        state.freshSrTrs = new PerpBalancer.ReserveTrancheData[](2);
        state.freshSrTrs[0] = row(bytes32(uint256(21)), TOKEN_F, 1_000, 1, 0, 4e17);
        state.freshSrTrs[1] = row(bytes32(uint256(22)), TOKEN_G, 2_000, 1, 0, 5e17);
    }

    function srReserves() private pure returns (PerpBalancer.ReserveData memory reserves) {
        reserves.underlyingBal = 100;
        reserves.trancheData = new PerpBalancer.ReserveTrancheData[](4);
        reserves.trancheData[0] = row(bytes32(uint256(11)), TOKEN_A, 200, 1_000, 200, 5e17);
        reserves.trancheData[1] = row(bytes32(uint256(12)), TOKEN_B, 100, 600, 300, 5e17);
        reserves.trancheData[2] = row(bytes32(uint256(22)), TOKEN_G, 2_000_000, 1, 0, 5e17);
        reserves.trancheData[3] = row(bytes32(uint256(21)), TOKEN_F, 1_000_000, 1, 0, 5e17);
    }

    function systemReserves() private pure returns (PerpBalancer.ReserveData memory reserves) {
        reserves.underlyingBal = 100;
        reserves.trancheData = new PerpBalancer.ReserveTrancheData[](2);
        reserves.trancheData[0] = row(bytes32(uint256(11)), TOKEN_A, 200, 1_000, 200, 5e17);
        reserves.trancheData[1] = row(bytes32(uint256(12)), TOKEN_B, 100, 600, 300, 5e17);
    }

    function _rolloverPlan(uint256 jrIdle) private view returns (PerpBalancer.RolloverExecution memory) {
        PerpBalancer.ReserveData memory jr;
        jr.underlyingBal = jrIdle;
        jr.trancheData = new PerpBalancer.ReserveTrancheData[](0);
        return balancer.computePerpSrRolloverPlan(srReserves(), jr, MANAGER, MIN_MATURITY, 0);
    }

    function row(bytes32 bondID, address token, uint64 maturity, uint256 balance, uint256 value, uint64 valueRatio)
        private
        pure
        returns (PerpBalancer.ReserveTrancheData memory result)
    {
        result.data.trancheSupply = balance;
        result.data.trancheClaim = value;
        result.data.totalClaim = value;
        result.data.underlyingOpenPrice = 2e18;
        result.data.secondsToMaturity = maturity;
        result.data.trancheRatio = 5e17;
        result.data.valueRatio = valueRatio;
        result.data.bondID = bondID;
        result.data.isSenior = true;
        result.data.tranche = token;
        result.data.manager = MANAGER;
        result.balance = balance;
        result.value = value;
    }

    function _assertTokenAmount(PerpBalancer.TokenAmount memory actual, address expectedToken, uint256 expectedAmount)
        private
        pure
    {
        assertEq(actual.token, expectedToken);
        assertEq(actual.amount, expectedAmount);
    }
}
