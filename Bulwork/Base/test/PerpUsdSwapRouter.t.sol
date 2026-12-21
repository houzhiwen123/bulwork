// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PerpUsdSwapRouter, SwapRouterFeePerc} from "../src/router/PerpUsdSwapRouter.sol";

contract LocalSwapToken is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address account, uint256 amount) external {
        _mint(account, amount);
    }

    function burnFrom(address account, uint256 amount) external {
        _burn(account, amount);
    }
}

contract LocalSwapController {
    LocalSwapToken public immutable underlying;
    LocalSwapToken public immutable perpSr;
    LocalSwapToken public immutable perpJr;

    uint256 public srMintOut;
    uint256 public jrMintOut;
    uint256 public redeemOut;
    uint256 public lastSrMintIn;
    uint256 public lastJrMintIn;
    uint256 public lastSrRedeemIn;
    uint256 public lastJrRedeemIn;
    uint256 public mintCalls;
    uint256 public redeemCalls;

    constructor(LocalSwapToken underlying_, LocalSwapToken perpSr_, LocalSwapToken perpJr_) {
        underlying = underlying_;
        perpSr = perpSr_;
        perpJr = perpJr_;
    }

    function configureMint(uint256 srOut, uint256 jrOut) external {
        srMintOut = srOut;
        jrMintOut = jrOut;
    }

    function configureRedeem(uint256 output) external {
        redeemOut = output;
    }

    function flashMint2(uint256 srIn, uint256 jrIn, uint256, uint256)
        external
        returns (uint256, uint256, SwapRouterFeePerc memory, SwapRouterFeePerc memory)
    {
        ++mintCalls;
        lastSrMintIn = srIn;
        lastJrMintIn = jrIn;
        underlying.transferFrom(msg.sender, address(this), srIn + jrIn);
        perpSr.mint(msg.sender, srMintOut);
        perpJr.mint(msg.sender, jrMintOut);
        return (srMintOut, jrMintOut, SwapRouterFeePerc(0, 0), SwapRouterFeePerc(0, 0));
    }

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256)
        external
        returns (uint256, SwapRouterFeePerc memory, SwapRouterFeePerc memory)
    {
        ++redeemCalls;
        lastSrRedeemIn = srIn;
        lastJrRedeemIn = jrIn;
        if (srIn != 0) perpSr.burnFrom(msg.sender, srIn);
        if (jrIn != 0) perpJr.burnFrom(msg.sender, jrIn);
        underlying.mint(msg.sender, redeemOut);
        return (redeemOut, SwapRouterFeePerc(0, 0), SwapRouterFeePerc(0, 0));
    }
}

contract LocalSwapDex {
    bool public healthy = true;
    bool public revertHealth;
    uint256 public tradeOut;
    uint256 public maxSpend = type(uint256).max;
    uint256 public tradeCalls;
    address public lastSellToken;
    address public lastBuyToken;
    uint256 public lastSellAmt;

    function configure(uint256 output, uint256 maxSpend_) external {
        tradeOut = output;
        maxSpend = maxSpend_;
    }

    function setHealthy(bool value) external {
        healthy = value;
    }

    function setRevertHealth(bool value) external {
        revertHealth = value;
    }

    function isHealthy() external view returns (bool) {
        if (revertHealth) revert("HEALTH_CALLED");
        return healthy;
    }

    function trade(address sellToken, address buyToken, uint256 sellAmt) external returns (uint256) {
        ++tradeCalls;
        lastSellToken = sellToken;
        lastBuyToken = buyToken;
        lastSellAmt = sellAmt;
        uint256 spent = sellAmt < maxSpend ? sellAmt : maxSpend;
        IERC20(sellToken).transferFrom(msg.sender, address(this), spent);
        LocalSwapToken(buyToken).mint(msg.sender, tradeOut);
        return tradeOut;
    }
}

