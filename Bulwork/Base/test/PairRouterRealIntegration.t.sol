// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BondIssuer} from "../src/bond/BondIssuer.sol";
import {BondsManager} from "../src/bond/BondsManager.sol";
import {Tranche} from "../src/bond/Tranche.sol";
import {PerpController} from "../src/controller/PerpController.sol";
import {GenesisSeeder} from "../src/deploy/GenesisSeeder.sol";
import {IBondsManager} from "../src/interfaces/IBondsManager.sol";
import {IBasePairRouter} from "../src/interfaces/IBasePairRouter.sol";
import {IPairRouter} from "../src/interfaces/IPairRouter.sol";
import {IPerpToken} from "../src/interfaces/IPerpToken.sol";
import {IUnderlyingPerpVault} from "../src/interfaces/IUnderlyingPerpVault.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {FeePolicy} from "../src/policy/FeePolicy.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";
import {PairRouter} from "../src/router/PairRouter.sol";
import {UniswapV3DexStrategy} from "../src/strategy/UniswapV3DexStrategy.sol";
import {UnderlyingPerpVault} from "../src/vault/UnderlyingPerpVault.sol";
import {UsdVault} from "../src/vault/UsdVault.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPriceOracle} from "./mocks/MockPriceOracle.sol";
import {MockUniswapV3Pool} from "./mocks/MockUniswapV3Pool.sol";

