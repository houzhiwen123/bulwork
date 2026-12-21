// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {Router, Range, DRSlippage, FeePerc, TokenAmount, ReserveAmounts, BondInfo} from "../src/router/Router.sol";

contract RouterTestToken is MockERC20 {
    constructor(string memory symbol_) MockERC20(symbol_, symbol_, 8) {}

    function burnFromAny(address account, uint256 amount) external {
        _burn(account, amount);
    }
}

contract RouterTestTranche is RouterTestToken {
    address public manager;
    bytes32 public bondID;

    constructor(string memory symbol_, address manager_, bytes32 bondID_) RouterTestToken(symbol_) {
        manager = manager_;
        bondID = bondID_;
    }
}

contract RouterTestManager {
    RouterTestToken public immutable underlyingToken;
    bytes32 public immutable id;
    RouterTestTranche public immutable sr;
    RouterTestTranche public immutable jr;
    RouterTestTranche public immutable bad;
    uint256 public redeemCalls;
    bool public keepRemainders;

    constructor(RouterTestToken underlying_, bytes32 id_) {
        underlyingToken = underlying_;
        id = id_;
        sr = new RouterTestTranche("SR-T", address(this), id_);
        jr = new RouterTestTranche("JR-T", address(this), id_);
        bad = new RouterTestTranche("BAD-T", address(this), id_);
    }

    function deposit(bytes32 id_, uint256 amount) external returns (TokenAmount memory, TokenAmount memory) {
        require(id_ == id);
        underlyingToken.transferFrom(msg.sender, address(this), amount);
        sr.mint(msg.sender, amount * 2);
        jr.mint(msg.sender, amount * 3);
        return (TokenAmount(address(sr), amount * 2), TokenAmount(address(jr), amount * 3));
    }

    function tranches(bytes32 id_) external view returns (address, address) {
        require(id_ == id);
        return (address(sr), address(jr));
    }

    function setKeepRemainders(bool enabled) external {
        keepRemainders = enabled;
    }

    function redeem(bytes32 id_, uint256 srAmount, uint256 jrAmount)
        external
        returns (uint256, TokenAmount memory, TokenAmount memory)
    {
        require(id_ == id);
        ++redeemCalls;
        if (!keepRemainders) {
            if (srAmount != 0) sr.burnFromAny(msg.sender, srAmount);
            if (jrAmount != 0) jr.burnFromAny(msg.sender, jrAmount);
        }
        uint256 amount = srAmount == 0 && jrAmount == 0 || keepRemainders ? 0 : 500;
        if (amount != 0) underlyingToken.mint(msg.sender, amount);
        return (amount, TokenAmount(address(sr), 0), TokenAmount(address(jr), 0));
    }
}