contract PerpUsdSwapRouterTest is Test {
    PerpUsdSwapRouter private router;
    LocalSwapToken private usd;
    LocalSwapToken private underlying;
    LocalSwapToken private perpSr;
    LocalSwapToken private perpJr;
    LocalSwapController private controller;
    LocalSwapDex private dex;

    function setUp() public {
        router = new PerpUsdSwapRouter();
        usd = new LocalSwapToken("USD", "USD");
        underlying = new LocalSwapToken("Underlying", "UND");
        perpSr = new LocalSwapToken("Perp SR", "PSR");
        perpJr = new LocalSwapToken("Perp JR", "PJR");
        controller = new LocalSwapController(underlying, perpSr, perpJr);
        dex = new LocalSwapDex();
        usd.approve(address(router), type(uint256).max);
        perpSr.approve(address(router), type(uint256).max);
        perpJr.approve(address(router), type(uint256).max);
    }

    function testSeniorSwapBothDirectionsAndApprovalsCleared() external {
        usd.mint(address(this), 1_000);
        dex.configure(400, type(uint256).max);
        controller.configureMint(777, 0);

        assertEq(
            router.swapUsdToPerp(
                address(usd),
                address(perpSr),
                address(underlying),
                address(controller),
                address(dex),
                1_000,
                777,
                true,
                false
            ),
            777
        );
        assertEq(controller.lastSrMintIn(), 400);
        assertEq(controller.lastJrMintIn(), 0);
        assertEq(usd.allowance(address(router), address(dex)), 0);
        assertEq(underlying.allowance(address(router), address(controller)), 0);

        controller.configureRedeem(300);
        dex.configure(650, type(uint256).max);
        assertEq(
            router.swapPerpToUsd(
                address(perpSr),
                address(usd),
                address(underlying),
                address(controller),
                address(dex),
                777,
                650,
                true,
                false
            ),
            650
        );
        assertEq(controller.lastSrRedeemIn(), 777);
        assertEq(controller.lastJrRedeemIn(), 0);
        assertEq(usd.balanceOf(address(this)), 650);
    }

    function testJuniorSideSelectionBothDirections() external {
        usd.mint(address(this), 1_000);
        dex.configure(400, type(uint256).max);
        controller.configureMint(0, 555);
        assertEq(
            router.swapUsdToPerp(
                address(usd),
                address(perpJr),
                address(underlying),
                address(controller),
                address(dex),
                1_000,
                555,
                false,
                false
            ),
            555
        );
        assertEq(controller.lastSrMintIn(), 0);
        assertEq(controller.lastJrMintIn(), 400);

        controller.configureRedeem(250);
        dex.configure(600, type(uint256).max);
        assertEq(
            router.swapPerpToUsd(
                address(perpJr),
                address(usd),
                address(underlying),
                address(controller),
                address(dex),
                555,
                600,
                false,
                false
            ),
            600
        );
        assertEq(controller.lastSrRedeemIn(), 0);
        assertEq(controller.lastJrRedeemIn(), 555);
    }

    function testHealthFailurePrecedesInputTransferAndFalseSkipsCall() external {
        dex.setHealthy(false);
        vm.expectRevert(PerpUsdSwapRouter.SwapUnavailable.selector);
        router.swapUsdToPerp(
            address(usd), address(perpSr), address(underlying), address(controller), address(dex), 1_000, 0, true, true
        );

        dex.setRevertHealth(true);
        usd.mint(address(this), 1_000);
        dex.configure(400, type(uint256).max);
        controller.configureMint(777, 0);
        assertEq(
            router.swapUsdToPerp(
                address(usd),
                address(perpSr),
                address(underlying),
                address(controller),
                address(dex),
                1_000,
                0,
                true,
                false
            ),
            777
        );
    }

    function testMinOutInclusiveAndPlusOneRollsBack() external {
        usd.mint(address(this), 2_000);
        dex.configure(400, type(uint256).max);
        controller.configureMint(777, 0);
        assertEq(
            router.swapUsdToPerp(
                address(usd),
                address(perpSr),
                address(underlying),
                address(controller),
                address(dex),
                1_000,
                777,
                true,
                false
            ),
            777
        );

        uint256 usdBefore = usd.balanceOf(address(this));
        uint256 perpBefore = perpSr.balanceOf(address(this));
        vm.expectRevert(PerpUsdSwapRouter.SlippageTooHigh.selector);
        router.swapUsdToPerp(
            address(usd),
            address(perpSr),
            address(underlying),
            address(controller),
            address(dex),
            1_000,
            778,
            true,
            false
        );
        assertEq(usd.balanceOf(address(this)), usdBefore);
        assertEq(perpSr.balanceOf(address(this)), perpBefore);
    }

    function testZeroInputStillCallsDexControllerAndOutputTransferPath() external {
        dex.configure(0, type(uint256).max);
        controller.configureMint(0, 0);
        assertEq(
            router.swapUsdToPerp(
                address(usd), address(perpSr), address(underlying), address(controller), address(dex), 0, 0, true, false
            ),
            0
        );
        assertEq(dex.tradeCalls(), 1);
        assertEq(controller.mintCalls(), 1);

        assertEq(
            router.swapPerpToUsd(
                address(perpSr), address(usd), address(underlying), address(controller), address(dex), 0, 0, true, false
            ),
            0
        );
        assertEq(dex.tradeCalls(), 2);
        assertEq(controller.redeemCalls(), 1);
    }

    function testPartialFillsRefundOnlyCurrentCallAndClearAllowances() external {
        usd.mint(address(router), 13);
        underlying.mint(address(router), 19);
        perpSr.mint(address(router), 17);
        usd.mint(address(this), 1_000);
        dex.configure(400, 600);
        controller.configureMint(777, 0);
        router.swapUsdToPerp(
            address(usd),
            address(perpSr),
            address(underlying),
            address(controller),
            address(dex),
            1_000,
            777,
            true,
            false
        );
        assertEq(usd.balanceOf(address(this)), 400);
        assertEq(usd.balanceOf(address(router)), 13);
        assertEq(usd.allowance(address(router), address(dex)), 0);

        perpSr.mint(address(this), 900);
        controller.configureRedeem(300);
        dex.configure(650, 200);
        router.swapPerpToUsd(
            address(perpSr), address(usd), address(underlying), address(controller), address(dex), 900, 650, true, false
        );
        assertEq(underlying.balanceOf(address(this)), 100);
        assertEq(underlying.balanceOf(address(router)), 19);
        assertEq(perpSr.balanceOf(address(router)), 17);
        assertEq(underlying.allowance(address(router), address(dex)), 0);
        assertEq(perpSr.allowance(address(router), address(controller)), 0);
    }
}
