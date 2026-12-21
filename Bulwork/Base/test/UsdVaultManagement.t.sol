// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IUsdVault} from "../src/interfaces/IUsdVault.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {UsdVault} from "../src/vault/UsdVault.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPriceOracle} from "./mocks/MockPriceOracle.sol";

contract ManagementControllerMock {
    struct PerpState {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
    }

    struct SystemState {
        PerpState perpSr;
        PerpState perpJr;
    }

    address public immutable underlying;
    address public immutable perpSr;
    address public immutable underlyingOracle;
    uint256 public targetSystemRatio = 2e18;

    constructor(address underlying_, address perpSr_, address underlyingOracle_) {
        underlying = underlying_;
        perpSr = perpSr_;
        underlyingOracle = underlyingOracle_;
    }

    function systemReserveState() external pure returns (SystemState memory state) {
        return state;
    }

    function systemDeviations() external pure returns (uint256 subDR, uint256 vmDR) {
        return (0, 0);
    }
}

contract ManagementDexMock {
    bool public healthy;

    constructor(bool healthy_) {
        healthy = healthy_;
    }

    function setHealthy(bool healthy_) external {
        healthy = healthy_;
    }

    function isHealthy() external view returns (bool) {
        return healthy;
    }
}

contract UsdVaultManagementTest is Test {
    uint256 private constant WAD = 1e18;
    address private constant USER = address(0xBEEF);
    address private constant KEEPER = address(0xCA11);

    MockERC20 private usd;
    MockERC20 private underlying;
    MockERC20 private perpSr;
    MockPriceOracle private oracle;
    ManagementControllerMock private controller;
    ManagementDexMock private dex;
    UsdVault private vault;

    function setUp() public {
        usd = new MockERC20("USD", "USD", 6);
        underlying = new MockERC20("BTC", "BTC", 8);
        perpSr = new MockERC20("Perp SR", "PSR", 8);
        oracle = new MockPriceOracle(80_000e18);
        controller = new ManagementControllerMock(address(underlying), address(perpSr), address(oracle));
        dex = new ManagementDexMock(true);

        UsdVault implementation = new UsdVault();
        vault = UsdVault(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(
                        UsdVault.init, ("USD Senior Vault", "USD-SR", address(usd), address(controller), address(dex))
                    )
                )
            )
        );
    }

    function testTargetInitializerDefaultsDependenciesApprovalsAndReplay() public view {
        assertEq(vault.name(), "USD Senior Vault");
        assertEq(vault.symbol(), "USD-SR");
        assertEq(vault.ONE(), WAD);
        assertEq(vault.owner(), address(this));
        assertEq(vault.keeper(), address(this));
        assertFalse(vault.paused());
        assertEq(vault.usd(), address(usd));
        assertEq(vault.underlying(), address(underlying));
        assertEq(vault.perpSr(), address(perpSr));
        assertEq(vault.perpController(), address(controller));
        assertEq(vault.dexStrategy(), address(dex));
        assertEq(vault.usdOracle(), address(0));
        assertEq(vault.maxUsdDeviationPerc(), 5e15);
        assertEq(vault.maxUnderlyingDeviationPerc(), 25e15);
        assertEq(vault.maxFlashMintFeePerc(), 1e15);
        assertEq(vault.maxFlashRedeemFeePerc(), 1e15);
        assertEq(vault.minOpUsdVal(), 0);
        assertEq(vault.rebalanceFreqSec(), 86_400);
        assertEq(vault.rebalanceOffsetSec(), 0);
        assertEq(vault.activeRebalanceDelaySec(), 0);
        assertEq(vault.maxDeploymentVelocityPerc(), 0.33e18);
        assertEq(vault.targetDR(), WAD);
        (uint96 lower, uint96 upper) = vault.eqDRRange();
        assertEq(lower, WAD);
        assertEq(upper, WAD);
        assertEq(vault.oracleDeviationPerc(), 1.5e15);
        assertEq(usd.allowance(address(vault), address(dex)), type(uint256).max);
        assertEq(underlying.allowance(address(vault), address(dex)), type(uint256).max);
        assertEq(underlying.allowance(address(vault), address(controller)), type(uint256).max);
        assertEq(perpSr.allowance(address(vault), address(controller)), type(uint256).max);

        (IUsdVault.SwapTerms memory underlyingIn, IUsdVault.SwapTerms memory usdIn) = vault.maxAcceptableTerms();
        assertEq(underlyingIn.tokenIn, address(underlying));
        assertEq(underlyingIn.tokenOut, address(usd));
        assertEq(underlyingIn.minTokenInAmt, 0);
        assertEq(underlyingIn.maxTokenOutAmt, 0);
        assertEq(usdIn.tokenIn, address(usd));
        assertEq(usdIn.tokenOut, address(underlying));
        assertEq(usdIn.minTokenInAmt, 0);
        assertEq(usdIn.maxTokenOutAmt, 0);
    }

    function testTargetGetterAbiReturnsExpandedUint96Values() public view {
        (bool rangeOk, bytes memory rangeData) = address(vault).staticcall(abi.encodeWithSignature("eqDRRange()"));
        assertTrue(rangeOk);
        assertEq(rangeData.length, 64);
        (uint96 lower, uint96 upper) = abi.decode(rangeData, (uint96, uint96));
        assertEq(lower, WAD);
        assertEq(upper, WAD);

        (bool usdOk, bytes memory usdData) = address(vault).staticcall(abi.encodeWithSignature("usdUnitAmt()"));
        assertTrue(usdOk);
        assertEq(usdData.length, 32);
        assertEq(abi.decode(usdData, (uint96)), 1e6);

        (bool underlyingOk, bytes memory underlyingData) =
            address(vault).staticcall(abi.encodeWithSignature("underlyingUnitAmt()"));
        assertTrue(underlyingOk);
        assertEq(underlyingData.length, 32);
        assertEq(abi.decode(underlyingData, (uint96)), 1e8);
    }

    function testTargetInitializerReplayIsRejected() public {
        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        vault.init("again", "AGAIN", address(usd), address(controller), address(dex));
    }

    function testTargetInitializerDependencyBoundariesMatchObservedCalls() public {
        UsdVault emptyMetadata = _deployTargetVault("", "", address(usd), address(controller), address(dex));
        assertEq(emptyMetadata.name(), "");
        assertEq(emptyMetadata.symbol(), "");

        _assertRawInitFailure(address(0), address(controller), address(dex));
        _assertRawInitFailure(address(usd), address(0), address(dex));
        _assertRawInitFailure(address(usd), address(controller), address(0));
    }

    function testOwnerSettersKeeperPauseAndAllowanceRotation() public {
        ManagementDexMock replacement = new ManagementDexMock(true);
        MockPriceOracle replacementOracle = new MockPriceOracle(1e18);

        vault.updateDexStrategy(address(replacement));
        assertEq(vault.dexStrategy(), address(replacement));
        assertEq(usd.allowance(address(vault), address(dex)), 0);
        assertEq(underlying.allowance(address(vault), address(dex)), 0);
        assertEq(usd.allowance(address(vault), address(replacement)), type(uint256).max);
        assertEq(underlying.allowance(address(vault), address(replacement)), type(uint256).max);

        vault.updateHealthCheckParams(address(replacementOracle), 11, 22);
        vault.updateOpLimits(33, 44, 55);
        vault.updateSessionParams(100, 20, 30, 40);
        vault.updateTargetDR(100, IUsdVault.Range({lower: 90, upper: 110}));
        vault.updateOracleDeviationPerc(66);
        vault.updateKeeper(KEEPER);

        assertEq(vault.usdOracle(), address(replacementOracle));
        assertEq(vault.maxUsdDeviationPerc(), 11);
        assertEq(vault.maxUnderlyingDeviationPerc(), 22);
        assertEq(vault.minOpUsdVal(), 33);
        assertEq(vault.maxFlashMintFeePerc(), 44);
        assertEq(vault.maxFlashRedeemFeePerc(), 55);
        assertEq(vault.rebalanceFreqSec(), 100);
        assertEq(vault.rebalanceOffsetSec(), 20);
        assertEq(vault.activeRebalanceDelaySec(), 30);
        assertEq(vault.maxDeploymentVelocityPerc(), 40);
        assertEq(vault.targetDR(), 100);
        (uint96 lower, uint96 upper) = vault.eqDRRange();
        assertEq(lower, 90);
        assertEq(upper, 110);
        assertEq(vault.oracleDeviationPerc(), 66);

        vm.expectRevert(UsdVault.UnauthorizedCall.selector);
        vault.pause();
        vm.prank(KEEPER);
        vault.pause();
        assertTrue(vault.paused());
        vm.prank(KEEPER);
        vault.unpause();
        assertFalse(vault.paused());
    }

    function testAuthorizationAndParameterBoundariesMatchTarget() public {
        bytes memory ownerError = abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", USER);
        vm.startPrank(USER);
        vm.expectRevert(ownerError);
        vault.updateKeeper(USER);
        vm.expectRevert(ownerError);
        vault.updateDexStrategy(address(dex));
        vm.expectRevert(ownerError);
        vault.updateHealthCheckParams(address(0), 0, 0);
        vm.expectRevert(ownerError);
        vault.updateOpLimits(0, 0, 0);
        vm.expectRevert(ownerError);
        vault.updateSessionParams(1, 0, 0, 0);
        vm.expectRevert(ownerError);
        vault.updateTargetDR(1, IUsdVault.Range({lower: 1, upper: 1}));
        vm.expectRevert(ownerError);
        vault.updateOracleDeviationPerc(0);
        vm.stopPrank();

        vault.updateKeeper(address(0));
        assertEq(vault.keeper(), address(0));

        ManagementDexMock unhealthy = new ManagementDexMock(false);
        vm.expectRevert(abi.encodeWithSelector(UsdVault.OpUnavailable.selector, "strategy"));
        vault.updateDexStrategy(address(unhealthy));
        (bool zeroDexOk, bytes memory zeroDexResult) =
            address(vault).call(abi.encodeCall(vault.updateDexStrategy, (address(0))));
        assertFalse(zeroDexOk);
        assertEq(zeroDexResult.length, 0);

        vault.updateHealthCheckParams(address(0), uint64(WAD), uint64(WAD));
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateHealthCheckParams(address(0), uint64(WAD + 1), 0);
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateHealthCheckParams(address(0), 0, uint64(WAD + 1));

        vault.updateOpLimits(0, uint64(WAD - 1), uint64(WAD - 1));
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateOpLimits(0, uint64(WAD), 0);
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateOpLimits(0, 0, uint64(WAD));

        vm.expectRevert(UsdVault.InvalidParamDefn.selector);
        vault.updateSessionParams(0, 0, 0, 0);
        vm.expectRevert(UsdVault.InvalidParamDefn.selector);
        vault.updateSessionParams(100, 100, 0, 0);
        vault.updateSessionParams(100, 99, 0, uint64(WAD));
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateSessionParams(100, 99, 0, uint64(WAD + 1));

        vm.expectRevert(UsdVault.InvalidRange.selector);
        vault.updateTargetDR(100, IUsdVault.Range({lower: 101, upper: 99}));
        vm.expectRevert(UsdVault.InvalidRange.selector);
        vault.updateTargetDR(120, IUsdVault.Range({lower: 90, upper: 110}));

        vault.updateOracleDeviationPerc(int64(int256(WAD - 1)));
        vault.updateOracleDeviationPerc(int64(-int256(WAD) + 1));
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateOracleDeviationPerc(int64(int256(WAD)));
        vm.expectRevert(UsdVault.InvalidPerc.selector);
        vault.updateOracleDeviationPerc(int64(-int256(WAD)));
    }

    function testPauseMatrixAndStandardBurnSemantics() public {
        usd.mint(address(this), 20_002);
        usd.approve(address(vault), type(uint256).max);
        uint256 notes = vault.initDeposit(10_001);
        assertGt(notes, 2);
        uint256 supplyBefore = vault.totalSupply();

        vault.burn(1);
        vault.approve(USER, 1);
        vm.prank(USER);
        vault.burnFrom(address(this), 1);
        assertEq(vault.totalSupply(), supplyBefore - 2);

        vault.pause();
        vm.expectRevert(bytes4(keccak256("EnforcedPause()")));
        vault.deposit(0, 0);
        vm.expectRevert(bytes4(keccak256("EnforcedPause()")));
        vault.redeem(0);
        vm.expectRevert(bytes4(keccak256("EnforcedPause()")));
        vault.rebalance();
        vm.expectRevert(bytes4(keccak256("EnforcedPause()")));
        vault.upkeep();

        vault.burn(0);
        vault.transfer(USER, 0);
        vm.expectRevert(UsdVault.VaultInitialized.selector);
        vault.initDeposit(10_001);
    }

    function _deployTargetVault(
        string memory name_,
        string memory symbol_,
        address usd_,
        address controller_,
        address dex_
    ) private returns (UsdVault deployed) {
        UsdVault implementation = new UsdVault();
        deployed = UsdVault(
            address(
                new ERC1967Proxy(
                    address(implementation), abi.encodeCall(UsdVault.init, (name_, symbol_, usd_, controller_, dex_))
                )
            )
        );
    }

    function _assertRawInitFailure(address usd_, address controller_, address dex_) private {
        UsdVault implementation = new UsdVault();
        UsdVault uninitialized = UsdVault(address(new ERC1967Proxy(address(implementation), "")));
        (bool ok, bytes memory result) =
            address(uninitialized).call(abi.encodeCall(UsdVault.init, ("Invalid", "INV", usd_, controller_, dex_)));
        assertFalse(ok);
        if (result.length >= 4) assertEq(bytes4(result), bytes4(0));
    }
}

