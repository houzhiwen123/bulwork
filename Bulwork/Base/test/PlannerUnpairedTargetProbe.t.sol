// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";

contract PlannerUnpairedTargetProbe is Test {
    address private constant TARGET_BALANCER = 0x30333a6B8744a1203D060E108dDC8C155059aCbf;

    PerpBalancer private local;
    bool private forkReady;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length != 0) {
            vm.createSelectFork(rpc, 54_990_962);
            forkReady = true;
        }
        local = new PerpBalancer();
    }

    function testTargetUnpairedPolicyOnlyCompactsZeroStaleRows() public {
        if (!forkReady) vm.skip(true, "BASE_RPC_URL unset");

        _assertCase(_state(1, false), _amounts(100, 0, 0), "single-full");
        _assertCase(_state(3, false), _amounts(100, 40, 100), "full-partial-full");
        _assertCase(_state(3, false), _amounts(1, 100, 0), "partial-full-zero");
        _assertCase(_state(3, false), _amounts(1, 2, 3), "all-partial");
        _assertCase(_state(3, true), _amounts(100, 40, 100), "permuted-full-partial-full");
        _assertCase(_stateWithZeroBalance(), _amounts(0, 100, 0), "preexisting-zero-and-full");
        _assertCase(_stateWithRoundedFullExclusion(), _amounts(2, 0, 0), "full-exclusion-value-cap");
        _assertCase(_stateWithRoundedFullExclusion(), _amounts(1, 0, 0), "partial-exclusion-rounds-up");
    }

    function testTargetSufficientBranchRetainsOriginalZeroRows() public {
        if (!forkReady) vm.skip(true, "BASE_RPC_URL unset");
        PerpBalancer.PerpSrRolloverState memory state = _stateWithZeroBalance();
        uint256[] memory unpaired = _amounts(0, 100, 0);
        (uint256 fullRequired,) = local.computeRolloverPolicy(state, unpaired, type(uint256).max);

        (uint256 targetRequired, PerpBalancer.RolloverExecution memory targetExecution) =
            PerpBalancer(TARGET_BALANCER).computeRolloverPolicy(state, unpaired, fullRequired);
        (uint256 localRequired, PerpBalancer.RolloverExecution memory localExecution) =
            local.computeRolloverPolicy(state, unpaired, fullRequired);

        assertEq(targetRequired, localRequired, "sufficient required");
        assertEq(targetExecution.stale.trancheAmts.length, localExecution.stale.trancheAmts.length, "sufficient rows");
        _assertExecutionExact(targetExecution, localExecution, "sufficient");
    }

    function _assertCase(PerpBalancer.PerpSrRolloverState memory state, uint256[] memory unpaired, string memory label)
        private
        view
    {
        (uint256 fullRequired,) = local.computeRolloverPolicy(state, unpaired, type(uint256).max);
        assertGt(fullRequired, 0, string.concat(label, ": full required"));
        uint256 available = fullRequired - 1;

        (uint256 targetRequired, PerpBalancer.RolloverExecution memory targetExecution) =
            PerpBalancer(TARGET_BALANCER).computeRolloverPolicy(state, unpaired, available);
        (uint256 localRequired, PerpBalancer.RolloverExecution memory localExecution) =
            local.computeRolloverPolicy(state, unpaired, available);

        assertEq(targetRequired, localRequired, string.concat(label, ": required"));
        assertEq(
            targetExecution.stale.underlyingAmt, localExecution.stale.underlyingAmt, string.concat(label, ": idle")
        );
        assertEq(
            targetExecution.underlyingValRolled, localExecution.underlyingValRolled, string.concat(label, ": rolled")
        );
        _assertFilteredStale(targetExecution.stale.trancheAmts, localExecution.stale.trancheAmts, label);
        _assertFreshExact(targetExecution, localExecution, label);
    }

    function _assertFilteredStale(
        PerpBalancer.TokenAmount[] memory targetRows,
        PerpBalancer.TokenAmount[] memory localRows,
        string memory label
    ) private pure {
        uint256 expectedLength;
        for (uint256 i; i < localRows.length; ++i) {
            if (localRows[i].amount != 0) ++expectedLength;
        }
        assertEq(targetRows.length, expectedLength, string.concat(label, ": compacted length"));

        uint256 targetIndex;
        for (uint256 i; i < localRows.length; ++i) {
            if (localRows[i].amount == 0) continue;
            assertEq(targetRows[targetIndex].token, localRows[i].token, string.concat(label, ": stale token"));
            assertEq(targetRows[targetIndex].amount, localRows[i].amount, string.concat(label, ": stale amount"));
            ++targetIndex;
        }
    }

    function _assertFreshExact(
        PerpBalancer.RolloverExecution memory targetExecution,
        PerpBalancer.RolloverExecution memory localExecution,
        string memory label
    ) private pure {
        assertEq(
            targetExecution.freshBondDepositAmts.length,
            localExecution.freshBondDepositAmts.length,
            string.concat(label, ": deposit length")
        );
        assertEq(
            targetExecution.freshSrTrAmts.length,
            localExecution.freshSrTrAmts.length,
            string.concat(label, ": fresh length")
        );
        for (uint256 i; i < localExecution.freshBondDepositAmts.length; ++i) {
            assertEq(
                targetExecution.freshBondDepositAmts[i].bondID,
                localExecution.freshBondDepositAmts[i].bondID,
                string.concat(label, ": bond")
            );
            assertEq(
                targetExecution.freshBondDepositAmts[i].underlyingAmt,
                localExecution.freshBondDepositAmts[i].underlyingAmt,
                string.concat(label, ": deposit")
            );
            assertEq(
                targetExecution.freshSrTrAmts[i].token,
                localExecution.freshSrTrAmts[i].token,
                string.concat(label, ": fresh token")
            );
            assertEq(
                targetExecution.freshSrTrAmts[i].amount,
                localExecution.freshSrTrAmts[i].amount,
                string.concat(label, ": fresh amount")
            );
        }
    }

    function _assertExecutionExact(
        PerpBalancer.RolloverExecution memory targetExecution,
        PerpBalancer.RolloverExecution memory localExecution,
        string memory label
    ) private pure {
        assertEq(
            targetExecution.stale.underlyingAmt, localExecution.stale.underlyingAmt, string.concat(label, ": idle")
        );
        for (uint256 i; i < localExecution.stale.trancheAmts.length; ++i) {
            assertEq(
                targetExecution.stale.trancheAmts[i].token,
                localExecution.stale.trancheAmts[i].token,
                string.concat(label, ": stale token")
            );
            assertEq(
                targetExecution.stale.trancheAmts[i].amount,
                localExecution.stale.trancheAmts[i].amount,
                string.concat(label, ": stale amount")
            );
        }
        assertEq(
            targetExecution.underlyingValRolled, localExecution.underlyingValRolled, string.concat(label, ": rolled")
        );
        _assertFreshExact(targetExecution, localExecution, label);
    }

    function _state(uint256 staleCount, bool reverse)
        private
        pure
        returns (PerpBalancer.PerpSrRolloverState memory state)
    {
        state.staleUnderlyingBal = 13;
        state.staleSrTrs = new PerpBalancer.ReserveTrancheData[](staleCount);
        uint256[3] memory claims = [uint256(33), 47, 29];
        state.totalStaleVal = state.staleUnderlyingBal;
        for (uint256 i; i < staleCount; ++i) {
            uint256 source = reverse ? staleCount - 1 - i : i;
            state.staleSrTrs[i] = _row(
                bytes32(source + 1), address(uint160(0x100 + source)), uint64(100 + i), 100, 100, claims[source], 5e17
            );
            state.totalStaleVal += claims[source];
        }
        state.freshSrTrs = new PerpBalancer.ReserveTrancheData[](3);
        state.freshSrTrs[0] = _row(bytes32(uint256(11)), address(0x201), 1_000, 1, 0, 0, 4e17);
        state.freshSrTrs[1] = _row(bytes32(uint256(12)), address(0x202), 2_000, 1, 0, 0, 5e17);
        state.freshSrTrs[2] = _row(bytes32(uint256(13)), address(0x203), 3_000, 1, 0, 0, 625e15);
    }

    function _stateWithZeroBalance() private pure returns (PerpBalancer.PerpSrRolloverState memory state) {
        state = _state(3, false);
        state.totalStaleVal -= state.staleSrTrs[0].value;
        state.staleSrTrs[0].balance = 0;
        state.staleSrTrs[0].value = 0;
    }

    function _stateWithRoundedFullExclusion() private pure returns (PerpBalancer.PerpSrRolloverState memory state) {
        state = _state(1, false);
        state.staleSrTrs[0].data.trancheSupply = 3;
        state.staleSrTrs[0].data.trancheClaim = 2;
        state.staleSrTrs[0].data.totalClaim = 2;
        state.staleSrTrs[0].balance = 2;
        state.staleSrTrs[0].value = 1;
        state.totalStaleVal = state.staleUnderlyingBal + state.staleSrTrs[0].value;
    }

    function _amounts(uint256 a, uint256 b, uint256 c) private pure returns (uint256[] memory amounts) {
        uint256 length = c != 0 || b != 0 ? 3 : 1;
        amounts = new uint256[](length);
        amounts[0] = a;
        if (length > 1) {
            amounts[1] = b;
            amounts[2] = c;
        }
    }

    function _row(
        bytes32 bondID,
        address tranche,
        uint64 maturity,
        uint256 supply,
        uint256 balance,
        uint256 claim,
        uint64 valueRatio
    ) private pure returns (PerpBalancer.ReserveTrancheData memory row) {
        row.data.trancheSupply = supply;
        row.data.trancheClaim = claim;
        row.data.totalClaim = claim;
        row.data.underlyingOpenPrice = 2e18;
        row.data.secondsToMaturity = maturity;
        row.data.trancheRatio = 5e17;
        row.data.valueRatio = valueRatio;
        row.data.bondID = bondID;
        row.data.isSenior = true;
        row.data.tranche = tranche;
        row.data.counterpart = address(uint160(tranche) + 0x1000);
        row.data.manager = address(0xB0B);
        row.balance = balance;
        row.value = supply == 0 ? 0 : balance * claim / supply;
    }
}
