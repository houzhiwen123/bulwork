// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockERC20} from "../../test/mocks/MockERC20.sol";

contract CoreRouterToken is MockERC20 {
    constructor(string memory name_, string memory symbol_, uint8 decimals_) MockERC20(name_, symbol_, decimals_) {}

    function burnFromAny(address account, uint256 amount) external {
        _burn(account, amount);
    }
}

contract CoreRouterTranche is CoreRouterToken {
    address public manager;
    bytes32 public bondID;
    bool public isSenior;

    constructor(string memory name_, string memory symbol_, address manager_, bytes32 bondID_, bool isSenior_)
        CoreRouterToken(name_, symbol_, 8)
    {
        manager = manager_;
        bondID = bondID_;
        isSenior = isSenior_;
    }
}

interface ITargetCoreRouterProbe {
    struct Range {
        uint256 lower;
        uint256 upper;
    }

    struct DRSlippage {
        Range subDR;
        Range vmDR;
    }

    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    struct TokenAmount {
        address token;
        uint256 amount;
    }

    struct ReserveAmounts {
        uint256 underlyingAmt;
        TokenAmount[] trancheAmts;
    }

    function flashMint2(
        address controller,
        uint256 underlyingAmtIntoPerpSr,
        uint256 underlyingAmtIntoPerpJr,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut,
        DRSlippage calldata drSlippage
    ) external returns (uint256, uint256, FeePerc memory, FeePerc memory);

    function flashRedeem2(
        address controller,
        uint256 perpSrAmtIn,
        uint256 perpJrAmtIn,
        uint256 minUnderlyingAmtOut,
        DRSlippage calldata drSlippage
    ) external returns (uint256, FeePerc memory, FeePerc memory);

    function mint2(
        address controller,
        TokenAmount calldata srTrAmtIn,
        TokenAmount calldata jrTrAmtIn,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut,
        DRSlippage calldata drSlippage
    ) external returns (uint256, uint256, FeePerc memory, FeePerc memory);

    function redeem2(
        address controller,
        uint256 perpSrAmtIn,
        uint256 perpJrAmtIn,
        uint256 minValOut,
        DRSlippage calldata drSlippage
    ) external returns (ReserveAmounts memory, ReserveAmounts memory, FeePerc memory, FeePerc memory);

    function redeem3(
        address controller,
        uint256 perpSrAmtIn,
        uint256 perpJrAmtIn,
        uint256 minValOut,
        DRSlippage calldata drSlippage
    ) external returns (uint256 underlyingAmtOut, TokenAmount[] memory returnedTranches);

    function trancheAndMint(
        address controller,
        uint256 underlyingAmtIn,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut,
        bool mintPerpSr,
        bool mintPerpJr,
        bool doUpkeep,
        DRSlippage calldata drSlippage
    ) external returns (uint256, uint256, TokenAmount memory, TokenAmount memory);
}