contract PerpTokenInitializerTest is Test {
    function testSrAndJrProxyInitializersMatchObservedTargetFieldsAndReplayProtection() public {
        _testProxyInit(false, "Proxy Senior", "pSR");
        _testProxyInit(true, "Proxy Junior", "pJR");
    }

    function testProxyInitializerAllowsObservedZeroDependencies() public {
        MockERC20 underlying = new MockERC20("BTC", "BTC", 8);
        PerpToken implementation = new PerpToken(
            "Implementation", "IMPL", address(underlying), address(0xB0D), address(0xC0DE), false, address(this)
        );
        PerpToken zeroUnderlying = PerpToken(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(PerpToken.init, ("Zero Underlying", "ZU", address(0), address(0xC0DE)))
                )
            )
        );
        assertEq(zeroUnderlying.underlying(), address(0));

        PerpToken zeroController = PerpToken(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(PerpToken.init, ("Zero Controller", "ZC", address(underlying), address(0)))
                )
            )
        );
        assertEq(zeroController.controller(), address(0));
    }

    function _testProxyInit(bool junior, string memory name_, string memory symbol_) private {
        MockERC20 underlying = new MockERC20("BTC", "BTC", 8);
        address controller = address(0xC0DE);
        PerpToken implementation = new PerpToken(
            "Implementation", "IMPL", address(underlying), address(0xB0D), controller, junior, address(this)
        );
        PerpToken token = PerpToken(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(PerpToken.init, (name_, symbol_, address(underlying), controller))
                )
            )
        );

        assertEq(token.name(), name_);
        assertEq(token.symbol(), symbol_);
        assertEq(token.decimals(), 8);
        assertEq(token.underlying(), address(underlying));
        assertEq(token.controller(), controller);
        assertEq(token.owner(), address(this));

        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        token.init(name_, symbol_, address(underlying), controller);
    }
}
