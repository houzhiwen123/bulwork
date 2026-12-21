// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IDexStrategy} from "../src/interfaces/IDexStrategy.sol";
import {IPairRouter} from "../src/interfaces/IPairRouter.sol";
import {PairRouter} from "../src/router/PairRouter.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract PairControllerMock {
    MockERC20 public immutable underlying;
    MockERC20 public immutable sr;
    MockERC20 public immutable jr;
    uint256 public subDR = 1_040_088_606_506_973_317;
    uint256 public vmDR = 1_002_894_667_332_216_205;

    constructor(MockERC20 underlying_, MockERC20 sr_, MockERC20 jr_) {
        underlying = underlying_;
        sr = sr_;
        jr = jr_;
    }

    function setDeviations(uint256 subDr, uint256 vmDr) external {
        subDR = subDr;
        vmDR = vmDr;
    }

    function perpSr() external view returns (address) {
        return address(sr);
    }

    function perpJr() external view returns (address) {
        return address(jr);
    }

    function flashMint2(uint256 srUnderlying, uint256 jrUnderlying, uint256, uint256)
        external
        returns (
            uint256 srOut,
            uint256 jrOut,
            IPairControllerTest.FeePerc memory srFee,
            IPairControllerTest.FeePerc memory jrFee
        )
    {
        uint256 total = srUnderlying + jrUnderlying;
        srFee = IPairControllerTest.FeePerc({totalFeePerc: 0, protocolFeePerc: 0});
        jrFee = IPairControllerTest.FeePerc({totalFeePerc: 0, protocolFeePerc: 0});
        if (total != 0) underlying.transferFrom(msg.sender, address(this), total);
        if (srUnderlying != 0) {
            sr.mint(msg.sender, srUnderlying);
            srOut = srUnderlying;
        }
        if (jrUnderlying != 0) {
            jr.mint(msg.sender, jrUnderlying);
            jrOut = jrUnderlying;
        }
    }

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256 minUnderlyingOut)
        external
        returns (
            uint256 underlyingOut,
            IPairControllerTest.FeePerc memory srFee,
            IPairControllerTest.FeePerc memory jrFee
        )
    {
        srFee = IPairControllerTest.FeePerc({totalFeePerc: 0, protocolFeePerc: 0});
        jrFee = IPairControllerTest.FeePerc({totalFeePerc: 0, protocolFeePerc: 0});
        if (srIn != 0) sr.transferFrom(msg.sender, address(this), srIn);
        if (jrIn != 0) jr.transferFrom(msg.sender, address(this), jrIn);
        underlyingOut = srIn + jrIn;
        require(underlyingOut >= minUnderlyingOut, "min underlying");
        if (underlyingOut != 0) underlying.mint(msg.sender, underlyingOut);
    }

    function systemDeviations() external view returns (uint256, uint256) {
        return (subDR, vmDR);
    }
}

interface IPairControllerTest {
    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }
}