contract RouterTestController {
    RouterTestToken public immutable underlyingToken;
    RouterTestToken public immutable srPerp;
    RouterTestToken public immutable jrPerp;
    RouterTestManager public immutable manager;

    uint256 public subDR = 11e17;
    uint256 public vmDR = 9e17;
    uint256 public upkeepCalls;
    uint256 public observedAllowance;
    uint256 public srBasketUnderlying;
    uint256 public jrBasketUnderlying;
    uint256 public srBasketTranche;
    uint256 public jrBasketTranche;
    address public srBasketToken;
    address public jrBasketToken;

    constructor(
        RouterTestToken underlying_,
        RouterTestToken srPerp_,
        RouterTestToken jrPerp_,
        RouterTestManager manager_
    ) {
        underlyingToken = underlying_;
        srPerp = srPerp_;
        jrPerp = jrPerp_;
        manager = manager_;
    }

    function underlying() external view returns (address) {
        return address(underlyingToken);
    }

    function perpSr() external view returns (address) {
        return address(srPerp);
    }

    function perpJr() external view returns (address) {
        return address(jrPerp);
    }

    function systemDeviations() external view returns (uint256, uint256) {
        return (subDR, vmDR);
    }

    function setDR(uint256 subDR_, uint256 vmDR_) external {
        subDR = subDR_;
        vmDR = vmDR_;
    }

    function setBasket(uint256 srUnderlying, uint256 jrUnderlying, uint256 srTranche, uint256 jrTranche) external {
        srBasketUnderlying = srUnderlying;
        jrBasketUnderlying = jrUnderlying;
        srBasketTranche = srTranche;
        jrBasketTranche = jrTranche;
        srBasketToken = address(manager.sr());
        jrBasketToken = address(manager.jr());
    }

    function setBasketTokens(address srToken, address jrToken) external {
        srBasketToken = srToken;
        jrBasketToken = jrToken;
    }

    function latestBondInfo() external view returns (BondInfo memory) {
        return BondInfo(address(manager), manager.id(), address(manager.sr()), address(manager.jr()));
    }

    function upkeep() external {
        ++upkeepCalls;
    }

    function flashMint2(uint256 srIn, uint256 jrIn, uint256, uint256)
        external
        returns (uint256 srOut, uint256 jrOut, FeePerc memory, FeePerc memory)
    {
        observedAllowance = underlyingToken.allowance(msg.sender, address(this));
        underlyingToken.transferFrom(msg.sender, address(this), srIn + jrIn);
        srOut = srIn == 0 ? 0 : 700;
        jrOut = jrIn == 0 ? 0 : 900;
        if (srOut != 0) srPerp.mint(msg.sender, srOut);
        if (jrOut != 0) jrPerp.mint(msg.sender, jrOut);
        return (srOut, jrOut, FeePerc(1e16, 2e15), FeePerc(3e16, 4e15));
    }

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256)
        external
        returns (uint256, FeePerc memory, FeePerc memory)
    {
        if (srIn != 0) srPerp.burnFromAny(msg.sender, srIn);
        if (jrIn != 0) jrPerp.burnFromAny(msg.sender, jrIn);
        underlyingToken.mint(msg.sender, 1_100);
        return (1_100, FeePerc(1e16, 2e15), FeePerc(3e16, 4e15));
    }

    function mint2(TokenAmount calldata srIn, TokenAmount calldata jrIn, uint256, uint256)
        external
        returns (uint256 srOut, uint256 jrOut, FeePerc memory, FeePerc memory)
    {
        if (srIn.amount != 0) IERC20(srIn.token).transferFrom(msg.sender, address(this), srIn.amount);
        if (jrIn.amount != 0) IERC20(jrIn.token).transferFrom(msg.sender, address(this), jrIn.amount);
        srOut = srIn.amount == 0 ? 0 : 700;
        jrOut = jrIn.amount == 0 ? 0 : 900;
        if (srOut != 0) srPerp.mint(msg.sender, srOut);
        if (jrOut != 0) jrPerp.mint(msg.sender, jrOut);
        return (srOut, jrOut, FeePerc(1e16, 2e15), FeePerc(3e16, 4e15));
    }

    function redeem2(uint256 srIn, uint256 jrIn, uint256)
        external
        returns (ReserveAmounts memory srAmounts, ReserveAmounts memory jrAmounts, FeePerc memory, FeePerc memory)
    {
        if (srIn != 0) srPerp.burnFromAny(msg.sender, srIn);
        if (jrIn != 0) jrPerp.burnFromAny(msg.sender, jrIn);
        srAmounts.underlyingAmt = srBasketUnderlying;
        jrAmounts.underlyingAmt = jrBasketUnderlying;
        srAmounts.trancheAmts = new TokenAmount[](srBasketTranche == 0 ? 0 : 1);
        jrAmounts.trancheAmts = new TokenAmount[](jrBasketTranche == 0 ? 0 : 1);
        if (srBasketTranche != 0) {
            srAmounts.trancheAmts[0] = TokenAmount(srBasketToken, srBasketTranche);
            RouterTestToken(srBasketToken).mint(msg.sender, srBasketTranche);
        }
        if (jrBasketTranche != 0) {
            jrAmounts.trancheAmts[0] = TokenAmount(jrBasketToken, jrBasketTranche);
            RouterTestToken(jrBasketToken).mint(msg.sender, jrBasketTranche);
        }
        underlyingToken.mint(msg.sender, srBasketUnderlying + jrBasketUnderlying);
        return (srAmounts, jrAmounts, FeePerc(1e16, 2e15), FeePerc(3e16, 4e15));
    }
}