contract PairRouterRealIntegrationTest is Test {
    uint256 private constant INITIAL_UNDERLYING = 100_000_000;
    uint256 private constant MAX_JR_IDLE_TOP_UP = INITIAL_UNDERLYING + 1_000;
    uint256 private constant INITIAL_PRICE = 80_000e18;
    uint256 private constant JR_VAULT_SEED = 1_000_000;
    uint256 private constant USD_VAULT_SEED = 100_000e6;
    address private constant LOCKED_LIQUIDITY = 0x000000000000000000000000000000000000dEaD;
    address private constant RECEIVER = address(0xCAFE);
    address private constant USER = address(0xBEEF);

    struct LocalSystem {
        MockERC20 underlying;
        MockERC20 usd;
        MockPriceOracle oracle;
        BondsManager manager;
        BondIssuer issuer;
        PerpToken perpSr;
        PerpToken perpJr;
        PerpController controller;
        GenesisSeeder seeder;
        MockUniswapV3Pool pool;
        UniswapV3DexStrategy strategy;
        UsdVault usdVault;
        UnderlyingPerpVault jrVault;
        PairRouter router;
    }

    function setUp() public {
        vm.warp(1_800_000_000);
    }

    function testBaseInterfaceBothInputsCallerSettlementAndTwoAssetExit() public {
        assertEq(IBasePairRouter.deposit.selector, bytes4(0x0176cb45));
        assertEq(IBasePairRouter.redeem.selector, bytes4(0xb2a72016));
        LocalSystem memory s = _deploySystem();
        _deployPeriphery(s);
        IBasePairRouter router = IBasePairRouter(address(s.router));
        IBasePairRouter.Range memory range = IBasePairRouter.Range(0, type(uint256).max);
        IBasePairRouter.DRSlippage memory bounds = IBasePairRouter.DRSlippage(range, range);
        s.usd.mint(USER, 20e6);
        s.underlying.mint(USER, 75_000);
        vm.startPrank(USER);
        s.usd.approve(address(router), 20e6);
        s.underlying.approve(address(router), 75_000);
        IBasePairRouter.DepositResult memory r = router.deposit(
            address(s.usdVault),
            address(s.jrVault),
            address(s.strategy),
            IBasePairRouter.DepositOrder(20e6, 75_000, 0, 0, 0, 10_000),
            IBasePairRouter.DepositLimits(1, 1, bounds, true)
        );
        assertGt(r.usdVaultNotesAmtOut, 0);
        assertGt(r.jrVaultNotesAmtOut, 0);
        assertEq(r.usdVaultNotesAmtOut, s.usdVault.balanceOf(USER));
        assertEq(r.jrVaultNotesAmtOut, s.jrVault.balanceOf(USER));
        assertEq(r.refund.underlyingAmt, s.underlying.balanceOf(USER));
        assertEq(r.refund.usdAmt, s.usd.balanceOf(USER));
        assertEq(r.refund.perpSrAmt, s.perpSr.balanceOf(USER));
        assertEq(r.refund.perpJrAmt, s.perpJr.balanceOf(USER));
        s.usdVault.approve(address(router), r.usdVaultNotesAmtOut);
        s.jrVault.approve(address(router), r.jrVaultNotesAmtOut);
        (uint256 usdOut, uint256 btcOut) = router.redeem(
            address(s.usdVault),
            address(s.jrVault),
            address(s.strategy),
            IBasePairRouter.RedeemOrder(r.usdVaultNotesAmtOut, r.jrVaultNotesAmtOut, type(uint256).max, 0, false),
            IBasePairRouter.RedeemLimits(1, 1, bounds, true)
        );
        vm.stopPrank();
        assertEq(s.usd.balanceOf(USER), r.refund.usdAmt + usdOut);
        assertEq(s.underlying.balanceOf(USER), r.refund.underlyingAmt + btcOut);
        assertEq(s.usdVault.balanceOf(USER), 0);
        assertEq(s.jrVault.balanceOf(USER), 0);
        _assertRouterDustFree(s);
    }

    function testRealCoreVaultDexPairDepositAndRedeemLifecycle() public {
        LocalSystem memory s = _deploySystem();
        _deployPeriphery(s);
        _convertJrVaultToPerpOnly(s);

        uint256 tradeUnderlying = 10_000;
        uint256 jrUnderlying = 50_000;
        uint256 totalUnderlying = tradeUnderlying + jrUnderlying;
        s.underlying.mint(USER, totalUnderlying);
        vm.startPrank(USER);
        s.underlying.approve(address(s.router), type(uint256).max);

        IPairRouter.DepositParams memory depositParams = IPairRouter.DepositParams({
            usdVault: address(s.usdVault),
            underlyingVault: address(s.jrVault),
            strategy: address(s.strategy),
            recipient: USER,
            underlyingIn: totalUnderlying,
            minUsdFromTrade: 0,
            underlyingToTrade: tradeUnderlying,
            srUnderlyingIn: 0,
            jrUnderlyingIn: jrUnderlying,
            minUsdNotes: 1,
            minUnderlyingNotes: 1,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: false
        });
        (uint256 usdNotes, uint256 jrNotes,,,,) = s.router.deposit(depositParams);
        emit log_named_uint("pair USD notes", usdNotes);
        emit log_named_uint("pair JR notes", jrNotes);
        assertGt(usdNotes, 0, "USD notes");
        assertGt(jrNotes, 0, "JR notes");
        assertEq(s.usdVault.balanceOf(USER), usdNotes, "USD notes delivered");
        assertEq(s.jrVault.balanceOf(USER), jrNotes, "JR notes delivered");

        s.usdVault.approve(address(s.router), usdNotes);
        s.jrVault.approve(address(s.router), jrNotes);
        uint256 userUsdBefore = s.usd.balanceOf(USER);
        uint256 userUnderlyingBefore = s.underlying.balanceOf(USER);
        IPairRouter.RedeemParams memory redeemParams = IPairRouter.RedeemParams({
            usdVault: address(s.usdVault),
            underlyingVault: address(s.jrVault),
            strategy: address(s.strategy),
            usdNotes: usdNotes,
            underlyingNotes: jrNotes,
            maxUsdRetained: type(uint256).max,
            underlyingToTrade: 0,
            runUpkeep: false,
            minUsdOut: 1,
            minUnderlyingOut: 1,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: false
        });
        (uint256 usdOut, uint256 underlyingOut) = s.router.redeem(redeemParams);
        vm.stopPrank();

        emit log_named_uint("pair USD output", usdOut);
        emit log_named_uint("pair underlying output", underlyingOut);

        assertEq(s.usd.balanceOf(USER) - userUsdBefore, usdOut, "USD settlement");
        assertEq(s.underlying.balanceOf(USER) - userUnderlyingBefore, underlyingOut, "underlying settlement");
        assertGt(usdOut, 0, "USD output");
        assertGt(underlyingOut, 0, "underlying output");
        assertEq(s.usdVault.balanceOf(USER), 0, "USD user notes burned");
        assertEq(s.jrVault.balanceOf(USER), 0, "JR user notes burned");
        _assertRouterDustFree(s);
    }

    function testMultiEpochRolloverPairLifecycleConservesAssetsAndIsAtomic() public {
        LocalSystem memory s = _deploySystem();
        _deployPeriphery(s);
        _convertJrVaultToPerpOnly(s);

        (uint256 usdNotes, uint256 jrNotes) = _pairDeposit(s);
        _assertAssetAccounting(s);

        _advanceIssueAndBalancedMint(s, 82_000e18);
        _assertAssetAccounting(s);
        _advanceIssueAndBalancedMint(s, 79_000e18);
        _assertAssetAccounting(s);
        _advanceIssueAndBalancedMint(s, 84_000e18);
        _assertAssetAccounting(s);

        assertEq(s.issuer.activeBondIDs().length, 4, "four live bond epochs");
        IPerpToken.ReserveTokens memory srBefore = s.perpSr.reserves();
        IPerpToken.ReserveTokens memory jrBefore = s.perpJr.reserves();
        assertGe(srBefore.trancheTokens.length, 4, "SR epochs registered");
        assertGe(jrBefore.trancheTokens.length, 4, "JR epochs registered");
        bytes32 beforeRollover = _fingerprint(s);

        s.controller.rollover();
        IPerpToken.ReserveTokens memory srAfter = s.perpSr.reserves();
        IPerpToken.ReserveTokens memory jrAfter = s.perpJr.reserves();
        assertNotEq(_fingerprint(s), beforeRollover, "rollover changes tracked system state");
        _assertAssetAccounting(s);

        vm.startPrank(USER);
        s.usdVault.approve(address(s.router), usdNotes);
        s.jrVault.approve(address(s.router), jrNotes);
        vm.stopPrank();

        IPairRouter.RedeemParams memory params = _redeemParams(s, usdNotes, jrNotes);
        uint256 snapshot = vm.snapshotState();
        vm.prank(USER);
        (uint256 exactUsdOut, uint256 exactUnderlyingOut) = s.router.redeem(params);
        assertGt(exactUsdOut, 0, "exact USD output");
        assertGt(exactUnderlyingOut, 0, "exact underlying output");
        emit log_named_uint("multi-epoch USD notes", usdNotes);
        emit log_named_uint("multi-epoch JR notes", jrNotes);
        emit log_named_uint("SR reserve rows before rollover", srBefore.trancheTokens.length);
        emit log_named_uint("SR reserve rows after rollover", srAfter.trancheTokens.length);
        emit log_named_uint("JR reserve rows before rollover", jrBefore.trancheTokens.length);
        emit log_named_uint("JR reserve rows after rollover", jrAfter.trancheTokens.length);
        emit log_named_uint("multi-epoch exact USD output", exactUsdOut);
        emit log_named_uint("multi-epoch exact underlying output", exactUnderlyingOut);
        assertTrue(vm.revertToState(snapshot));

        bytes32 beforeFailure = _fingerprint(s);
        params.minUnderlyingOut = exactUnderlyingOut + 1;
        vm.expectRevert(IPairRouter.SlippageTooHigh.selector);
        vm.prank(USER);
        s.router.redeem(params);
        assertEq(_fingerprint(s), beforeFailure, "failed redemption is atomic");

        params.minUsdOut = exactUsdOut;
        params.minUnderlyingOut = exactUnderlyingOut;
        uint256 userUsdBefore = s.usd.balanceOf(USER);
        uint256 userUnderlyingBefore = s.underlying.balanceOf(USER);
        vm.prank(USER);
        (uint256 usdOut, uint256 underlyingOut) = s.router.redeem(params);

        assertEq(usdOut, exactUsdOut, "inclusive exact USD minimum");
        assertEq(underlyingOut, exactUnderlyingOut, "inclusive exact underlying minimum");
        assertEq(s.usd.balanceOf(USER) - userUsdBefore, usdOut, "USD settled");
        assertEq(s.underlying.balanceOf(USER) - userUnderlyingBefore, underlyingOut, "underlying settled");
        assertEq(s.usdVault.balanceOf(USER), 0, "USD notes burned");
        assertEq(s.jrVault.balanceOf(USER), 0, "JR notes burned");
        _assertRouterDustFree(s);
        _assertAssetAccounting(s);
    }

    function _deploySystem() private returns (LocalSystem memory s) {
        s.underlying = new MockERC20("cbBTC", "cbBTC", 8);
        s.usd = new MockERC20("USD Coin", "USDC", 6);
        s.oracle = new MockPriceOracle(INITIAL_PRICE);

        Tranche trancheImplementation = new Tranche();
        BondsManager managerImplementation = new BondsManager();
        s.manager = BondsManager(
            address(
                new TransparentUpgradeableProxy(
                    address(managerImplementation),
                    address(this),
                    abi.encodeCall(BondsManager.init, (address(trancheImplementation)))
                )
            )
        );
        s.manager.addAsset(address(s.underlying));
        s.manager.updateOracle(address(s.underlying), address(s.oracle));

        BondIssuer issuerImplementation = new BondIssuer();
        s.issuer = BondIssuer(
            address(
                new TransparentUpgradeableProxy(
                    address(issuerImplementation),
                    address(this),
                    abi.encodeCall(BondIssuer.init, (address(s.manager), address(s.underlying)))
                )
            )
        );
        s.manager.addIssuer(address(s.issuer));

        s.perpSr = new PerpToken(
            "Clean-room cbBTC Senior",
            "cr-cbBTC-SR",
            address(s.underlying),
            address(s.manager),
            address(0),
            false,
            address(this)
        );
        s.perpJr = new PerpToken(
            "Clean-room cbBTC Junior",
            "cr-cbBTC-JR",
            address(s.underlying),
            address(s.manager),
            address(0),
            true,
            address(this)
        );

        PerpController controllerImplementation = new PerpController();
        s.controller = PerpController(
            address(
                new TransparentUpgradeableProxy(
                    address(controllerImplementation),
                    address(this),
                    abi.encodeCall(PerpController.init, (address(s.underlying), address(s.perpSr), address(s.perpJr)))
                )
            )
        );
        s.perpSr.updateController(address(s.controller));
        s.perpJr.updateController(address(s.controller));

        FeePolicy feeImplementation = new FeePolicy();
        FeePolicy feePolicy = FeePolicy(
            address(
                new TransparentUpgradeableProxy(
                    address(feeImplementation), address(this), abi.encodeCall(FeePolicy.init, ())
                )
            )
        );
        s.controller.updateFeePolicy(address(feePolicy));
        s.controller.updatePerpBalancer(address(new PerpBalancer()));
        s.controller.updateIssuer(address(s.issuer));
        s.controller.setUnderlyingOracle();

        (bool issued, BondIssuer.BondInfo memory info) = s.issuer.issue();
        assertTrue(issued);
        s.underlying.mint(address(this), INITIAL_UNDERLYING);
        s.underlying.approve(address(s.manager), INITIAL_UNDERLYING);
        (IBondsManager.TokenAmount memory srInput, IBondsManager.TokenAmount memory jrInput) =
            s.manager.deposit(info.bondID, INITIAL_UNDERLYING);

        s.seeder = new GenesisSeeder(address(this));
        s.underlying.mint(address(s.seeder), MAX_JR_IDLE_TOP_UP);
        IERC20(srInput.token).transfer(address(s.seeder), srInput.amount);
        IERC20(jrInput.token).transfer(address(s.seeder), jrInput.amount);
        s.controller.updateKeeper(address(s.seeder));
        s.seeder
            .bootstrap(
                s.controller, srInput.token, srInput.amount, jrInput.token, jrInput.amount, MAX_JR_IDLE_TOP_UP, RECEIVER
            );
        s.controller.updateKeeper(address(this));
        s.controller.pauseUserOps(false);
    }

    function _deployPeriphery(LocalSystem memory s) private {
        s.pool = new MockUniswapV3Pool(address(s.usd), address(s.underlying));
        s.strategy = new UniswapV3DexStrategy(address(s.usd), address(s.underlying), address(s.pool), 1);
        s.usd.mint(address(s.pool), 20_000_000e6);
        s.underlying.mint(address(s.pool), 100e8);
        s.pool.setExecutionEnabled(true);

        UsdVault usdImplementation = new UsdVault();
        s.usdVault = UsdVault(
            address(
                new ERC1967Proxy(
                    address(usdImplementation),
                    abi.encodeCall(
                        UsdVault.initLocal,
                        (
                            "Integrated USD Vault",
                            "iUSD",
                            address(s.usd),
                            address(s.perpSr),
                            address(s.underlying),
                            address(s.controller)
                        )
                    )
                )
            )
        );
        s.usd.mint(address(this), USD_VAULT_SEED);
        s.usd.approve(address(s.usdVault), USD_VAULT_SEED);
        assertGt(s.usdVault.initDeposit(USD_VAULT_SEED), 0);

        UnderlyingPerpVault jrImplementation = new UnderlyingPerpVault();
        s.jrVault = UnderlyingPerpVault(
            address(
                new ERC1967Proxy(
                    address(jrImplementation),
                    abi.encodeCall(
                        UnderlyingPerpVault.init,
                        ("Integrated JR Vault", "iJR", address(s.underlying), address(s.controller), false, false)
                    )
                )
            )
        );
        s.underlying.mint(address(this), JR_VAULT_SEED);
        s.underlying.approve(address(s.jrVault), JR_VAULT_SEED);
        assertGt(s.jrVault.initDeposit(JR_VAULT_SEED), 0);
        s.jrVault.updateMinRebalanceAmt(1);
        s.jrVault.updateMaxFlashFeePerc(uint64(1e18));
        s.router = new PairRouter();
    }

    function _convertJrVaultToPerpOnly(LocalSystem memory s) private {
        (uint256 subDr,) = s.controller.systemDeviations();
        uint96 target = uint96(subDr * 2);
        s.jrVault.updateTargetDR(target, IUnderlyingPerpVault.DRRange(target, target));
        (uint256 amount, bool minting) = s.jrVault.computeRebalanceAmount();
        assertTrue(minting, "JR vault mint direction");
        assertEq(amount, JR_VAULT_SEED, "all JR idle converted");
        s.jrVault.rebalance();
        assertEq(s.underlying.balanceOf(address(s.jrVault)), 0, "JR vault is perp-only");
        assertGt(s.perpJr.balanceOf(address(s.jrVault)), 0, "JR vault has perp");
    }

    function _pairDeposit(LocalSystem memory s) private returns (uint256 usdNotes, uint256 jrNotes) {
        uint256 tradeUnderlying = 10_000;
        uint256 jrUnderlying = 50_000;
        s.underlying.mint(USER, tradeUnderlying + jrUnderlying);

        vm.startPrank(USER);
        s.underlying.approve(address(s.router), type(uint256).max);
        IPairRouter.DepositParams memory params = IPairRouter.DepositParams({
            usdVault: address(s.usdVault),
            underlyingVault: address(s.jrVault),
            strategy: address(s.strategy),
            recipient: USER,
            underlyingIn: tradeUnderlying + jrUnderlying,
            minUsdFromTrade: 0,
            underlyingToTrade: tradeUnderlying,
            srUnderlyingIn: 0,
            jrUnderlyingIn: jrUnderlying,
            minUsdNotes: 1,
            minUnderlyingNotes: 1,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: false
        });
        (usdNotes, jrNotes,,,,) = s.router.deposit(params);
        vm.stopPrank();

        assertGt(usdNotes, 0, "USD notes");
        assertGt(jrNotes, 0, "JR notes");
        assertEq(s.usdVault.balanceOf(USER), usdNotes, "USD notes delivered");
        assertEq(s.jrVault.balanceOf(USER), jrNotes, "JR notes delivered");
        _assertRouterDustFree(s);
    }

    function _redeemParams(LocalSystem memory s, uint256 usdNotes, uint256 jrNotes)
        private
        pure
        returns (IPairRouter.RedeemParams memory)
    {
        return IPairRouter.RedeemParams({
            usdVault: address(s.usdVault),
            underlyingVault: address(s.jrVault),
            strategy: address(s.strategy),
            usdNotes: usdNotes,
            underlyingNotes: jrNotes,
            maxUsdRetained: type(uint256).max,
            underlyingToTrade: 0,
            runUpkeep: false,
            minUsdOut: 0,
            minUnderlyingOut: 0,
            minSubDr: 0,
            maxSubDr: type(uint256).max,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: false
        });
    }

    function _advanceIssueAndBalancedMint(LocalSystem memory s, uint256 price) private {
        skip(7 days);
        s.oracle.setPrice(price);
        s.controller.upkeep();
        BondIssuer.BondInfo memory info = s.issuer.latestBondInfo();

        s.underlying.mint(RECEIVER, 10_000_000);
        vm.startPrank(RECEIVER);
        s.underlying.approve(address(s.manager), type(uint256).max);
        (IBondsManager.TokenAmount memory srInput, IBondsManager.TokenAmount memory jrInput) =
            s.manager.deposit(info.bondID, 10_000_000);
        IERC20(srInput.token).approve(address(s.controller), type(uint256).max);
        IERC20(jrInput.token).approve(address(s.controller), type(uint256).max);
        s.controller
            .mint2(
                PerpController.TokenAmount(srInput.token, srInput.amount),
                PerpController.TokenAmount(jrInput.token, jrInput.amount),
                0,
                0
            );
        vm.stopPrank();
    }

    function _assertAssetAccounting(LocalSystem memory s) private view {
        assertEq(_trackedToken(s.underlying, s), s.underlying.totalSupply(), "underlying conservation");
        assertEq(_trackedToken(s.usd, s), s.usd.totalSupply(), "USD conservation");
        assertEq(_trackedToken(s.perpSr, s), s.perpSr.totalSupply(), "Perp SR conservation");
        assertEq(_trackedToken(s.perpJr, s), s.perpJr.totalSupply(), "Perp JR conservation");
        assertEq(_trackedToken(s.usdVault, s), s.usdVault.totalSupply(), "USD notes conservation");
        assertEq(_trackedToken(s.jrVault, s), s.jrVault.totalSupply(), "JR notes conservation");
    }

    function _trackedToken(IERC20 token, LocalSystem memory s) private view returns (uint256 total) {
        address[17] memory holders;
        holders[0] = address(this);
        holders[1] = USER;
        holders[2] = address(0xA11CE);
        holders[3] = address(0xB0B);
        holders[4] = RECEIVER;
        holders[5] = LOCKED_LIQUIDITY;
        holders[6] = address(s.manager);
        holders[7] = address(s.issuer);
        holders[8] = address(s.perpSr);
        holders[9] = address(s.perpJr);
        holders[10] = address(s.controller);
        holders[11] = address(s.seeder);
        holders[12] = address(s.pool);
        holders[13] = address(s.strategy);
        holders[14] = address(s.usdVault);
        holders[15] = address(s.jrVault);
        holders[16] = address(s.router);
        for (uint256 i; i < holders.length; ++i) {
            total += token.balanceOf(holders[i]);
        }
    }

    function _fingerprint(LocalSystem memory s) private view returns (bytes32) {
        (uint256 subDr, uint256 vmDr) = s.controller.systemDeviations();
        IPerpToken.ReserveTokens memory srReserve = s.perpSr.reserves();
        IPerpToken.ReserveTokens memory jrReserve = s.perpJr.reserves();
        bytes32 supplyHash = keccak256(
            abi.encode(
                s.underlying.totalSupply(),
                s.usd.totalSupply(),
                s.perpSr.totalSupply(),
                s.perpJr.totalSupply(),
                s.usdVault.totalSupply(),
                s.jrVault.totalSupply()
            )
        );
        bytes32 trackedHash = keccak256(
            abi.encode(
                _trackedToken(s.underlying, s),
                _trackedToken(s.usd, s),
                _trackedToken(s.perpSr, s),
                _trackedToken(s.perpJr, s),
                _trackedToken(s.usdVault, s),
                _trackedToken(s.jrVault, s)
            )
        );
        return keccak256(
            abi.encode(
                supplyHash,
                trackedHash,
                subDr,
                vmDr,
                srReserve,
                jrReserve,
                s.issuer.activeBondIDs(),
                s.usdVault.balanceOf(USER),
                s.jrVault.balanceOf(USER),
                s.underlying.balanceOf(USER),
                s.usd.balanceOf(USER)
            )
        );
    }

    function _assertRouterDustFree(LocalSystem memory s) private view {
        assertEq(s.underlying.balanceOf(address(s.router)), 0);
        assertEq(s.usd.balanceOf(address(s.router)), 0);
        assertEq(s.perpSr.balanceOf(address(s.router)), 0);
        assertEq(s.perpJr.balanceOf(address(s.router)), 0);
        assertEq(s.usdVault.balanceOf(address(s.router)), 0);
        assertEq(s.jrVault.balanceOf(address(s.router)), 0);
    }

    function testTwoAccountsAliceThenBob() public {
        _checkSequence(address(0xA11CE), address(0xB0B));
    }

    function testTwoAccountsBobThenAlice() public {
        _checkSequence(address(0xB0B), address(0xA11CE));
    }

    function testTwoDepositorsExitIndependentlyAfterRebalanceAndRollover() public {
        LocalSystem memory s = _deploySystem();
        _deployPeriphery(s);
        _convertJrVaultToPerpOnly(s);
        address alice = address(0xA11CE);
        address bob = address(0xB0B);
        _checkDeposit(s, alice);
        _checkDeposit(s, bob);
        _assertAssetAccounting(s);
        uint256[3] memory epochPrices = [uint256(82_000e18), 79_000e18, 84_000e18];
        for (uint256 i; i < epochPrices.length; ++i) {
            _advanceIssueAndBalancedMint(s, epochPrices[i]);
            if (i == 0) s.controller.rebalance();
        }
        s.controller.rollover();
        _assertAssetAccounting(s);
        bytes32 bobBefore = _checkWallet(s, bob);
        _checkExit(s, alice);
        assertEq(_checkWallet(s, bob), bobBefore);
        bytes32 aliceAfter = _checkWallet(s, alice);
        _checkExit(s, bob);
        assertEq(_checkWallet(s, alice), aliceAfter);
    }

    function _checkExit(LocalSystem memory s, address user) private {
        uint256 usdNotes = s.usdVault.balanceOf(user);
        uint256 jrNotes = s.jrVault.balanceOf(user);
        uint256 usdBefore = s.usd.balanceOf(user);
        uint256 btcBefore = s.underlying.balanceOf(user);
        IPairRouter.RedeemParams memory params = _redeemParams(s, usdNotes, jrNotes);
        params.minUsdOut = 1;
        params.minUnderlyingOut = 1;
        vm.startPrank(user);
        s.usdVault.approve(address(s.router), usdNotes);
        s.jrVault.approve(address(s.router), jrNotes);
        (uint256 usdOut, uint256 btcOut) = s.router.redeem(params);
        vm.stopPrank();
        assertEq(s.usd.balanceOf(user) - usdBefore, usdOut);
        assertEq(s.underlying.balanceOf(user) - btcBefore, btcOut);
        assertEq(s.usdVault.balanceOf(user), 0);
        assertEq(s.jrVault.balanceOf(user), 0);
        _assertRouterDustFree(s);
        _assertAssetAccounting(s);
    }

    function _checkSequence(address first, address second) private {
        LocalSystem memory s = _deploySystem();
        _deployPeriphery(s);
        _convertJrVaultToPerpOnly(s);
        _assertRouterDustFree(s);
        _checkDeposit(s, first);
        bytes32 firstHoldings = _checkWallet(s, first);
        _checkDeposit(s, second);
        assertEq(firstHoldings, _checkWallet(s, first), "first holder wallet stable through second deposit");
    }

    function _checkWallet(LocalSystem memory s, address user) private view returns (bytes32) {
        return keccak256(
            abi.encode(
                s.underlying.balanceOf(user),
                s.usd.balanceOf(user),
                s.perpSr.balanceOf(user),
                s.perpJr.balanceOf(user),
                s.usdVault.balanceOf(user),
                s.jrVault.balanceOf(user)
            )
        );
    }

    struct DepositExpectation {
        uint256 usdReserveBefore;
        uint256 usdSupplyBefore;
        uint256 jrSupplyBefore;
        uint256 expectedUsdNotes;
        uint256 expectedUsd;
        uint256 budget;
        uint256 remainder;
    }

    struct DepositReceipt {
        uint256 usdNotes;
        uint256 jrNotes;
        uint256 btcRefund;
        uint256 usdRefund;
        uint256 srRefund;
        uint256 jrRefund;
    }

    function _checkDeposit(LocalSystem memory s, address user) private {
        DepositExpectation memory want;
        uint256 size = user == address(0xA11CE) ? 1 : 2;
        want.budget = size * 60_000;
        want.remainder = size == 1 ? 17 : 29;
        want.expectedUsd = s.strategy.quote(address(s.underlying), address(s.usd), 10_000 * size);
        want.usdReserveBefore = s.usd.balanceOf(address(s.usdVault));
        want.usdSupplyBefore = s.usdVault.totalSupply();
        want.jrSupplyBefore = s.jrVault.totalSupply();
        want.expectedUsdNotes = want.expectedUsd * want.usdSupplyBefore / want.usdReserveBefore;
        s.underlying.mint(user, want.budget + want.remainder);
        PairRouter.TargetDepositParams memory p;
        p.usdVault = address(s.usdVault);
        p.underlyingVault = address(s.jrVault);
        p.strategy = address(s.strategy);
        p.underlyingIn = want.budget + want.remainder;
        p.underlyingToTrade = 10_000 * size;
        p.jrUnderlyingIn = 50_000 * size;
        p.minUsdNotes = 1;
        p.minUnderlyingNotes = 1;
        p.maxSubDr = type(uint256).max;
        p.maxVmDr = type(uint256).max;
        vm.startPrank(user);
        s.underlying.approve(address(s.router), p.underlyingIn);
        (bool success, bytes memory out) = address(s.router).call(abi.encodeWithSelector(bytes4(0x0176cb45), p));
        vm.stopPrank();
        assertTrue(success, "normal two-vault deposit");
        DepositReceipt memory result = abi.decode(out, (DepositReceipt));
        assertEq(result.btcRefund, want.remainder, "expected input want.remainder");
        assertEq(s.underlying.balanceOf(user), want.remainder, "wallet BTC refund");
        assertEq(result.usdRefund, 0);
        assertEq(result.srRefund, 0);
        assertEq(result.jrRefund, 0);
        assertEq(s.usd.balanceOf(user), 0);
        assertEq(s.perpSr.balanceOf(user), 0);
        assertEq(s.perpJr.balanceOf(user), 0);
        assertEq(result.usdNotes, want.expectedUsdNotes, "independently priced USD notes");
        assertEq(s.usd.balanceOf(address(s.usdVault)) - want.usdReserveBefore, want.expectedUsd, "vault USD inflow");
        assertGt(result.jrNotes, 0);
        assertEq(s.usdVault.balanceOf(user), result.usdNotes);
        assertEq(s.jrVault.balanceOf(user), result.jrNotes);
        assertEq(s.usdVault.totalSupply() - want.usdSupplyBefore, result.usdNotes);
        assertEq(s.jrVault.totalSupply() - want.jrSupplyBefore, result.jrNotes);
        _assertRouterDustFree(s);
        emit log_named_uint("deposit cbBTC base units", want.budget + want.remainder);
        emit log_named_uint("returned cbBTC base units", result.btcRefund);
        emit log_named_uint("USD notes credited base units", result.usdNotes);
        emit log_named_uint("JR vault notes credited base units", result.jrNotes);
    }
}
