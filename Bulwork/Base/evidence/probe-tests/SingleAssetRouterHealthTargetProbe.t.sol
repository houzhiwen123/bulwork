// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

contract UnhealthySingleAssetStrategy {
    function isHealthy() external pure returns (bool) {
        return false;
    }
}

/// @notice Target-bytecode probes on a local Base fork. The unusable vault
/// proves the optional health guard precedes every Vault interaction.
contract SingleAssetRouterHealthTargetProbe is Test {
    address private constant TARGET = 0x8e868C1f8F82b84a6B0D19d235d50c47b253559f;
    bytes4 private constant DEPOSIT_USD = 0xce999bb0;
    bytes4 private constant REDEEM_USD = 0xbc944eae;
    bytes4 private constant SWAP_UNAVAILABLE = 0xc9f488c6;
    address private constant UNUSABLE_VAULT = address(0xDEAD);

    UnhealthySingleAssetStrategy private strategy;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpc, 54_990_962);
        strategy = new UnhealthySingleAssetStrategy();
    }

    function testDepositHealthFailurePrecedesVaultAndReturnsExactSelector() public {
        bytes memory callData =
            abi.encodeWithSelector(DEPOSIT_USD, UNUSABLE_VAULT, address(strategy), 1, 0, 0, true);
        (bool ok, bytes memory result) = TARGET.call(callData);

        assertFalse(ok);
        assertEq(result, abi.encodeWithSelector(SWAP_UNAVAILABLE));
    }

    function testRedeemHealthFailurePrecedesVaultAndReturnsExactSelector() public {
        bytes memory callData =
            abi.encodeWithSelector(REDEEM_USD, UNUSABLE_VAULT, address(strategy), 1, 0, true, true);
        (bool ok, bytes memory result) = TARGET.call(callData);

        assertFalse(ok);
        assertEq(result, abi.encodeWithSelector(SWAP_UNAVAILABLE));
    }
}
