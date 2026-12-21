// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

interface ITargetControllerOraclePriority {
    function owner() external view returns (address);
    function underlyingOracle() external view returns (address);
    function lastRebalanceTimestampSec() external view returns (uint64);
    function rebalanceFreqSec() external view returns (uint32);
    function rebalanceWindowOffsetSec() external view returns (uint32);
    function updateRebalanceWindow(uint32 freq, uint32 offset, uint32 length) external;
    function pauseSystemOps(bool paused) external;
    function rebalance() external;
}

interface ITargetCachedOracleFeed {
    function FEED() external view returns (address);
}

contract ControllerOraclePriorityProbe is Test {
    address private constant TARGET_CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;

    bytes4 private constant ORACLE_CALL_FAILURE = bytes4(keccak256("OracleCallFailure()"));
    bytes4 private constant LAST_REBALANCE_TOO_RECENT = bytes4(keccak256("LastRebalanceTooRecent()"));
    bytes4 private constant OUT_OF_REBALANCE_WINDOW = bytes4(keccak256("OutOfRebalanceWindow()"));
    bytes4 private constant SYSTEM_OPS_PAUSED = bytes4(keccak256("SystemOpsPaused()"));

    ITargetControllerOraclePriority private target;
    address private owner;
    address private feed;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc, 54_990_962);
        target = ITargetControllerOraclePriority(TARGET_CONTROLLER);
        owner = target.owner();
        feed = ITargetCachedOracleFeed(target.underlyingOracle()).FEED();
        vm.mockCallRevert(
            feed, abi.encodeWithSignature("latestRoundData()"), abi.encodeWithSelector(ORACLE_CALL_FAILURE)
        );
    }

    function testTargetRebalanceChecksPauseWindowAndCooldownBeforeOracle() public {
        if (address(target) == address(0)) vm.skip(true, "BASE_RPC_URL unset");

        assertEq(_rebalanceSelector(), LAST_REBALANCE_TOO_RECENT, "current cooldown priority");

        uint64 last = target.lastRebalanceTimestampSec();
        uint32 freq = target.rebalanceFreqSec();
        uint32 offset = target.rebalanceWindowOffsetSec();
        vm.warp(uint256(last) + freq);
        assertEq(_rebalanceSelector(), ORACLE_CALL_FAILURE, "oracle after cooldown boundary");

        vm.prank(owner);
        target.updateRebalanceWindow(freq, offset, 3_600);
        vm.warp(uint256(last) + freq + 3_600);
        assertEq(_rebalanceSelector(), OUT_OF_REBALANCE_WINDOW, "window priority");

        vm.prank(owner);
        target.pauseSystemOps(true);
        assertEq(_rebalanceSelector(), SYSTEM_OPS_PAUSED, "pause priority");
    }

    function _rebalanceSelector() private returns (bytes4 selector) {
        (bool success, bytes memory returndata) = TARGET_CONTROLLER.call(abi.encodeWithSignature("rebalance()"));
        assertFalse(success, "probe expected revert");
        assertGe(returndata.length, 4, "missing selector");
        assembly ("memory-safe") {
            selector := mload(add(returndata, 0x20))
        }
    }
}
