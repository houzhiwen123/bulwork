// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {UsdVault} from "../src/vault/UsdVault.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPriceOracle} from "./mocks/MockPriceOracle.sol";
import {MockUsdVaultController} from "./mocks/MockUsdVaultController.sol";

/// @notice LOCAL-CLEANROOM regression for the target-confirmed direct Vault
/// health guard. This does not infer any target behavior for an unconfigured
/// legacy local fixture; production deployments use initExecution.
contract UsdVaultDepositHealthTest is Test {
    address private constant USER = address(0xA11CE);

    function testUnhealthyStrategyBlocksZeroAndPositiveDepositAtomically() public {
        MockERC20 usd = new MockERC20("USD", "USD", 6);
        MockERC20 perpSr = new MockERC20("SR", "SR", 8);
        MockERC20 underlying = new MockERC20("BTC", "BTC", 8);
        MockPriceOracle oracle = new MockPriceOracle(1e18);
        MockUsdVaultController controller = new MockUsdVaultController(address(oracle));
        DepositHealthStrategy strategy = new DepositHealthStrategy(false);

        UsdVault implementation = new UsdVault();
        UsdVault vault = UsdVault(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(
                        UsdVault.initExecution,
                        (
                            "USD Vault",
                            "USDV",
                            address(usd),
                            address(perpSr),
                            address(underlying),
                            address(controller),
                            address(strategy),
                            address(oracle),
                            address(this)
                        )
                    )
                )
            )
        );

        usd.mint(USER, 100);
        perpSr.mint(USER, 100);
        vm.startPrank(USER);
        usd.approve(address(vault), type(uint256).max);
        perpSr.approve(address(vault), type(uint256).max);
        vm.stopPrank();

        bytes32 beforeState = keccak256(
            abi.encode(usd.balanceOf(USER), perpSr.balanceOf(USER), vault.balanceOf(USER), vault.totalSupply())
        );
        bytes memory expected = abi.encodeWithSelector(UsdVault.OpUnavailable.selector, "strategy");

        vm.prank(USER);
        vm.expectRevert(expected);
        vault.deposit(0, 0);
        vm.prank(USER);
        vm.expectRevert(expected);
        vault.deposit(1, 1);

        assertEq(
            keccak256(
                abi.encode(usd.balanceOf(USER), perpSr.balanceOf(USER), vault.balanceOf(USER), vault.totalSupply())
            ),
            beforeState,
            "unhealthy deposit must not move assets or notes"
        );
    }
}

contract DepositHealthStrategy {
    bool private immutable _healthy;

    constructor(bool healthy_) {
        _healthy = healthy_;
    }

    function isHealthy() external view returns (bool) {
        return _healthy;
    }
}