contract RouterTest is Test {
    Router private router;
    RouterTestToken private underlying;
    RouterTestToken private perpSr;
    RouterTestToken private perpJr;
    RouterTestManager private manager;
    RouterTestController private controller;

    function setUp() external {
        underlying = new RouterTestToken("UND");
        perpSr = new RouterTestToken("pSR");
        perpJr = new RouterTestToken("pJR");
        manager = new RouterTestManager(underlying, keccak256("bond"));
        controller = new RouterTestController(underlying, perpSr, perpJr, manager);
        router = new Router(address(controller));
    }

    function testFlashMintMatchesTargetFlowAndAtomicDrFailure() external {
        underlying.mint(address(this), 2_000);
        underlying.approve(address(router), type(uint256).max);
        (uint256 srOut, uint256 jrOut, FeePerc memory srFee, FeePerc memory jrFee) =
            router.flashMint2(address(controller), 400, 600, 7, 9, _wide());
        assertEq(srOut, 700);
        assertEq(jrOut, 900);
        assertEq(srFee.totalFeePerc, 1e16);
        assertEq(jrFee.totalFeePerc, 3e16);
        assertEq(perpSr.balanceOf(address(this)), 700);
        assertEq(perpJr.balanceOf(address(this)), 900);
        assertEq(underlying.balanceOf(address(controller)), 1_000);
        assertEq(controller.observedAllowance(), 1_000);
        assertEq(underlying.allowance(address(router), address(controller)), 0);

        controller.setDR(11e17, 9e17);
        DRSlippage memory invalid = DRSlippage(Range(11e17 + 1, type(uint256).max), Range(0, type(uint256).max));
        bytes32 beforeState = _fingerprint();
        vm.expectRevert(Router.SlippageExceededLimit.selector);
        router.flashMint2(address(controller), 400, 600, 7, 9, invalid);
        assertEq(_fingerprint(), beforeState);
    }

    function testFlashRedeemMatchesTargetFlow() external {
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(address(router), type(uint256).max);
        perpJr.approve(address(router), type(uint256).max);
        (uint256 amount, FeePerc memory srFee, FeePerc memory jrFee) =
            router.flashRedeem2(address(controller), 300, 500, 17, _wide());
        assertEq(amount, 1_100);
        assertEq(srFee.totalFeePerc, 1e16);
        assertEq(jrFee.totalFeePerc, 3e16);
        assertEq(underlying.balanceOf(address(this)), 1_100);
        _assertNoRouterDust();
    }

    function testMintAndRedeemTwoBasketsMatchTargetFlow() external {
        RouterTestTranche sr = manager.sr();
        RouterTestTranche jr = manager.jr();
        sr.mint(address(this), 130);
        jr.mint(address(this), 170);
        sr.approve(address(router), type(uint256).max);
        jr.approve(address(router), type(uint256).max);
        (uint256 srOut, uint256 jrOut,,) = router.mint2(
            address(controller), TokenAmount(address(sr), 130), TokenAmount(address(jr), 170), 7, 9, _wide()
        );
        assertEq(srOut, 700);
        assertEq(jrOut, 900);

        controller.setBasket(100, 200, 31, 47);
        perpSr.approve(address(router), type(uint256).max);
        perpJr.approve(address(router), type(uint256).max);
        (ReserveAmounts memory srAmounts, ReserveAmounts memory jrAmounts,,) =
            router.redeem2(address(controller), 700, 900, 3, _wide());
        assertEq(srAmounts.underlyingAmt, 100);
        assertEq(jrAmounts.underlyingAmt, 200);
        assertEq(sr.balanceOf(address(this)), 31);
        assertEq(jr.balanceOf(address(this)), 47);
        assertEq(underlying.balanceOf(address(this)), 300);
        _assertNoRouterDust();
    }

    function testTrancheAndMintMatchesTargetBothAndSingleSide() external {
        underlying.mint(address(this), 300);
        underlying.approve(address(router), type(uint256).max);
        (uint256 srOut, uint256 jrOut, TokenAmount memory returnedSr, TokenAmount memory returnedJr) =
            router.trancheAndMint(address(controller), 100, 7, 9, true, true, true, _wide());
        assertEq(controller.upkeepCalls(), 1);
        assertEq(srOut, 700);
        assertEq(jrOut, 900);
        assertEq(returnedSr.amount, 0);
        assertEq(returnedJr.amount, 0);

        (srOut, jrOut, returnedSr, returnedJr) =
            router.trancheAndMint(address(controller), 100, 7, 0, true, false, false, _wide());
        assertEq(srOut, 700);
        assertEq(jrOut, 0);
        assertEq(returnedSr.amount, 0);
        assertEq(returnedJr.amount, 300);
        assertEq(manager.jr().balanceOf(address(this)), 300);

        (srOut, jrOut, returnedSr, returnedJr) =
            router.trancheAndMint(address(controller), 100, 0, 0, false, false, false, _wide());
        assertEq(srOut, 0);
        assertEq(jrOut, 0);
        assertEq(returnedSr.amount, 200);
        assertEq(returnedJr.amount, 300);
        _assertNoRouterDust();
    }

    function testRedeem3MatchesTargetDuplicateBondZeroCallAndCombinesUnderlying() external {
        controller.setBasket(100, 200, 31, 47);
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(address(router), type(uint256).max);
        perpJr.approve(address(router), type(uint256).max);
        (uint256 amount, TokenAmount[] memory returned) = router.redeem3(address(controller), 300, 500, 3, _wide());
        assertEq(amount, 800);
        assertEq(returned.length, 0);
        assertEq(manager.redeemCalls(), 2);
        assertEq(underlying.balanceOf(address(this)), 800);
        _assertNoRouterDust();
    }

    function testRedeem3UnexpectedAssetRevertsAtomically() external {
        controller.setBasket(100, 0, 31, 0);
        controller.setBasketTokens(address(manager.bad()), address(0));
        perpSr.mint(address(this), 300);
        perpSr.approve(address(router), type(uint256).max);
        bytes32 beforeState = _fingerprint();
        vm.expectRevert(Router.UnexpectedAsset.selector);
        router.redeem3(address(controller), 300, 0, 3, _wide());
        assertEq(_fingerprint(), beforeState);
    }

    function testRedeem3ReturnsUnpairedTrancheBalances() external {
        manager.setKeepRemainders(true);
        controller.setBasket(100, 200, 31, 47);
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(address(router), type(uint256).max);
        perpJr.approve(address(router), type(uint256).max);
        (uint256 amount, TokenAmount[] memory returned) = router.redeem3(address(controller), 300, 500, 3, _wide());
        assertEq(amount, 300);
        assertEq(returned.length, 2);
        assertEq(returned[0].token, address(manager.sr()));
        assertEq(returned[0].amount, 31);
        assertEq(returned[1].token, address(manager.jr()));
        assertEq(returned[1].amount, 47);
        _assertNoRouterDust();
    }

    function testTwoHoldersRedeemOnlyTheirOwnReceipts() public {
        address alice = address(0xA1);
        address bob = address(0xB2);
        // A prior balance must survive both immediate Bond redemption and an unpaired refund.
        underlying.mint(address(router), 101);
        manager.sr().mint(address(router), 103);
        manager.jr().mint(address(router), 107);
        controller.setBasket(100, 200, 31, 47);
        for (uint256 i; i < 2; ++i) {
            address holder = i == 0 ? alice : bob;
            manager.setKeepRemainders(i == 1);
            perpSr.mint(holder, 300);
            perpJr.mint(holder, 500);
            vm.startPrank(holder);
            perpSr.approve(address(router), 300);
            perpJr.approve(address(router), 500);
            (uint256 out,) = router.redeem3(address(controller), 300, 500, 0, _wide());
            vm.stopPrank();
            assertEq(out, i == 0 ? 800 : 300);
            assertEq(underlying.balanceOf(holder), out);
            assertEq(manager.sr().balanceOf(holder), i == 0 ? 0 : 31);
            assertEq(manager.jr().balanceOf(holder), i == 0 ? 0 : 47);
            assertEq(underlying.balanceOf(address(router)), 101);
            assertEq(manager.sr().balanceOf(address(router)), 103);
            assertEq(manager.jr().balanceOf(address(router)), 107);
        }
    }

    function testRouterIsBoundToItsMarketAndClearsMintAllowances() public {
        underlying.mint(address(this), 100);
        underlying.approve(address(router), 100);
        vm.expectRevert(Router.UnexpectedAsset.selector);
        router.flashMint2(address(0), 50, 50, 0, 0, _wide());
        assertEq(underlying.balanceOf(address(this)), 100);
        router.trancheAndMint(address(controller), 100, 0, 0, true, true, false, _wide());
        assertEq(underlying.allowance(address(router), address(manager)), 0);
        assertEq(manager.sr().allowance(address(router), address(controller)), 0);
        assertEq(manager.jr().allowance(address(router), address(controller)), 0);
    }

    function _wide() private pure returns (DRSlippage memory) {
        return DRSlippage(Range(0, type(uint256).max), Range(0, type(uint256).max));
    }

    function _assertNoRouterDust() private view {
        assertEq(underlying.balanceOf(address(router)), 0);
        assertEq(perpSr.balanceOf(address(router)), 0);
        assertEq(perpJr.balanceOf(address(router)), 0);
        assertEq(manager.sr().balanceOf(address(router)), 0);
        assertEq(manager.jr().balanceOf(address(router)), 0);
    }

    function _fingerprint() private view returns (bytes32) {
        return keccak256(
            abi.encode(
                underlying.balanceOf(address(this)),
                underlying.balanceOf(address(controller)),
                underlying.balanceOf(address(router)),
                perpSr.balanceOf(address(this)),
                perpSr.balanceOf(address(router)),
                perpJr.balanceOf(address(this)),
                perpJr.balanceOf(address(router))
            )
        );
    }
}
