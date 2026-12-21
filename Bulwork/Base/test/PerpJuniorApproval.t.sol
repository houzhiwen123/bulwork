// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PerpJuniorToken} from "../src/perp/PerpJuniorToken.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract PerpJuniorApprovalTest is Test {
    address private constant CONTROLLER = address(0xCA11);
    address private constant RANDOM = address(0xBEEF);
    address private constant SPENDER = address(0xF00D);

    bytes4 private constant PRIME_APPROVAL = 0x397e327f;
    bytes4 private constant REVOKE_APPROVAL = 0x484685b0;
    bytes32 private constant APPROVAL_EVENT = keccak256("Approval(address,address,uint256)");

    MockERC20 private underlying;
    PerpToken private senior;
    PerpJuniorToken private junior;

    function setUp() public {
        underlying = new MockERC20("cbBTC", "cbBTC", 8);
        senior = new PerpToken("Senior", "SR", address(underlying), address(0xB0B), CONTROLLER, false, address(this));
        junior = new PerpJuniorToken("Junior", "JR", address(underlying), address(0xB0B), CONTROLLER, address(this));
    }

    function testPrimeAndRevokeSetExactAllowanceAndEmitApproval() public {
        vm.recordLogs();
        vm.prank(CONTROLLER);
        junior.primeApproval(SPENDER);
        _assertSingleApproval(type(uint256).max);
        assertEq(underlying.allowance(address(junior), SPENDER), type(uint256).max);

        vm.recordLogs();
        vm.prank(CONTROLLER);
        junior.revokeApproval(SPENDER);
        _assertSingleApproval(0);
        assertEq(underlying.allowance(address(junior), SPENDER), 0);
    }

    function testRepeatedPrimeAndRevokeRemainSuccessful() public {
        vm.startPrank(CONTROLLER);
        junior.primeApproval(SPENDER);
        junior.primeApproval(SPENDER);
        assertEq(underlying.allowance(address(junior), SPENDER), type(uint256).max);
        junior.revokeApproval(SPENDER);
        junior.revokeApproval(SPENDER);
        vm.stopPrank();
        assertEq(underlying.allowance(address(junior), SPENDER), 0);
    }

    function testOnlyCurrentControllerCanChangeAllowance() public {
        vm.prank(RANDOM);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        junior.primeApproval(SPENDER);
        assertEq(underlying.allowance(address(junior), SPENDER), 0);

        junior.updateController(RANDOM);
        vm.prank(CONTROLLER);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        junior.primeApproval(SPENDER);
        vm.prank(RANDOM);
        junior.primeApproval(SPENDER);
        assertEq(underlying.allowance(address(junior), SPENDER), type(uint256).max);
    }

    function testTrailingCalldataSucceedsButShortAndDirtyAddressRevertEmpty() public {
        bytes memory trailing = bytes.concat(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER), bytes32(uint256(123)));
        vm.prank(CONTROLLER);
        (bool success, bytes memory returndata) = address(junior).call(trailing);
        assertTrue(success);
        assertEq(returndata.length, 0);
        assertEq(underlying.allowance(address(junior), SPENDER), type(uint256).max);

        vm.prank(CONTROLLER);
        (success, returndata) = address(junior).call(abi.encodePacked(REVOKE_APPROVAL));
        assertFalse(success);
        assertEq(returndata.length, 0);
        assertEq(underlying.allowance(address(junior), SPENDER), type(uint256).max);

        bytes memory dirty = abi.encodePacked(REVOKE_APPROVAL, bytes32((uint256(1) << 255) | uint160(SPENDER)));
        vm.prank(CONTROLLER);
        (success, returndata) = address(junior).call(dirty);
        assertFalse(success);
        assertEq(returndata.length, 0);
        assertEq(underlying.allowance(address(junior), SPENDER), type(uint256).max);
    }

    function testZeroSpenderBubblesUnderlyingFailureAtomically() public {
        vm.prank(CONTROLLER);
        (bool success, bytes memory returndata) =
            address(junior).call(abi.encodeWithSelector(PRIME_APPROVAL, address(0)));
        assertFalse(success);
        assertGt(returndata.length, 0);
        assertEq(underlying.allowance(address(junior), address(0)), 0);
    }

    function testSeniorDoesNotExposeJuniorApprovalSelectors() public {
        vm.prank(CONTROLLER);
        (bool success, bytes memory returndata) = address(senior).call(abi.encodeWithSelector(PRIME_APPROVAL, SPENDER));
        assertFalse(success);
        assertEq(returndata.length, 0);

        vm.prank(CONTROLLER);
        (success, returndata) = address(senior).call(abi.encodeWithSelector(REVOKE_APPROVAL, SPENDER));
        assertFalse(success);
        assertEq(returndata.length, 0);
    }

    function _assertSingleApproval(uint256 expectedAmount) private {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, address(underlying));
        assertEq(logs[0].topics.length, 3);
        assertEq(logs[0].topics[0], APPROVAL_EVENT);
        assertEq(address(uint160(uint256(logs[0].topics[1]))), address(junior));
        assertEq(address(uint160(uint256(logs[0].topics[2]))), SPENDER);
        assertEq(abi.decode(logs[0].data, (uint256)), expectedAmount);
    }
}