contract CoreRouterManagerRecorder {
    struct TokenAmount {
        address token;
        uint256 amount;
    }

    address public immutable underlying;
    bytes32 public immutable bondID;
    CoreRouterTranche public immutable srTranche;
    CoreRouterTranche public immutable jrTranche;
    CoreRouterTranche public immutable unexpectedTranche;
    uint256 public redeemUnderlyingOut = 500;
    bool public keepRemainders;
    bool public returnUnexpectedDepositAsset;

    event ManagerStep(bytes4 indexed selector, address indexed caller, uint256 a, uint256 b);

    constructor(address underlying_, bytes32 bondID_) {
        underlying = underlying_;
        bondID = bondID_;
        srTranche = new CoreRouterTranche("SR Tranche", "SR-T", address(this), bondID_, true);
        jrTranche = new CoreRouterTranche("JR Tranche", "JR-T", address(this), bondID_, false);
        unexpectedTranche = new CoreRouterTranche("Unexpected", "BAD-T", address(this), bondID_, true);
    }

    function configureBehavior(bool keepRemainders_, bool returnUnexpectedDepositAsset_) external {
        keepRemainders = keepRemainders_;
        returnUnexpectedDepositAsset = returnUnexpectedDepositAsset_;
    }

    function deposit(bytes32 bondID_, uint256 underlyingAmt)
        external
        returns (TokenAmount memory srOut, TokenAmount memory jrOut)
    {
        emit ManagerStep(msg.sig, msg.sender, underlyingAmt, 0);
        require(bondID_ == bondID, "bond");
        IERC20(underlying).transferFrom(msg.sender, address(this), underlyingAmt);
        CoreRouterTranche actualSr = returnUnexpectedDepositAsset ? unexpectedTranche : srTranche;
        actualSr.mint(msg.sender, underlyingAmt * 2);
        jrTranche.mint(msg.sender, underlyingAmt * 3);
        return (TokenAmount(address(actualSr), underlyingAmt * 2), TokenAmount(address(jrTranche), underlyingAmt * 3));
    }

    function tranches(bytes32 bondID_) external view returns (address, address) {
        require(bondID_ == bondID, "bond");
        return (address(srTranche), address(jrTranche));
    }

    function redeem(bytes32 bondID_, uint256 srAmt, uint256 jrAmt)
        external
        returns (uint256, TokenAmount memory srRemainder, TokenAmount memory jrRemainder)
    {
        emit ManagerStep(msg.sig, msg.sender, srAmt, jrAmt);
        require(bondID_ == bondID, "bond");
        if (!keepRemainders) {
            if (srAmt != 0) srTranche.burnFromAny(msg.sender, srAmt);
            if (jrAmt != 0) jrTranche.burnFromAny(msg.sender, jrAmt);
        }
        uint256 actualUnderlyingOut = srAmt == 0 && jrAmt == 0 || keepRemainders ? 0 : redeemUnderlyingOut;
        if (actualUnderlyingOut != 0) CoreRouterToken(underlying).mint(msg.sender, actualUnderlyingOut);
        return (actualUnderlyingOut, TokenAmount(address(srTranche), 0), TokenAmount(address(jrTranche), 0));
    }
}

