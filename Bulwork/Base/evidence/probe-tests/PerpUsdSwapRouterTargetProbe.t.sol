// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

struct SwapFeePerc {
    uint256 totalFeePerc;
    uint256 protocolFeePerc;
}

interface ITargetPerpUsdSwapRouter {
    function swapPerpToUsd(
        address perp,
        address usd,
        address underlying,
        address controller,
        address strategy,
        uint256 perpAmtIn,
        uint256 minUsdOut,
        bool isPerpSrVault,
        bool healthCheck
    ) external returns (uint256 usdAmtOut);

    function swapUsdToPerp(
        address usd,
        address perp,
        address underlying,
        address controller,
        address strategy,
        uint256 usdAmtIn,
        uint256 minPerpOut,
        bool isPerpSrVault,
        bool healthCheck
    ) external returns (uint256 perpAmtOut);
}

contract SwapProbeToken is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address account, uint256 amount) external {
        _mint(account, amount);
    }

    function burnFrom(address account, uint256 amount) external {
        _burn(account, amount);
    }
}

contract SwapProbeController {
    SwapProbeToken public immutable underlying;
    SwapProbeToken public immutable perpSr;
    SwapProbeToken public immutable perpJr;

    uint256 public srMintOut;
    uint256 public jrMintOut;
    uint256 public redeemOut;
    uint256 public lastSrMintIn;
    uint256 public lastJrMintIn;
    uint256 public lastSrRedeemIn;
    uint256 public lastJrRedeemIn;
    uint256 public lastMinSrOut;
    uint256 public lastMinJrOut;
    uint256 public lastMinUnderlyingOut;
    bool public mintOutputs = true;

    constructor(SwapProbeToken underlying_, SwapProbeToken perpSr_, SwapProbeToken perpJr_) {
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

    function setMintOutputs(bool value) external {
        mintOutputs = value;
    }

    function flashMint2(uint256 srIn, uint256 jrIn, uint256 minSrOut, uint256 minJrOut)
        external
        returns (uint256, uint256, SwapFeePerc memory, SwapFeePerc memory)
    {
        lastSrMintIn = srIn;
        lastJrMintIn = jrIn;
        lastMinSrOut = minSrOut;
        lastMinJrOut = minJrOut;
        underlying.transferFrom(msg.sender, address(this), srIn + jrIn);
        if (mintOutputs && srMintOut != 0) perpSr.mint(msg.sender, srMintOut);
        if (mintOutputs && jrMintOut != 0) perpJr.mint(msg.sender, jrMintOut);
        return (srMintOut, jrMintOut, SwapFeePerc(0, 0), SwapFeePerc(0, 0));
    }

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256 minUnderlyingOut)
        external
        returns (uint256, SwapFeePerc memory, SwapFeePerc memory)
    {
        lastSrRedeemIn = srIn;
        lastJrRedeemIn = jrIn;
        lastMinUnderlyingOut = minUnderlyingOut;
        if (srIn != 0) perpSr.burnFrom(msg.sender, srIn);
        if (jrIn != 0) perpJr.burnFrom(msg.sender, jrIn);
        if (mintOutputs && redeemOut != 0) underlying.mint(msg.sender, redeemOut);
        return (redeemOut, SwapFeePerc(0, 0), SwapFeePerc(0, 0));
    }
}

contract SwapProbeDex {
    bool public healthy = true;
    bool public revertHealth;
    uint256 public tradeOut;
    address public lastSellToken;
    address public lastBuyToken;
    uint256 public lastSellAmt;
    uint256 public tradeCalls;
    bool public mintOutput = true;
    uint256 public maxSpend = type(uint256).max;

    function setHealthy(bool value) external {
        healthy = value;
    }

    function setRevertHealth(bool value) external {
        revertHealth = value;
    }

    function setTradeOut(uint256 value) external {
        tradeOut = value;
    }

    function setMintOutput(bool value) external {
        mintOutput = value;
    }

    function setMaxSpend(uint256 value) external {
        maxSpend = value;
    }

    function isHealthy() external view returns (bool) {
        if (revertHealth) revert("HEALTH_CALLED");
        return healthy;
    }

    function trade(address sellToken, address buyToken, uint256 sellAmt) external returns (uint256 buyAmt) {
        lastSellToken = sellToken;
        lastBuyToken = buyToken;
        lastSellAmt = sellAmt;
        ++tradeCalls;
        uint256 spent = sellAmt < maxSpend ? sellAmt : maxSpend;
        IERC20(sellToken).transferFrom(msg.sender, address(this), spent);
        if (mintOutput && tradeOut != 0) SwapProbeToken(buyToken).mint(msg.sender, tradeOut);
        return tradeOut;
    }
}

