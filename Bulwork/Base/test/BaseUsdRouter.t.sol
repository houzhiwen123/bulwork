// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockRouterPerp, MockRouterController, MockRouterVault, MockRouterStrategy} from "./SingleAssetRouter.t.sol";
import {BaseUsdRouter} from "../src/router/BaseUsdRouter.sol";
import {ISingleAssetRouter} from "../src/interfaces/ISingleAssetRouter.sol";

contract BaseRouterControllerFixture is MockRouterController {
    constructor(MockERC20 token, MockRouterPerp perp_) MockRouterController(token, perp_) {}

    function systemDeviations() external pure returns (uint256, uint256) {
        return (110, 95);
    }
}

contract BaseUsdRouterTest is Test {
    MockERC20 private usd;
    MockRouterVault private vault;
    MockRouterStrategy private strategy;
    BaseUsdRouter private router;
    address private constant USER = address(0xBEEF);

    function setUp() public {
        usd = new MockERC20("USD", "USD", 6);
        MockERC20 btc = new MockERC20("BTC", "BTC", 8);
        MockRouterPerp perp = new MockRouterPerp();
        vault = new MockRouterVault(usd, btc, perp, address(new BaseRouterControllerFixture(btc, perp)));
        strategy = new MockRouterStrategy(usd, btc);
        router = new BaseUsdRouter();
        perp.setReserveValue(1e8);
        perp.mint(address(vault), 1e8);
        usd.mint(address(vault), 1e6);
        usd.mint(USER, 100e6);
        vm.startPrank(USER);
        usd.approve(address(router), 100e6);
        vault.approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    function testInclusiveRangesAndOneUnitRollback() public {
        BaseUsdRouter.DRSlippage memory lim =
            BaseUsdRouter.DRSlippage(BaseUsdRouter.Range(100, 110), BaseUsdRouter.Range(95, 105));
        vm.startPrank(USER);
        lim.subDR.upper--;
        vm.expectRevert(ISingleAssetRouter.SlippageTooHigh.selector);
        router.depositUsd(address(vault), address(strategy), 100e6, 1, 0, true, lim);
        assertEq(usd.balanceOf(USER), 100e6);
        assertEq(usd.allowance(USER, address(router)), 100e6);
        lim.subDR.upper++;
        uint256 notes = router.depositUsd(address(vault), address(strategy), 100e6, 1, 0, true, lim);
        assertEq(vault.balanceOf(USER), notes);
        lim.vmDR.lower++;
        vm.expectRevert(ISingleAssetRouter.SlippageTooHigh.selector);
        router.redeemUsd(address(vault), address(strategy), notes, 1, false, true, lim);
        assertEq(vault.balanceOf(USER), notes);
        lim.vmDR.lower--;
        uint256 before = usd.balanceOf(USER);
        uint256 out = router.redeemUsd(address(vault), address(strategy), notes, 1, false, true, lim);
        assertEq(usd.balanceOf(USER) - before, out);
        assertEq(vault.balanceOf(USER), 0);
        vm.stopPrank();
    }
}