contract CoreRouterControllerRecorder {
    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    struct TokenAmount {
        address token;
        uint256 amount;
    }

    struct ReserveAmounts {
        uint256 underlyingAmt;
        TokenAmount[] trancheAmts;
    }

    address public immutable underlying;
    address public immutable perpSr;
    address public immutable perpJr;

    uint256 public subDR = 11e17;
    uint256 public vmDR = 9e17;
    uint256 public srOut = 700;
    uint256 public jrOut = 900;
    uint256 public underlyingOut = 1_100;
    FeePerc public srFee = FeePerc(1e16, 2e15);
    FeePerc public jrFee = FeePerc(3e16, 4e15);

    TokenAmount[] private _srTrancheOut;
    TokenAmount[] private _jrTrancheOut;
    uint256 public srUnderlyingOut;
    uint256 public jrUnderlyingOut;
    address public manager;
    bytes32 public bondID;
    address public latestSrTranche;
    address public latestJrTranche;
    uint256 public upkeepCalls;

    event ControllerStep(bytes4 indexed selector, address indexed caller, uint256 a, uint256 b, uint256 c, uint256 d);

    constructor(address underlying_, address perpSr_, address perpJr_) {
        underlying = underlying_;
        perpSr = perpSr_;
        perpJr = perpJr_;
    }

    function configureDeviations(uint256 subDR_, uint256 vmDR_) external {
        subDR = subDR_;
        vmDR = vmDR_;
    }

    function configureBasket(
        uint256 srUnderlying,
        uint256 jrUnderlying,
        address srTranche,
        uint256 srTrancheAmt,
        address jrTranche,
        uint256 jrTrancheAmt
    ) external {
        srUnderlyingOut = srUnderlying;
        jrUnderlyingOut = jrUnderlying;
        delete _srTrancheOut;
        delete _jrTrancheOut;
        if (srTrancheAmt != 0) _srTrancheOut.push(TokenAmount(srTranche, srTrancheAmt));
        if (jrTrancheAmt != 0) _jrTrancheOut.push(TokenAmount(jrTranche, jrTrancheAmt));
    }

    function configureLatestBond(address manager_, bytes32 bondID_, address srTranche_, address jrTranche_) external {
        manager = manager_;
        bondID = bondID_;
        latestSrTranche = srTranche_;
        latestJrTranche = jrTranche_;
    }

    function latestBondInfo() external view returns (address, bytes32, address, address) {
        return (manager, bondID, latestSrTranche, latestJrTranche);
    }

    function upkeep() external {
        ++upkeepCalls;
        emit ControllerStep(msg.sig, msg.sender, 0, 0, 0, 0);
    }

    function systemDeviations() external view returns (uint256, uint256) {
        return (subDR, vmDR);
    }

    function flashMint2(uint256 srIn, uint256 jrIn, uint256 minSr, uint256 minJr)
        external
        returns (uint256, uint256, FeePerc memory, FeePerc memory)
    {
        emit ControllerStep(msg.sig, msg.sender, srIn, jrIn, minSr, minJr);
        if (srIn + jrIn != 0) IERC20(underlying).transferFrom(msg.sender, address(this), srIn + jrIn);
        uint256 actualSrOut = srIn == 0 ? 0 : srOut;
        uint256 actualJrOut = jrIn == 0 ? 0 : jrOut;
        if (actualSrOut != 0) MockERC20(perpSr).mint(msg.sender, actualSrOut);
        if (actualJrOut != 0) MockERC20(perpJr).mint(msg.sender, actualJrOut);
        return (actualSrOut, actualJrOut, srFee, jrFee);
    }

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256 minUnderlying)
        external
        returns (uint256, FeePerc memory, FeePerc memory)
    {
        emit ControllerStep(msg.sig, msg.sender, srIn, jrIn, minUnderlying, 0);
        if (srIn != 0) CoreRouterToken(perpSr).burnFromAny(msg.sender, srIn);
        if (jrIn != 0) CoreRouterToken(perpJr).burnFromAny(msg.sender, jrIn);
        if (underlyingOut != 0) MockERC20(underlying).mint(msg.sender, underlyingOut);
        return (underlyingOut, srFee, jrFee);
    }

    function mint2(TokenAmount calldata srIn, TokenAmount calldata jrIn, uint256 minSr, uint256 minJr)
        external
        returns (uint256, uint256, FeePerc memory, FeePerc memory)
    {
        emit ControllerStep(msg.sig, msg.sender, srIn.amount, jrIn.amount, minSr, minJr);
        if (srIn.amount != 0) IERC20(srIn.token).transferFrom(msg.sender, address(this), srIn.amount);
        if (jrIn.amount != 0) IERC20(jrIn.token).transferFrom(msg.sender, address(this), jrIn.amount);
        uint256 actualSrOut = srIn.amount == 0 ? 0 : srOut;
        uint256 actualJrOut = jrIn.amount == 0 ? 0 : jrOut;
        if (actualSrOut != 0) MockERC20(perpSr).mint(msg.sender, actualSrOut);
        if (actualJrOut != 0) MockERC20(perpJr).mint(msg.sender, actualJrOut);
        return (actualSrOut, actualJrOut, srFee, jrFee);
    }

    function redeem2(uint256 srIn, uint256 jrIn, uint256 minValue)
        external
        returns (ReserveAmounts memory srAmounts, ReserveAmounts memory jrAmounts, FeePerc memory, FeePerc memory)
    {
        emit ControllerStep(msg.sig, msg.sender, srIn, jrIn, minValue, 0);
        if (srIn != 0) CoreRouterToken(perpSr).burnFromAny(msg.sender, srIn);
        if (jrIn != 0) CoreRouterToken(perpJr).burnFromAny(msg.sender, jrIn);
        srAmounts.underlyingAmt = srUnderlyingOut;
        jrAmounts.underlyingAmt = jrUnderlyingOut;
        srAmounts.trancheAmts = _copy(_srTrancheOut);
        jrAmounts.trancheAmts = _copy(_jrTrancheOut);
        if (srUnderlyingOut + jrUnderlyingOut != 0) {
            MockERC20(underlying).mint(msg.sender, srUnderlyingOut + jrUnderlyingOut);
        }
        for (uint256 i; i < srAmounts.trancheAmts.length; ++i) {
            MockERC20(srAmounts.trancheAmts[i].token).mint(msg.sender, srAmounts.trancheAmts[i].amount);
        }
        for (uint256 i; i < jrAmounts.trancheAmts.length; ++i) {
            MockERC20(jrAmounts.trancheAmts[i].token).mint(msg.sender, jrAmounts.trancheAmts[i].amount);
        }
        return (srAmounts, jrAmounts, srFee, jrFee);
    }

    function _copy(TokenAmount[] storage source) private view returns (TokenAmount[] memory result) {
        result = new TokenAmount[](source.length);
        for (uint256 i; i < source.length; ++i) {
            result[i] = source[i];
        }
    }
}