contract PerpUsdSwapRouterTargetProbe is Test {
    ITargetPerpUsdSwapRouter private constant TARGET =
        ITargetPerpUsdSwapRouter(0x1825A3df923A162fC57EE60A4CdE135157a26e06);

    SwapProbeToken private usd;
    SwapProbeToken private underlying;
    SwapProbeToken private perpSr;
    SwapProbeToken private perpJr;
    SwapProbeController private controller;
    SwapProbeDex private dex;

    bytes4 private constant SLIPPAGE_TOO_HIGH = bytes4(keccak256("SlippageTooHigh()"));
    bytes4 private constant SWAP_UNAVAILABLE = bytes4(keccak256("SwapUnavailable()"));

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), 54_990_962);
        usd = new SwapProbeToken("USD", "USD");
        underlying = new SwapProbeToken("Underlying", "UND");
        perpSr = new SwapProbeToken("Perp SR", "PSR");
        perpJr = new SwapProbeToken("Perp JR", "PJR");
        controller = new SwapProbeController(underlying, perpSr, perpJr);
        dex = new SwapProbeDex();
        usd.approve(address(TARGET), type(uint256).max);
        perpSr.approve(address(TARGET), type(uint256).max);
        perpJr.approve(address(TARGET), type(uint256).max);
    }

    function testTargetSwapUsdToSeniorPerp() external {
        usd.mint(address(this), 1_000);
        dex.setTradeOut(400);
        controller.configureMint(777, 0);

        uint256 output = TARGET.swapUsdToPerp(
            address(usd),
            address(perpSr),
            address(underlying),
            address(controller),
            address(dex),
            1_000,
            700,
            true,
            false
        );

        assertEq(output, 777);
        assertEq(perpSr.balanceOf(address(this)), 777);
        assertEq(controller.lastSrMintIn(), 400);
        assertEq(controller.lastJrMintIn(), 0);
        assertEq(dex.lastSellAmt(), 1_000);
    }

    function testTargetSwapSeniorPerpToUsd() external {
        perpSr.mint(address(this), 900);
        controller.configureRedeem(300);
        dex.setTradeOut(650);

        uint256 output = TARGET.swapPerpToUsd(
            address(perpSr), address(usd), address(underlying), address(controller), address(dex), 900, 600, true, false
        );

        assertEq(output, 650);
        assertEq(usd.balanceOf(address(this)), 650);
        assertEq(controller.lastSrRedeemIn(), 900);
        assertEq(controller.lastJrRedeemIn(), 0);
        assertEq(dex.lastSellAmt(), 300);
    }

    function testTargetJuniorSideSelectionBothDirections() external {
        usd.mint(address(this), 1_000);
        dex.setTradeOut(400);
        controller.configureMint(0, 555);

        uint256 perpOut = TARGET.swapUsdToPerp(
            address(usd),
            address(perpJr),
            address(underlying),
            address(controller),
            address(dex),
            1_000,
            555,
            false,
            false
        );
        assertEq(perpOut, 555);
        assertEq(controller.lastSrMintIn(), 0);
        assertEq(controller.lastJrMintIn(), 400);

        controller.configureRedeem(250);
        dex.setTradeOut(600);
        uint256 usdOut = TARGET.swapPerpToUsd(
            address(perpJr),
            address(usd),
            address(underlying),
            address(controller),
            address(dex),
            555,
            600,
            false,
            false
        );
        assertEq(usdOut, 600);
        assertEq(controller.lastSrRedeemIn(), 0);
        assertEq(controller.lastJrRedeemIn(), 555);
    }

    function testTargetMinOutIsInclusiveAndPlusOneRollsBackUsdToPerp() external {
        usd.mint(address(this), 2_000);
        dex.setTradeOut(400);
        controller.configureMint(777, 0);

        uint256 exact = TARGET.swapUsdToPerp(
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
        assertEq(exact, 777);

        uint256 usdBefore = usd.balanceOf(address(this));
        uint256 perpBefore = perpSr.balanceOf(address(this));
        vm.expectRevert(SLIPPAGE_TOO_HIGH);
        TARGET.swapUsdToPerp(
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

    function testTargetMinOutIsInclusiveAndPlusOneRollsBackPerpToUsd() external {
        perpSr.mint(address(this), 1_800);
        controller.configureRedeem(300);
        dex.setTradeOut(650);

        uint256 exact = TARGET.swapPerpToUsd(
            address(perpSr), address(usd), address(underlying), address(controller), address(dex), 900, 650, true, false
        );
        assertEq(exact, 650);

        uint256 perpBefore = perpSr.balanceOf(address(this));
        uint256 usdBefore = usd.balanceOf(address(this));
        vm.expectRevert(SLIPPAGE_TOO_HIGH);
        TARGET.swapPerpToUsd(
            address(perpSr), address(usd), address(underlying), address(controller), address(dex), 900, 651, true, false
        );
        assertEq(perpSr.balanceOf(address(this)), perpBefore);
        assertEq(usd.balanceOf(address(this)), usdBefore);
    }

    function testTargetHealthFailurePrecedesInputTransfer() external {
        dex.setHealthy(false);
        vm.expectRevert(SWAP_UNAVAILABLE);
        TARGET.swapUsdToPerp(
            address(usd), address(perpSr), address(underlying), address(controller), address(dex), 1_000, 0, true, true
        );

        vm.expectRevert(SWAP_UNAVAILABLE);
        TARGET.swapPerpToUsd(
            address(perpSr), address(usd), address(underlying), address(controller), address(dex), 900, 0, true, true
        );
    }

    function testTargetHealthCheckFalseSkipsStrategyHealthCall() external {
        dex.setRevertHealth(true);
        usd.mint(address(this), 1_000);
        dex.setTradeOut(400);
        controller.configureMint(777, 0);
        assertEq(
            TARGET.swapUsdToPerp(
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

    function testTargetSlippageCheckPrecedesOutputTransfer() external {
        usd.mint(address(this), 1_000);
        dex.setTradeOut(400);
        controller.configureMint(777, 0);
        controller.setMintOutputs(false);
        vm.expectRevert(SLIPPAGE_TOO_HIGH);
        TARGET.swapUsdToPerp(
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

        controller.setMintOutputs(true);
        perpSr.mint(address(this), 900);
        controller.configureRedeem(300);
        dex.setTradeOut(650);
        dex.setMintOutput(false);
        vm.expectRevert(SLIPPAGE_TOO_HIGH);
        TARGET.swapPerpToUsd(
            address(perpSr), address(usd), address(underlying), address(controller), address(dex), 900, 651, true, false
        );
    }

    function testTargetZeroInputStillCallsDexAndController() external {
        controller.configureMint(0, 0);
        dex.setTradeOut(0);
        assertEq(
            TARGET.swapUsdToPerp(
                address(usd), address(perpSr), address(underlying), address(controller), address(dex), 0, 0, true, false
            ),
            0
        );
        assertEq(dex.tradeCalls(), 1);

        assertEq(
            TARGET.swapPerpToUsd(
                address(perpSr), address(usd), address(underlying), address(controller), address(dex), 0, 0, true, false
            ),
            0
        );
        assertEq(dex.tradeCalls(), 2);
    }

    function testTargetPartialFillResidualsStayOnRouter() external {
        usd.mint(address(this), 1_000);
        dex.setMaxSpend(600);
        dex.setTradeOut(400);
        controller.configureMint(777, 0);
        assertEq(
            TARGET.swapUsdToPerp(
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
        assertEq(usd.balanceOf(address(TARGET)), 400);

        perpSr.mint(address(this), 900);
        controller.configureRedeem(300);
        dex.setMaxSpend(200);
        dex.setTradeOut(650);
        assertEq(
            TARGET.swapPerpToUsd(
                address(perpSr),
                address(usd),
                address(underlying),
                address(controller),
                address(dex),
                900,
                650,
                true,
                false
            ),
            650
        );
        assertEq(underlying.balanceOf(address(TARGET)), 100);
    }
}
