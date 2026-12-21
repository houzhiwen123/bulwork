// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";

interface IERC20ApprovalProbe {
    function allowance(address owner, address spender) external view returns (uint256);
}

contract PerpJuniorApprovalTargetProbe is Test {
    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant PERP_SR = 0x4be28E7597A928835245a10E9161E0c44687b70b;
    address private constant PERP_JR = 0x8cd04668292dC32F519972495C179E4f02C0e8AB;
    address private constant OWNER = 0xd3493F286f1B6e084D1CE5f6d6E6016fa7c8454d;
    address private constant RANDOM = address(0xCAFE);
    address private constant SPENDER = address(0xBEEF);

    bytes4 private constant PRIME_APPROVAL = 0x397e327f;
    bytes4 private constant REVOKE_APPROVAL = 0x484685b0;
    bytes4 private constant UNAUTHORIZED_CALL = 0x7bf6a16f;
    bytes32 private constant APPROVAL_EVENT = keccak256("Approval(address,address,uint256)");

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), 54_990_962);
    }

    function testObserveTargetApprovalCalldataMatrix() public {
        _observe("prime_exact", CONTROLLER, PERP_JR, abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), SPENDER);
        _observe(
            "prime_trailing_word",
            CONTROLLER,
            PERP_JR,
            bytes.concat(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), bytes32(uint256(123))),
            SPENDER
        );
        _observe("prime_short", CONTROLLER, PERP_JR, abi.encodePacked(PRIME_APPROVAL), SPENDER);
        _observe(
            "prime_dirty_address",
            CONTROLLER,
            PERP_JR,
            abi.encodePacked(PRIME_APPROVAL, bytes32((uint256(1) << 255) | uint160(SPENDER))),
            SPENDER
        );
        _observe(
            "prime_zero_spender", CONTROLLER, PERP_JR, abi.encodeWithSelector(PRIME_APPROVAL, address(0)), address(0)
        );
        _observe("prime_owner", OWNER, PERP_JR, abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), SPENDER);
        _observe("prime_random", RANDOM, PERP_JR, abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), SPENDER);
        _observe("prime_sr", CONTROLLER, PERP_SR, abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), SPENDER);
        _observe("revoke_exact_zero", CONTROLLER, PERP_JR, abi.encodeWithSelector(REVOKE_APPROVAL, SPENDER), SPENDER);

        uint256 snapshot = vm.snapshotState();
        vm.prank(CONTROLLER);
        (bool primed,) = PERP_JR.call(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER));
        require(primed, "prime setup failed");
        _observeWithoutSnapshot(
            "revoke_after_prime", CONTROLLER, PERP_JR, abi.encodeWithSelector(REVOKE_APPROVAL, SPENDER), SPENDER
        );
        require(vm.revertToState(snapshot), "revoke snapshot restore failed");

        snapshot = vm.snapshotState();
        vm.prank(CONTROLLER);
        (primed,) = PERP_JR.call(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER));
        require(primed, "repeat prime setup failed");
        _observeWithoutSnapshot(
            "prime_repeated", CONTROLLER, PERP_JR, abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), SPENDER
        );
        require(vm.revertToState(snapshot), "repeat snapshot restore failed");
    }

    function testTargetKnownPermissionAndAllowanceEffects() public {
        uint256 snapshot = vm.snapshotState();
        vm.prank(CONTROLLER);
        (bool success, bytes memory returndata) = PERP_JR.call(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER));
        assertTrue(success);
        assertEq(returndata.length, 0);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), type(uint256).max);

        vm.prank(CONTROLLER);
        (success, returndata) = PERP_JR.call(abi.encodeWithSelector(REVOKE_APPROVAL, SPENDER));
        assertTrue(success);
        assertEq(returndata.length, 0);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), 0);
        require(vm.revertToState(snapshot), "known effects snapshot restore failed");

        snapshot = vm.snapshotState();
        vm.prank(RANDOM);
        (success, returndata) = PERP_JR.call(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER));
        assertFalse(success);
        assertEq(_selector(returndata), UNAUTHORIZED_CALL);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), 0);
        require(vm.revertToState(snapshot), "permission snapshot restore failed");

        vm.prank(CONTROLLER);
        (success, returndata) = PERP_SR.call(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER));
        assertFalse(success);
        assertEq(returndata.length, 0);
    }

    function testTargetExactCalldataAndEventBoundaries() public {
        uint256 snapshot = vm.snapshotState();
        bytes memory trailing = bytes.concat(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), bytes32(uint256(123)));
        vm.recordLogs();
        vm.prank(CONTROLLER);
        (bool success, bytes memory returndata) = PERP_JR.call(trailing);
        assertTrue(success);
        assertEq(returndata.length, 0);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), type(uint256).max);
        _assertSingleApproval(vm.getRecordedLogs(), SPENDER, type(uint256).max);

        vm.prank(CONTROLLER);
        (success, returndata) = PERP_JR.call(abi.encodePacked(PRIME_APPROVAL));
        assertFalse(success);
        assertEq(returndata.length, 0);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), type(uint256).max);

        bytes memory dirty = abi.encodePacked(REVOKE_APPROVAL, bytes32((uint256(1) << 255) | uint160(SPENDER)));
        vm.prank(CONTROLLER);
        (success, returndata) = PERP_JR.call(dirty);
        assertFalse(success);
        assertEq(returndata.length, 0);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), type(uint256).max);

        vm.prank(CONTROLLER);
        (success, returndata) = PERP_JR.call(abi.encodeWithSelector(PRIME_APPROVAL, address(0)));
        assertFalse(success);
        assertEq(_selector(returndata), bytes4(0x08c379a0));
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, address(0)), 0);

        vm.recordLogs();
        vm.prank(CONTROLLER);
        (success, returndata) = PERP_JR.call(abi.encodeWithSelector(REVOKE_APPROVAL, SPENDER));
        assertTrue(success);
        assertEq(returndata.length, 0);
        assertEq(IERC20ApprovalProbe(CBBTC).allowance(PERP_JR, SPENDER), 0);
        _assertSingleApproval(vm.getRecordedLogs(), SPENDER, 0);
        require(vm.revertToState(snapshot), "boundary snapshot restore failed");
    }

    function _observe(string memory label, address caller, address target, bytes memory callData, address spender)
        private
    {
        uint256 snapshot = vm.snapshotState();
        _observeWithoutSnapshot(label, caller, target, callData, spender);
        require(vm.revertToState(snapshot), "observation snapshot restore failed");
    }

    function _observeWithoutSnapshot(
        string memory label,
        address caller,
        address target,
        bytes memory callData,
        address spender
    ) private {
        uint256 allowanceBefore = IERC20ApprovalProbe(CBBTC).allowance(target, spender);
        vm.recordLogs();
        vm.prank(caller);
        (bool success, bytes memory returndata) = target.call(callData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 approvalCount;
        uint256 approvalAmount;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == CBBTC && logs[i].topics.length == 3 && logs[i].topics[0] == APPROVAL_EVENT) {
                ++approvalCount;
                approvalAmount = abi.decode(logs[i].data, (uint256));
            }
        }
        uint256 allowanceAfter = IERC20ApprovalProbe(CBBTC).allowance(target, spender);
        console2.log(
            string.concat(
                "OBS:{\"case\":\"",
                label,
                "\",\"success\":",
                vm.toString(success),
                ",\"selector\":\"",
                vm.toString(_selector(returndata)),
                "\",\"returndataLength\":",
                vm.toString(returndata.length),
                ",\"allowanceBefore\":",
                vm.toString(allowanceBefore),
                ",\"allowanceAfter\":",
                vm.toString(allowanceAfter),
                ",\"approvalEvents\":",
                vm.toString(approvalCount),
                ",\"approvalAmount\":",
                vm.toString(approvalAmount),
                "}"
            )
        );
    }

    function _selector(bytes memory data) private pure returns (bytes4 selector) {
        if (data.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            selector := mload(add(data, 0x20))
        }
    }

    function _assertSingleApproval(Vm.Log[] memory logs, address spender, uint256 amount) private pure {
        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, CBBTC);
        assertEq(logs[0].topics.length, 3);
        assertEq(logs[0].topics[0], APPROVAL_EVENT);
        assertEq(address(uint160(uint256(logs[0].topics[1]))), PERP_JR);
        assertEq(address(uint160(uint256(logs[0].topics[2]))), spender);
        assertEq(abi.decode(logs[0].data, (uint256)), amount);
    }
}