contract CoreRouterTargetProbe is Test {
    address private constant TARGET_ROUTER = 0xE0940da48d4E16469F348173af5089AFD83FfF79;
    uint256 private constant PINNED_BLOCK = 54_990_962;

    CoreRouterToken private underlying;
    CoreRouterToken private perpSr;
    CoreRouterToken private perpJr;
    CoreRouterTranche private srTranche;
    CoreRouterTranche private jrTranche;
    CoreRouterControllerRecorder private controller;
    CoreRouterManagerRecorder private manager;
    bytes32 private constant BOND_ID = keccak256("target-core-router-probe-bond");

    function setUp() external {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), PINNED_BLOCK);
        underlying = new CoreRouterToken("Underlying", "UND", 8);
        perpSr = new CoreRouterToken("Perp SR", "pSR", 8);
        perpJr = new CoreRouterToken("Perp JR", "pJR", 8);
        manager = new CoreRouterManagerRecorder(address(underlying), BOND_ID);
        srTranche = manager.srTranche();
        jrTranche = manager.jrTranche();
        controller = new CoreRouterControllerRecorder(address(underlying), address(perpSr), address(perpJr));
        controller.configureLatestBond(address(manager), BOND_ID, address(srTranche), address(jrTranche));
    }

    function testTargetFlashMint2MovesFundsReturnsOutputsAndChecksPostDR() external {
        underlying.mint(address(this), 1_000);
        underlying.approve(TARGET_ROUTER, type(uint256).max);

        (
            uint256 srOut,
            uint256 jrOut,
            ITargetCoreRouterProbe.FeePerc memory srFee,
            ITargetCoreRouterProbe.FeePerc memory jrFee
        ) = ITargetCoreRouterProbe(TARGET_ROUTER).flashMint2(address(controller), 400, 600, 7, 9, _wide());

        assertEq(srOut, 700);
        assertEq(jrOut, 900);
        assertEq(srFee.totalFeePerc, 1e16);
        assertEq(srFee.protocolFeePerc, 2e15);
        assertEq(jrFee.totalFeePerc, 3e16);
        assertEq(jrFee.protocolFeePerc, 4e15);
        assertEq(underlying.balanceOf(address(controller)), 1_000);
        assertEq(perpSr.balanceOf(address(this)), 700);
        assertEq(perpJr.balanceOf(address(this)), 900);
        assertEq(underlying.balanceOf(TARGET_ROUTER), 0);
        assertEq(perpSr.balanceOf(TARGET_ROUTER), 0);
        assertEq(perpJr.balanceOf(TARGET_ROUTER), 0);

        controller.configureDeviations(11e17, 9e17);
        ITargetCoreRouterProbe.DRSlippage memory narrow = ITargetCoreRouterProbe.DRSlippage({
            subDR: ITargetCoreRouterProbe.Range({lower: 11e17 + 1, upper: type(uint256).max}),
            vmDR: ITargetCoreRouterProbe.Range({lower: 0, upper: type(uint256).max})
        });
        vm.expectRevert(bytes4(keccak256("SlippageExceededLimit()")));
        ITargetCoreRouterProbe(TARGET_ROUTER).flashMint2(address(controller), 0, 0, 0, 0, narrow);
    }

    function testTargetFlashRedeem2MovesFundsReturnsOutputsAndChecksPostDR() external {
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(TARGET_ROUTER, type(uint256).max);
        perpJr.approve(TARGET_ROUTER, type(uint256).max);

        (
            uint256 underlyingOut,
            ITargetCoreRouterProbe.FeePerc memory srFee,
            ITargetCoreRouterProbe.FeePerc memory jrFee
        ) = ITargetCoreRouterProbe(TARGET_ROUTER).flashRedeem2(address(controller), 300, 500, 17, _wide());

        assertEq(underlyingOut, 1_100);
        assertEq(srFee.totalFeePerc, 1e16);
        assertEq(jrFee.totalFeePerc, 3e16);
        assertEq(perpSr.balanceOf(address(this)), 0);
        assertEq(perpJr.balanceOf(address(this)), 0);
        assertEq(perpSr.balanceOf(TARGET_ROUTER), 0);
        assertEq(perpJr.balanceOf(TARGET_ROUTER), 0);
        assertEq(underlying.balanceOf(address(this)), 1_100);
        assertEq(underlying.balanceOf(TARGET_ROUTER), 0);
    }

    function testTargetMint2MovesTranchesReturnsOutputsAndChecksPostDR() external {
        srTranche.mint(address(this), 130);
        jrTranche.mint(address(this), 170);
        srTranche.approve(TARGET_ROUTER, type(uint256).max);
        jrTranche.approve(TARGET_ROUTER, type(uint256).max);

        ITargetCoreRouterProbe.TokenAmount memory srIn =
            ITargetCoreRouterProbe.TokenAmount({token: address(srTranche), amount: 130});
        ITargetCoreRouterProbe.TokenAmount memory jrIn =
            ITargetCoreRouterProbe.TokenAmount({token: address(jrTranche), amount: 170});
        (uint256 srOut, uint256 jrOut,,) =
            ITargetCoreRouterProbe(TARGET_ROUTER).mint2(address(controller), srIn, jrIn, 7, 9, _wide());

        assertEq(srOut, 700);
        assertEq(jrOut, 900);
        assertEq(srTranche.balanceOf(address(controller)), 130);
        assertEq(jrTranche.balanceOf(address(controller)), 170);
        assertEq(perpSr.balanceOf(address(this)), 700);
        assertEq(perpJr.balanceOf(address(this)), 900);
    }

    function testTargetRedeem2ReturnsTwoBasketsAndForwardsEveryAsset() external {
        controller.configureBasket(100, 200, address(srTranche), 31, address(jrTranche), 47);
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(TARGET_ROUTER, type(uint256).max);
        perpJr.approve(TARGET_ROUTER, type(uint256).max);

        (
            ITargetCoreRouterProbe.ReserveAmounts memory srAmounts,
            ITargetCoreRouterProbe.ReserveAmounts memory jrAmounts,
            ITargetCoreRouterProbe.FeePerc memory srFee,
            ITargetCoreRouterProbe.FeePerc memory jrFee
        ) = ITargetCoreRouterProbe(TARGET_ROUTER).redeem2(address(controller), 300, 500, 3, _wide());

        assertEq(srAmounts.underlyingAmt, 100);
        assertEq(jrAmounts.underlyingAmt, 200);
        assertEq(srAmounts.trancheAmts.length, 1);
        assertEq(jrAmounts.trancheAmts.length, 1);
        assertEq(srAmounts.trancheAmts[0].token, address(srTranche));
        assertEq(srAmounts.trancheAmts[0].amount, 31);
        assertEq(jrAmounts.trancheAmts[0].token, address(jrTranche));
        assertEq(jrAmounts.trancheAmts[0].amount, 47);
        assertEq(srFee.totalFeePerc, 1e16);
        assertEq(jrFee.totalFeePerc, 3e16);
        assertEq(underlying.balanceOf(address(this)), 300);
        assertEq(srTranche.balanceOf(address(this)), 31);
        assertEq(jrTranche.balanceOf(address(this)), 47);
        assertEq(underlying.balanceOf(TARGET_ROUTER), 0);
        assertEq(srTranche.balanceOf(TARGET_ROUTER), 0);
        assertEq(jrTranche.balanceOf(TARGET_ROUTER), 0);
    }

    function testTargetTrancheAndMintBothSidesAndOptionalUpkeep() external {
        underlying.mint(address(this), 100);
        underlying.approve(TARGET_ROUTER, type(uint256).max);

        (
            uint256 srOut,
            uint256 jrOut,
            ITargetCoreRouterProbe.TokenAmount memory returnedSr,
            ITargetCoreRouterProbe.TokenAmount memory returnedJr
        ) = ITargetCoreRouterProbe(TARGET_ROUTER)
            .trancheAndMint(address(controller), 100, 7, 9, true, true, true, _wide());

        assertEq(controller.upkeepCalls(), 1);
        assertEq(srOut, 700);
        assertEq(jrOut, 900);
        assertEq(returnedSr.token, address(srTranche));
        assertEq(returnedSr.amount, 0);
        assertEq(returnedJr.token, address(jrTranche));
        assertEq(returnedJr.amount, 0);
        assertEq(underlying.balanceOf(address(manager)), 100);
        assertEq(perpSr.balanceOf(address(this)), 700);
        assertEq(perpJr.balanceOf(address(this)), 900);
        assertEq(srTranche.balanceOf(TARGET_ROUTER), 0);
        assertEq(jrTranche.balanceOf(TARGET_ROUTER), 0);
    }

    function testTargetTrancheAndMintReturnsUnmintedSideToCaller() external {
        underlying.mint(address(this), 100);
        underlying.approve(TARGET_ROUTER, type(uint256).max);

        (
            uint256 srOut,
            uint256 jrOut,
            ITargetCoreRouterProbe.TokenAmount memory returnedSr,
            ITargetCoreRouterProbe.TokenAmount memory returnedJr
        ) = ITargetCoreRouterProbe(TARGET_ROUTER)
            .trancheAndMint(address(controller), 100, 7, 0, true, false, false, _wide());

        assertEq(controller.upkeepCalls(), 0);
        assertEq(srOut, 700);
        assertEq(jrOut, 0);
        assertEq(returnedSr.amount, 0);
        assertEq(returnedJr.token, address(jrTranche));
        assertEq(returnedJr.amount, 300);
        assertEq(jrTranche.balanceOf(address(this)), 300);
        assertEq(perpSr.balanceOf(address(this)), 700);
        assertEq(perpJr.balanceOf(address(this)), 0);
    }

    function testTargetTrancheAndMintBothFalseReturnsBothTranches() external {
        underlying.mint(address(this), 100);
        underlying.approve(TARGET_ROUTER, type(uint256).max);

        (
            uint256 srOut,
            uint256 jrOut,
            ITargetCoreRouterProbe.TokenAmount memory returnedSr,
            ITargetCoreRouterProbe.TokenAmount memory returnedJr
        ) = ITargetCoreRouterProbe(TARGET_ROUTER)
            .trancheAndMint(address(controller), 100, 0, 0, false, false, false, _wide());

        assertEq(srOut, 0);
        assertEq(jrOut, 0);
        assertEq(returnedSr.amount, 200);
        assertEq(returnedJr.amount, 300);
        assertEq(srTranche.balanceOf(address(this)), 200);
        assertEq(jrTranche.balanceOf(address(this)), 300);
    }

    function testTargetTrancheAndMintDelegatesUnexpectedDepositAssetValidationToController() external {
        manager.configureBehavior(false, true);
        underlying.mint(address(this), 100);
        underlying.approve(TARGET_ROUTER, type(uint256).max);

        (uint256 srOut, uint256 jrOut,,) = ITargetCoreRouterProbe(TARGET_ROUTER)
            .trancheAndMint(address(controller), 100, 0, 0, true, true, false, _wide());
        assertEq(srOut, 700);
        assertEq(jrOut, 900);
        assertEq(manager.unexpectedTranche().balanceOf(address(controller)), 200);
        assertEq(jrTranche.balanceOf(address(controller)), 300);
    }

    function testTargetRedeem3CombinesPairedTranchesIntoUnderlying() external {
        controller.configureBasket(100, 200, address(srTranche), 31, address(jrTranche), 47);
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(TARGET_ROUTER, type(uint256).max);
        perpJr.approve(TARGET_ROUTER, type(uint256).max);

        (uint256 underlyingOut, ITargetCoreRouterProbe.TokenAmount[] memory returnedTranches) =
            ITargetCoreRouterProbe(TARGET_ROUTER).redeem3(address(controller), 300, 500, 3, _wide());

        assertEq(underlyingOut, 800);
        assertEq(returnedTranches.length, 0);
        assertEq(underlying.balanceOf(address(this)), 800);
        assertEq(srTranche.balanceOf(TARGET_ROUTER), 0);
        assertEq(jrTranche.balanceOf(TARGET_ROUTER), 0);
    }

    function testTargetRedeem3ReturnsUnpairedTrancheBalances() external {
        manager.configureBehavior(true, false);
        controller.configureBasket(100, 200, address(srTranche), 31, address(jrTranche), 47);
        perpSr.mint(address(this), 300);
        perpJr.mint(address(this), 500);
        perpSr.approve(TARGET_ROUTER, type(uint256).max);
        perpJr.approve(TARGET_ROUTER, type(uint256).max);

        (uint256 underlyingOut, ITargetCoreRouterProbe.TokenAmount[] memory returnedTranches) =
            ITargetCoreRouterProbe(TARGET_ROUTER).redeem3(address(controller), 300, 500, 3, _wide());

        assertEq(underlyingOut, 300);
        assertEq(returnedTranches.length, 2);
        assertEq(returnedTranches[0].token, address(srTranche));
        assertEq(returnedTranches[0].amount, 31);
        assertEq(returnedTranches[1].token, address(jrTranche));
        assertEq(returnedTranches[1].amount, 47);
        assertEq(srTranche.balanceOf(address(this)), 31);
        assertEq(jrTranche.balanceOf(address(this)), 47);
    }

    function testTargetRedeem3RejectsTrancheOutsideManagerPair() external {
        CoreRouterTranche foreign = manager.unexpectedTranche();
        controller.configureBasket(100, 0, address(foreign), 31, address(0), 0);
        perpSr.mint(address(this), 300);
        perpSr.approve(TARGET_ROUTER, type(uint256).max);

        vm.expectRevert(bytes4(keccak256("UnexpectedAsset()")));
        ITargetCoreRouterProbe(TARGET_ROUTER).redeem3(address(controller), 300, 0, 3, _wide());
        assertEq(perpSr.balanceOf(address(this)), 300);
        assertEq(foreign.balanceOf(address(this)), 0);
    }

    function _wide() private pure returns (ITargetCoreRouterProbe.DRSlippage memory) {
        return ITargetCoreRouterProbe.DRSlippage({
            subDR: ITargetCoreRouterProbe.Range({lower: 0, upper: type(uint256).max}),
            vmDR: ITargetCoreRouterProbe.Range({lower: 0, upper: type(uint256).max})
        });
    }
}