contract PairUsdVaultMock is ERC20 {
    error MockUpkeepFailure();

    MockERC20 public immutable usdToken;
    MockERC20 public immutable underlyingToken;
    MockERC20 public immutable srToken;
    address public immutable controller;
    uint256 public immutable retainedUsd;
    bool public upkeepShouldRevert;
    uint256 public upkeepCalls;

    constructor(MockERC20 usd_, MockERC20 underlying_, MockERC20 sr_, address controller_, uint256 retainedUsd_)
        ERC20("Pair USD Notes", "pUSD")
    {
        usdToken = usd_;
        underlyingToken = underlying_;
        srToken = sr_;
        controller = controller_;
        retainedUsd = retainedUsd_;
    }

    function usd() external view returns (address) {
        return address(usdToken);
    }

    function underlying() external view returns (address) {
        return address(underlyingToken);
    }

    function perpSr() external view returns (address) {
        return address(srToken);
    }

    function perpController() external view returns (address) {
        return controller;
    }

    function deposit(uint256 usdMax, uint256 srMax) external returns (uint256 notesMinted) {
        uint256 usdIn = usdMax > retainedUsd ? usdMax - retainedUsd : 0;
        if (usdIn != 0) usdToken.transferFrom(msg.sender, address(this), usdIn);
        if (srMax != 0) srToken.transferFrom(msg.sender, address(this), srMax);
        notesMinted = usdIn + srMax;
        _mint(msg.sender, notesMinted);
    }

    function mintNotes(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setUpkeepShouldRevert(bool value) external {
        upkeepShouldRevert = value;
    }

    function upkeep() external {
        if (upkeepShouldRevert) revert MockUpkeepFailure();
        upkeepCalls++;
    }

    function redeem(uint256 notes) external returns (uint256 usdOut, uint256 srOut) {
        _burn(msg.sender, notes);
        usdOut = notes;
        srOut = notes * 2;
        if (usdOut != 0) usdToken.mint(msg.sender, usdOut);
        if (srOut != 0) srToken.mint(msg.sender, srOut);
    }
}

contract PairUnderlyingVaultMock is ERC20 {
    MockERC20 public immutable underlyingToken;
    MockERC20 public immutable jrToken;
    address public immutable controller;
    bool public immutable isPerpSrVault;

    constructor(MockERC20 underlying_, MockERC20 jr_, address controller_, bool isPerpSrVault_)
        ERC20("Pair JR Notes", "pJR")
    {
        underlyingToken = underlying_;
        jrToken = jr_;
        controller = controller_;
        isPerpSrVault = isPerpSrVault_;
    }

    function underlying() external view returns (address) {
        return address(underlyingToken);
    }

    function perp() external view returns (address) {
        return address(jrToken);
    }

    function perpController() external view returns (address) {
        return controller;
    }

    function deposit(uint256 underlyingMax, uint256 jrMax) external returns (uint256 notesMinted) {
        // The target vault treats both inputs as maxima. In the locked
        // PairRouter vectors the JR side consumes no underlying, so the
        // offered remainder stays on the Router and is refunded.
        underlyingMax;
        if (jrMax != 0) jrToken.transferFrom(msg.sender, address(this), jrMax);
        notesMinted = jrMax;
        _mint(msg.sender, notesMinted);
    }

    function mintNotes(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function redeem(uint256 notes) external returns (uint256 underlyingOut, uint256 jrOut) {
        _burn(msg.sender, notes);
        underlyingOut = notes;
        jrOut = notes * 3;
        if (underlyingOut != 0) underlyingToken.mint(msg.sender, underlyingOut);
        if (jrOut != 0) jrToken.mint(msg.sender, jrOut);
    }
}

contract PairStrategyMock is IDexStrategy {
    MockERC20 public immutable usdToken;
    MockERC20 public immutable underlyingToken;
    bool public healthy = true;
    uint256 public usdPerUnderlying = 1_000;
    uint256 public fillNumerator = 1;
    uint256 public fillDenominator = 1;
    uint256 public usdBuyAmountOverride;

    constructor(MockERC20 usd_, MockERC20 underlying_) {
        usdToken = usd_;
        underlyingToken = underlying_;
    }

    function setHealthy(bool value) external {
        healthy = value;
    }

    function setFill(uint256 numerator, uint256 denominator) external {
        require(denominator != 0 && numerator <= denominator, "fill");
        fillNumerator = numerator;
        fillDenominator = denominator;
    }

    function setUsdBuyAmountOverride(uint256 value) external {
        usdBuyAmountOverride = value;
    }

    function usd() external view returns (address) {
        return address(usdToken);
    }

    function underlying() external view returns (address) {
        return address(underlyingToken);
    }

    function usdUnit() external pure returns (uint256) {
        return 1e6;
    }

    function underlyingUnit() external pure returns (uint256) {
        return 1e8;
    }

    function pool() external pure returns (address) {
        return address(0);
    }

    function poolFee() external pure returns (uint24) {
        return 500;
    }

    function minLiquidity() external pure returns (uint128) {
        return 0;
    }

    function underlyingIsToken0() external pure returns (bool) {
        return false;
    }

    function isHealthy() external view returns (bool) {
        return healthy;
    }

    function referencePrice(address, address) external pure returns (uint256) {
        return 1e18;
    }

    function quote(address sellToken, address buyToken, uint256 sellAmt) external view returns (uint256) {
        return _buyAmount(sellToken, buyToken, sellAmt);
    }

    function maxFillable(address sellToken, address buyToken, uint256 maxSellAmt, uint256)
        external
        view
        returns (uint256, uint256)
    {
        return (maxSellAmt, _buyAmount(sellToken, buyToken, maxSellAmt));
    }

    function trade(address sellToken, address buyToken, uint256 sellAmt) external returns (uint256 buyAmt) {
        uint256 actualSell = sellAmt * fillNumerator / fillDenominator;
        IERC20(sellToken).transferFrom(msg.sender, address(this), actualSell);
        buyAmt = _buyAmount(sellToken, buyToken, actualSell);
        MockERC20(buyToken).mint(msg.sender, buyAmt);
    }

    function _buyAmount(address sellToken, address buyToken, uint256 sellAmt) private view returns (uint256) {
        if (sellToken == address(underlyingToken) && buyToken == address(usdToken)) {
            return sellAmt * usdPerUnderlying;
        }
        if (sellToken == address(usdToken) && buyToken == address(underlyingToken)) {
            if (usdBuyAmountOverride != 0) return usdBuyAmountOverride;
            return sellAmt / usdPerUnderlying;
        }
        revert("unsupported pair");
    }
}

contract PairRouterTest is Test {
    struct TargetDepositParams {
        address usdVault;
        address underlyingVault;
        address strategy;
        uint256 usdIn;
        uint256 underlyingIn;
        uint256 usdToTrade;
        uint256 underlyingToTrade;
        uint256 srUnderlyingIn;
        uint256 jrUnderlyingIn;
        uint256 minUsdNotes;
        uint256 minUnderlyingNotes;
        uint256 minSubDr;
        uint256 maxSubDr;
        uint256 minVmDr;
        uint256 maxVmDr;
        bool healthCheck;
    }

    MockERC20 private underlying;
    MockERC20 private usd;
    MockERC20 private sr;
    MockERC20 private jr;
    PairControllerMock private controller;
    PairUsdVaultMock private usdVault;
    PairUnderlyingVaultMock private jrVault;
    PairStrategyMock private strategy;
    PairRouter private router;

    address private constant USER = address(0xBEEF);
    bytes4 private constant TARGET_SELECTOR = 0x0176cb45;
    bytes4 private constant TARGET_REDEEM_SELECTOR = 0xb2a72016;
    bytes4 private constant UNHEALTHY_SELECTOR = 0xc9f488c6;

    function setUp() public {
        underlying = new MockERC20("cbBTC", "cbBTC", 8);
        usd = new MockERC20("USD", "USD", 6);
        sr = new MockERC20("SR", "SR", 8);
        jr = new MockERC20("JR", "JR", 8);
        controller = new PairControllerMock(underlying, sr, jr);
        usdVault = new PairUsdVaultMock(usd, underlying, sr, address(controller), 388);
        jrVault = new PairUnderlyingVaultMock(underlying, jr, address(controller), false);
        strategy = new PairStrategyMock(usd, underlying);
        router = new PairRouter();
        underlying.mint(USER, 60_000);
        usd.mint(USER, 14_290_000);
        usd.mint(address(strategy), 1_000_000_000);
        vm.prank(USER);
        underlying.approve(address(router), type(uint256).max);
        vm.prank(USER);
        usd.approve(address(router), type(uint256).max);
        usdVault.mintNotes(USER, 10_000);
        jrVault.mintNotes(USER, 10_000);
        vm.startPrank(USER);
        usdVault.approve(address(router), type(uint256).max);
        jrVault.approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    function testHistoricalSelectorDepositReturnsSixValuesAndNoRouterDust() public {
        IPairRouter.DepositParams memory params = _params();
        vm.prank(USER);
        (bool ok, bytes memory result) = address(router).call(abi.encodePacked(TARGET_SELECTOR, abi.encode(params)));
        assertTrue(ok);
        assertEq(result.length, 6 * 32);
        (
            uint256 usdNotes,
            uint256 jrNotes,
            uint256 underlyingRefund,
            uint256 usdRefund,
            uint256 srRefund,
            uint256 jrRefund
        ) = abi.decode(result, (uint256, uint256, uint256, uint256, uint256, uint256));
        assertGt(usdNotes, 0);
        assertGt(jrNotes, 0);
        assertEq(underlyingRefund, 1);
        assertEq(usdRefund, 388);
        assertEq(srRefund, 0);
        assertEq(jrRefund, 0);
        assertEq(underlying.balanceOf(address(router)), 0);
        assertEq(usd.balanceOf(address(router)), 0);
        assertEq(sr.balanceOf(address(router)), 0);
        assertEq(jr.balanceOf(address(router)), 0);
    }

    function testTargetSelectorDecodesUsdInputInsteadOfRecipientAndSettlesCaller() public {
        strategy.setUsdBuyAmountOverride(19_821);
        TargetDepositParams memory params = TargetDepositParams({
            usdVault: address(usdVault),
            underlyingVault: address(jrVault),
            strategy: address(strategy),
            usdIn: 14_290_000,
            underlyingIn: 0,
            usdToTrade: 13_646_177,
            underlyingToTrade: 0,
            srUnderlyingIn: 3_631,
            jrUnderlyingIn: 16_189,
            minUsdNotes: 0,
            minUnderlyingNotes: 0,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: true
        });
        address misdecodedRecipient = address(uint160(params.usdIn));

        vm.prank(USER);
        (bool ok, bytes memory result) = address(router).call(abi.encodePacked(TARGET_SELECTOR, abi.encode(params)));
        assertTrue(ok);
        (uint256 usdNotes, uint256 jrNotes, uint256 underlyingRefund, uint256 usdRefund,,) =
            abi.decode(result, (uint256, uint256, uint256, uint256, uint256, uint256));
        assertGt(usdNotes, 0);
        assertGt(jrNotes, 0);
        assertEq(underlyingRefund, 1);
        assertEq(usdRefund, 388);
        assertEq(usdVault.balanceOf(misdecodedRecipient), 0);
        assertEq(jrVault.balanceOf(misdecodedRecipient), 0);
        assertEq(usdVault.balanceOf(USER), 10_000 + usdNotes);
        assertEq(jrVault.balanceOf(USER), 10_000 + jrNotes);
        assertEq(underlying.balanceOf(address(router)), 0);
        assertEq(usd.balanceOf(address(router)), 0);
    }

    function testCompatibilitySettlementPreservesOpeningBalancesAndClearsAllowances() public {
        underlying.mint(address(router), 123);
        usd.mint(address(router), 456);
        sr.mint(address(router), 7);
        jr.mint(address(router), 8);
        usdVault.mintNotes(address(router), 9);
        jrVault.mintNotes(address(router), 10);
        IPairRouter.DepositParams memory depositParams = _params();
        vm.prank(USER);
        (bool ok, bytes memory result) =
            address(router).call(abi.encodePacked(TARGET_SELECTOR, abi.encode(depositParams)));
        assertTrue(ok);
        (,, uint256 btcRefund, uint256 usdRefund,,) =
            abi.decode(result, (uint256, uint256, uint256, uint256, uint256, uint256));
        assertEq(btcRefund, 1);
        assertEq(usdRefund, 388);
        assertEq(usd.allowance(address(router), address(usdVault)), 0);
        assertEq(underlying.allowance(address(router), address(jrVault)), 0);
        IPairRouter.RedeemParams memory redeemParams = _redeemParams();
        vm.prank(USER);
        router.redeem(redeemParams);
        assertEq(underlying.balanceOf(address(router)), 123);
        assertEq(usd.balanceOf(address(router)), 456);
        assertEq(sr.balanceOf(address(router)), 7);
        assertEq(jr.balanceOf(address(router)), 8);
        assertEq(usdVault.balanceOf(address(router)), 9);
        assertEq(jrVault.balanceOf(address(router)), 10);
    }

    function testBaseDepositChecksEveryRefundFloorAtomicallyAndExpires() public {
        PairRouter.TargetDepositParams memory p = abi.decode(abi.encode(_params()), (PairRouter.TargetDepositParams));
        p.minUsdNotes = 1;
        p.minUnderlyingNotes = 1;
        uint256[4] memory floors = [uint256(1), 388, 0, 0];
        uint256 initial = underlying.balanceOf(USER);
        // A fixed deadline prevents the optimizer from re-reading timestamp across vm.warp.
        uint256 expires = 1_800_000_300;
        vm.warp(expires - 300);
        for (uint256 i; i < floors.length; i++) {
            floors[i]++;
            vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
            vm.prank(USER);
            router.depositProtected(p, floors, expires);
            assertEq(underlying.balanceOf(USER), initial);
            assertEq(usdVault.balanceOf(USER), 10_000);
            assertEq(jrVault.balanceOf(USER), 10_000);
            floors[i]--;
        }
        vm.warp(expires);
        vm.prank(USER);
        (uint256 usdNotes, uint256 jrNotes, uint256 btcRefund, uint256 usdRefund,,) =
            router.depositProtected(p, floors, expires);
        assertGt(usdNotes, 0);
        assertGt(jrNotes, 0);
        assertEq(btcRefund, 1);
        assertEq(usdRefund, 388);
        vm.warp(expires + 1);
        vm.expectRevert(PairRouter.QuoteExpired.selector);
        vm.prank(USER);
        router.depositProtected(p, floors, expires);
    }

    function testProtectedJrOnlyPreservesPositiveFloorAndDust() public {
        underlying.mint(address(router), 123);
        usd.mint(address(router), 456);
        PairRouter.TargetDepositParams memory p = abi.decode(abi.encode(_params()), (PairRouter.TargetDepositParams));
        p.underlyingToTrade = 0;
        p.srUnderlyingIn = 0;
        p.jrUnderlyingIn = p.underlyingIn;
        p.minUnderlyingNotes = p.underlyingIn;
        uint256[4] memory floors;
        uint256 before = jrVault.balanceOf(USER);
        vm.prank(USER);
        (uint256 us, uint256 js,,,,) = router.depositProtected(p, floors, block.timestamp);
        assertEq(us, 0);
        assertEq(js, p.underlyingIn);
        assertEq(jrVault.balanceOf(USER), before + js);
        assertEq(underlying.balanceOf(address(router)), 123);
        assertEq(usd.balanceOf(address(router)), 456);
    }

    function testNoZeroMinimumForActiveLegs() public {
        PairRouter.TargetDepositParams memory p = abi.decode(abi.encode(_params()), (PairRouter.TargetDepositParams));
        uint256[4] memory floors;
        vm.startPrank(USER);
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.depositProtected(p, floors, block.timestamp);
        p.minUsdNotes = 1;
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.depositProtected(p, floors, block.timestamp);
        p.minUsdNotes = 0;
        p.minUnderlyingNotes = 1;
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.depositProtected(p, floors, block.timestamp);
        p.srUnderlyingIn = 0;
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.depositProtected(p, floors, block.timestamp);
        p.underlyingToTrade = 0;
        p.minUnderlyingNotes = p.underlyingIn + 1;
        vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
        router.depositProtected(p, floors, block.timestamp);
        vm.stopPrank();
    }

    function testInclusiveOutputAndDeviationBounds() public {
        IPairRouter.DepositParams memory params = _params();
        params.minSubDr = 1_040_088_606_506_973_317;
        params.maxSubDr = params.minSubDr;
        params.minVmDr = 1_002_894_667_332_216_205;
        params.maxVmDr = params.minVmDr;
        vm.prank(USER);
        (uint256 usdNotes, uint256 jrNotes,,,,) = router.deposit(params);
        assertGt(usdNotes, 0);
        assertGt(jrNotes, 0);
    }

    function testNonzeroMinUsdFromTradeUsesTargetErrorAndRollsBackAllAssets() public {
        IPairRouter.DepositParams memory params = _params();
        params.minUsdFromTrade = 1;
        uint256 beforeUnderlying = underlying.balanceOf(USER);
        uint256 beforeUsdNotes = usdVault.balanceOf(USER);
        uint256 beforeJrNotes = jrVault.balanceOf(USER);
        vm.prank(USER);
        vm.expectRevert(IPairRouter.InvalidParamDefn.selector);
        router.deposit(params);
        assertEq(underlying.balanceOf(USER), beforeUnderlying);
        assertEq(usdVault.balanceOf(USER), beforeUsdNotes);
        assertEq(jrVault.balanceOf(USER), beforeJrNotes);
        assertEq(underlying.balanceOf(address(router)), 0);
        assertEq(usd.balanceOf(address(router)), 0);
    }

    function testHealthCheckFalseSkipsRouterLevelHealthCheckWithMockVault() public {
        strategy.setHealthy(false);
        IPairRouter.DepositParams memory params = _params();
        params.healthCheck = false;
        vm.prank(USER);
        (uint256 usdNotes, uint256 jrNotes,,,,) = router.deposit(params);
        assertGt(usdNotes, 0);
        assertGt(jrNotes, 0);
    }

    function testHealthCheckTrueUsesTargetSelector() public {
        strategy.setHealthy(false);
        vm.prank(USER);
        vm.expectRevert(UNHEALTHY_SELECTOR);
        router.deposit(_params());
    }

    function testZeroNotesAreNoOpAndZeroStrategyIsAllowedWhenHealthCheckIsDisabled() public {
        IPairRouter.DepositParams memory depositParams = _zeroParams();
        depositParams.strategy = address(0);
        depositParams.healthCheck = false;
        vm.prank(USER);
        (uint256 a, uint256 b, uint256 c, uint256 d, uint256 e, uint256 f) = router.deposit(depositParams);
        assertEq(a | b | c | d | e | f, 0);

        IPairRouter.RedeemParams memory redeemParams = _zeroRedeemParams();
        redeemParams.strategy = address(0);
        redeemParams.healthCheck = false;
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(redeemParams);
        assertEq(usdOut | underlyingOut, 0);
        assertEq(usdVault.balanceOf(USER), 10_000);
        assertEq(jrVault.balanceOf(USER), 10_000);
        _assertRouterHasNoDust();
    }

    function testDependencyValidationMatchesTargetMatrix() public {
        PairControllerMock otherController = new PairControllerMock(underlying, sr, jr);
        PairUnderlyingVaultMock controllerMismatch =
            new PairUnderlyingVaultMock(underlying, jr, address(otherController), false);
        _assertInvalidDependencies(address(usdVault), address(controllerMismatch));

        PairUnderlyingVaultMock seniorVault = new PairUnderlyingVaultMock(underlying, jr, address(controller), true);
        _assertInvalidDependencies(address(usdVault), address(seniorVault));

        MockERC20 otherPerp = new MockERC20("Other perp", "OTHER", 8);
        PairUnderlyingVaultMock jrMismatch =
            new PairUnderlyingVaultMock(underlying, otherPerp, address(controller), false);
        _assertInvalidDependencies(address(usdVault), address(jrMismatch));

        PairUsdVaultMock srMismatch = new PairUsdVaultMock(usd, underlying, otherPerp, address(controller), 0);
        _assertInvalidDependencies(address(srMismatch), address(jrVault));
    }

    function testUnvalidatedUnderlyingAndStrategyGettersDoNotRejectZeroNotes() public {
        MockERC20 otherUnderlying = new MockERC20("Other underlying", "OTHER", 8);
        PairUsdVaultMock mismatchedUsdGetter = new PairUsdVaultMock(usd, otherUnderlying, sr, address(controller), 0);
        PairUnderlyingVaultMock mismatchedJrGetter =
            new PairUnderlyingVaultMock(otherUnderlying, jr, address(controller), false);
        PairStrategyMock mismatchedStrategy = new PairStrategyMock(usd, otherUnderlying);

        IPairRouter.DepositParams memory depositParams = _zeroParams();
        depositParams.usdVault = address(mismatchedUsdGetter);
        depositParams.underlyingVault = address(mismatchedJrGetter);
        depositParams.strategy = address(mismatchedStrategy);
        vm.prank(USER);
        (uint256 a, uint256 b, uint256 c, uint256 d, uint256 e, uint256 f) = router.deposit(depositParams);
        assertEq(a | b | c | d | e | f, 0);

        IPairRouter.RedeemParams memory redeemParams = _zeroRedeemParams();
        redeemParams.usdVault = address(mismatchedUsdGetter);
        redeemParams.underlyingVault = address(mismatchedJrGetter);
        redeemParams.strategy = address(mismatchedStrategy);
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(redeemParams);
        assertEq(usdOut | underlyingOut, 0);
    }

    function testInvalidAllocationRollsBack() public {
        IPairRouter.DepositParams memory params = _params();
        params.underlyingToTrade = params.underlyingIn;
        vm.prank(USER);
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.deposit(params);
        assertEq(underlying.balanceOf(USER), 60_000);
    }

    function testHistoricalSelectorRedeemReturnsTwoValuesAndNoRouterDust() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        vm.prank(USER);
        (bool ok, bytes memory result) =
            address(router).call(abi.encodePacked(TARGET_REDEEM_SELECTOR, abi.encode(params)));
        assertTrue(ok);
        assertEq(result.length, 2 * 32);
        (uint256 usdOut, uint256 underlyingOut) = abi.decode(result, (uint256, uint256));
        assertEq(usdOut, 40_010);
        assertEq(underlyingOut, 60);
        _assertRouterHasNoDust();
    }

    function testRedeemInclusiveOutputAndDeviationBounds() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.minUsdOut = 40_010;
        params.minUnderlyingOut = 60;
        params.minSubDr = 1_040_088_606_506_973_317;
        params.maxSubDr = params.minSubDr;
        params.minVmDr = 1_002_894_667_332_216_205;
        params.maxVmDr = params.minVmDr;
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(params);
        assertEq(usdOut, 40_010);
        assertEq(underlyingOut, 60);
    }

    function testRedeemMinOutputPlusOneRollsBackAllAssets() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.minUsdOut = 40_011;
        vm.prank(USER);
        vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
        router.redeem(params);
        assertEq(usdVault.balanceOf(USER), 10_000);
        assertEq(jrVault.balanceOf(USER), 10_000);
        _assertRouterHasNoDust();
    }

    function testRedeemTradeAmountPlusOneUsesTargetErrorAndRollsBack() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.underlyingToTrade = 101;
        vm.prank(USER);
        vm.expectRevert(IPairRouter.InvalidParamDefn.selector);
        router.redeem(params);
        assertEq(usdVault.balanceOf(USER), 10_000);
        assertEq(jrVault.balanceOf(USER), 10_000);
    }

    function testRedeemRetainsUsdCapAndTradesOnlyExcess() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.usdNotes = 5_000;
        params.underlyingNotes = 0;
        params.underlyingToTrade = 0;
        params.maxUsdRetained = 2_000;
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(params);
        assertEq(usdOut, 2_000);
        assertEq(underlyingOut, 10_003);
        _assertRouterHasNoDust();
    }

    function testRedeemExplicitUnderlyingTradeTakesPriorityOverUsdCap() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.maxUsdRetained = 0;
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(params);
        assertEq(usdOut, 40_010);
        assertEq(underlyingOut, 60);
    }

    function testRedeemExplicitUnderlyingPartialFillReturnsUnspentUnderlying() public {
        strategy.setFill(1, 2);
        IPairRouter.RedeemParams memory params = _redeemParams();
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(params);
        assertEq(usdOut, 20_010);
        assertEq(underlyingOut, 80);
        _assertRouterHasNoDust();
    }

    function testRedeemReversePartialFillReturnsUnspentUsd() public {
        strategy.setFill(1, 2);
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.usdNotes = 5_000;
        params.underlyingNotes = 0;
        params.underlyingToTrade = 0;
        params.maxUsdRetained = 2_000;
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(params);
        assertEq(usdOut, 3_500);
        assertEq(underlyingOut, 10_001);
        _assertRouterHasNoDust();
    }

    function testRedeemSuccessfulUpkeepRunsBeforeNormalSettlement() public {
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.runUpkeep = true;
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = router.redeem(params);
        assertEq(usdVault.upkeepCalls(), 1);
        assertEq(usdOut, 40_010);
        assertEq(underlyingOut, 60);
        _assertRouterHasNoDust();
    }

    function testRedeemUpkeepFailureRollsBackBeforeNotesMove() public {
        usdVault.setUpkeepShouldRevert(true);
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.runUpkeep = true;
        vm.prank(USER);
        vm.expectRevert(PairUsdVaultMock.MockUpkeepFailure.selector);
        router.redeem(params);
        assertEq(usdVault.balanceOf(USER), 10_000);
        assertEq(jrVault.balanceOf(USER), 10_000);
        assertEq(usdVault.upkeepCalls(), 0);
    }

    function testRedeemHealthFailurePrecedesUpkeepAndRollsBack() public {
        strategy.setHealthy(false);
        IPairRouter.RedeemParams memory params = _redeemParams();
        params.runUpkeep = true;
        vm.prank(USER);
        vm.expectRevert(UNHEALTHY_SELECTOR);
        router.redeem(params);
        assertEq(usdVault.upkeepCalls(), 0);
        assertEq(usdVault.balanceOf(USER), 10_000);
        assertEq(jrVault.balanceOf(USER), 10_000);
    }

    function testProtectedPairExpiryAndInclusiveFloors() public {
        IPairRouter.RedeemParams memory p = _redeemParams();
        uint256 deadline = block.timestamp + 300;
        p.minUsdOut = 40_010;
        p.minUnderlyingOut = 60;
        vm.warp(deadline);
        vm.prank(USER);
        (uint256 a, uint256 b) = router.redeemProtected(p, deadline);
        assertEq(a, 40_010);
        assertEq(b, 60);
        vm.warp(deadline + 1);
        vm.expectRevert(PairRouter.QuoteExpired.selector);
        vm.prank(USER);
        router.redeemProtected(p, deadline);
        assertEq(jrVault.balanceOf(USER), 9_980);
        assertEq(usdVault.balanceOf(USER), 9_990);
        _assertRouterHasNoDust();
    }

    function testProtectedPairRejectsZeroFloorsAndRollsBackShortfall() public {
        IPairRouter.RedeemParams memory p = _redeemParams();
        vm.startPrank(USER);
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.redeemProtected(p, block.timestamp);
        p.minUnderlyingOut = 61;
        vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
        router.redeemProtected(p, block.timestamp);
        vm.stopPrank();
        assertEq(usdVault.balanceOf(USER), 10_000);
        assertEq(jrVault.balanceOf(USER), 10_000);
        _assertRouterHasNoDust();
    }

    function testProtectedJuniorPreservesOpeningBalancesAndPaysBothLegs() public {
        underlying.mint(address(router), 3);
        jr.mint(address(router), 5);
        jrVault.mintNotes(address(router), 7);
        vm.prank(USER);
        router.redeemJuniorProtected(address(jrVault), 20, 20, 60, block.timestamp);
        assertEq(jrVault.balanceOf(USER), 9_980);
        assertEq(underlying.balanceOf(USER), 60_020);
        assertEq(jr.balanceOf(USER), 60);
        assertEq(underlying.balanceOf(address(router)), 3);
        assertEq(jr.balanceOf(address(router)), 5);
        assertEq(jrVault.balanceOf(address(router)), 7);
    }

    function testProtectedJuniorAtomicShortfallsAndExpiry() public {
        vm.warp(1000);
        vm.startPrank(USER);
        vm.expectRevert(PairRouter.QuoteExpired.selector);
        router.redeemJuniorProtected(address(jrVault), 20, 20, 60, 999);
        vm.expectRevert(IPairRouter.InvalidInput.selector);
        router.redeemJuniorProtected(address(jrVault), 20, 0, 0, 1000);
        vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
        router.redeemJuniorProtected(address(jrVault), 20, 21, 60, 1000);
        vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
        router.redeemJuniorProtected(address(jrVault), 20, 20, 61, 1000);
        vm.stopPrank();
        assertEq(jrVault.balanceOf(USER), 10_000);
        assertEq(underlying.balanceOf(USER), 60_000);
        assertEq(jr.balanceOf(USER), 0);
        _assertRouterHasNoDust();
    }

    function _params() private view returns (IPairRouter.DepositParams memory params) {
        params = IPairRouter.DepositParams({
            usdVault: address(usdVault),
            underlyingVault: address(jrVault),
            strategy: address(strategy),
            recipient: address(0),
            underlyingIn: 60_000,
            minUsdFromTrade: 0,
            underlyingToTrade: 6,
            srUnderlyingIn: 13_194,
            jrUnderlyingIn: 46_799,
            minUsdNotes: 0,
            minUnderlyingNotes: 0,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: true
        });
    }

    function _redeemParams() private view returns (IPairRouter.RedeemParams memory params) {
        params = IPairRouter.RedeemParams({
            usdVault: address(usdVault),
            underlyingVault: address(jrVault),
            strategy: address(strategy),
            usdNotes: 10,
            underlyingNotes: 20,
            maxUsdRetained: type(uint256).max,
            underlyingToTrade: 40,
            runUpkeep: false,
            minUsdOut: 0,
            minUnderlyingOut: 0,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: true
        });
    }

    function _zeroParams() private view returns (IPairRouter.DepositParams memory params) {
        params = _params();
        params.underlyingIn = 0;
        params.underlyingToTrade = 0;
        params.srUnderlyingIn = 0;
        params.jrUnderlyingIn = 0;
    }

    function _zeroRedeemParams() private view returns (IPairRouter.RedeemParams memory params) {
        params = _redeemParams();
        params.usdNotes = 0;
        params.underlyingNotes = 0;
        params.underlyingToTrade = 0;
    }

    function _assertInvalidDependencies(address usdVaultAddress, address underlyingVaultAddress) private {
        IPairRouter.DepositParams memory depositParams = _zeroParams();
        depositParams.usdVault = usdVaultAddress;
        depositParams.underlyingVault = underlyingVaultAddress;
        vm.prank(USER);
        vm.expectRevert(IPairRouter.InvalidParamDefn.selector);
        router.deposit(depositParams);

        IPairRouter.RedeemParams memory redeemParams = _zeroRedeemParams();
        redeemParams.usdVault = usdVaultAddress;
        redeemParams.underlyingVault = underlyingVaultAddress;
        vm.prank(USER);
        vm.expectRevert(IPairRouter.InvalidParamDefn.selector);
        router.redeem(redeemParams);
    }

    function _assertRouterHasNoDust() private view {
        assertEq(underlying.balanceOf(address(router)), 0);
        assertEq(usd.balanceOf(address(router)), 0);
        assertEq(sr.balanceOf(address(router)), 0);
        assertEq(jr.balanceOf(address(router)), 0);
        assertEq(usdVault.balanceOf(address(router)), 0);
        assertEq(jrVault.balanceOf(address(router)), 0);
    }
}
