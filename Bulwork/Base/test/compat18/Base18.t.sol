// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IUsdVault} from "../../src/interfaces/IUsdVault.sol";
import {IUnderlyingPerpVault} from "../../src/interfaces/IUnderlyingPerpVault.sol";
import {BondsManager} from "../../src/bond/BondsManager.sol";
import {BondIssuer} from "../../src/bond/BondIssuer.sol";
import {PerpController} from "../../src/controller/PerpController.sol";
import {PerpToken} from "../../src/perp/PerpToken.sol";
import {PerpBalancer} from "../../src/policy/PerpBalancer.sol";
import {FeePolicy} from "../../src/policy/FeePolicy.sol";
import {IPerpToken} from "../../src/interfaces/IPerpToken.sol";
import {IBondsManager} from "../../src/interfaces/IBondsManager.sol";
import {Local18Perp} from "../../local18/Local18Perps.sol";
import {DiffFeePolicy} from "../differential/DiffFeePolicy.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// Synthetic, local-only settlement fixture. Both transferred balances are read from the tokens.
contract FixtureNote is MockERC20 {
    address public immutable manager;

    function burn(address from, uint256 amount) external {
        require(msg.sender == manager);
        _burn(from, amount);
    }
    bytes32 public constant bondID = bytes32(uint256(81));

    constructor() MockERC20("Fixture Note", "FX", 8) {
        manager = msg.sender;
    }
}

contract FixtureIssue {
    FixtureNote public sr = new FixtureNote();
    FixtureNote public jr = new FixtureNote();
    uint256 public count;

    function otherNote() external returns (address) {
        return address(new FixtureNote());
    }
    error Retry();
    bool public stopped;

    function stop(bool value) external {
        stopped = value;
    }

    function tranches(bytes32) external view returns (address, address) {
        return (address(sr), address(jr));
    }

    function deposit(bytes32, uint256 amount)
        external
        returns (IBondsManager.TokenAmount memory, IBondsManager.TokenAmount memory)
    {
        if (stopped) revert Retry();
        sr.mint(msg.sender, amount);
        jr.mint(msg.sender, amount);
        return (IBondsManager.TokenAmount(address(sr), amount), IBondsManager.TokenAmount(address(jr), amount));
    }

    function redeem(bytes32, uint256 a, uint256 b)
        external
        returns (uint256, IBondsManager.TokenAmount memory, IBondsManager.TokenAmount memory)
    {
        if (stopped) revert Retry();
        count++;
        uint256 paired = a < b ? a : b;
        if (paired > 0) {
            sr.burn(msg.sender, paired);
            jr.burn(msg.sender, paired);
        }
        return (0, IBondsManager.TokenAmount(address(sr), paired), IBondsManager.TokenAmount(address(jr), paired));
    }
}

// ABI of the compiled deployment script. Consume the same artifact as Anvil, without
// embedding a second copy of every contract creation bytecode in the test contract.
interface ILocalSetup {
    struct CoreDeployment {
        MockERC20 underlying;
        address underlyingOracle;
        BondsManager manager;
        BondIssuer issuer;
        PerpToken perpSr;
        PerpToken perpJr;
        PerpController controller;
        FeePolicy feePolicy;
        address balancer;
        address planGuard;
        address seeder;
        address firstBondSr;
        address firstBondJr;
    }

    struct PeripheryDeployment {
        address usd;
        address usdOracle;
        address pool;
        address dexStrategy;
        address inventory;
        IUnderlyingPerpVault jrVault;
        IUnderlyingPerpVault srVault;
        IUsdVault usdVault;
        address usdRouter;
        address underlyingRouter;
        address pairRouter;
    }
    function run() external returns (CoreDeployment memory, PeripheryDeployment memory);
}

abstract contract BaseBehavior is Test {
    ILocalSetup.CoreDeployment internal core;
    ILocalSetup.PeripheryDeployment internal ext;
    address internal constant ADMIN = address(0xA11CE);
    address internal constant USER = address(0xBEEF);
    bytes32 internal constant IMPL = bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1);

    function _fresh(address instance, bytes memory init) private returns (address) {
        address impl = address(uint160(uint256(vm.load(instance, IMPL))));
        assertGt(impl.code.length, 0);
        return address(new ERC1967Proxy(impl, init));
    }

    function _noOwner() private {
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", USER));
        vm.prank(USER);
    }

    function test01_IssuerInitialStateAndReplay() public {
        BondIssuer x =
            BondIssuer(_fresh(address(core.issuer), abi.encodeCall(BondIssuer.init, (address(0), address(0)))));
        assertEq(x.owner(), address(this));
        assertEq(x.minIssueTimeIntervalSec(), 7 days);
        assertEq(x.maxMaturitySec(), 0);
        assertEq(x.issueWindowOffsetSec(), 0);
        assertEq(x.srTrancheRatio(), 0);
        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        x.init(address(0), address(0));
        assertEq(core.issuer.maxMaturitySec(), 28 days);
        assertEq(core.issuer.issueWindowOffsetSec(), 19 hours);
    }

    function test02_AssetOwnerAndDuplicates() public {
        _noOwner();
        core.manager.addAsset(address(0));
        uint256 beforeCount = core.manager.assetCount();
        vm.startPrank(ADMIN);
        core.manager.addAsset(address(0));
        vm.expectRevert(BondsManager.DuplicateAsset.selector);
        core.manager.addAsset(address(0));
        vm.stopPrank();
        assertEq(core.manager.assetCount(), beforeCount + 1);
        assertEq(core.manager.assetAt(beforeCount), address(0));
    }

    function test03_IssuerOwnerAndDuplicates() public {
        _noOwner();
        core.manager.addIssuer(address(0));
        vm.startPrank(ADMIN);
        core.manager.addIssuer(address(0));
        vm.expectRevert(BondsManager.DuplicateIssuer.selector);
        core.manager.addIssuer(address(0));
        core.manager.removeIssuer(address(0));
        vm.stopPrank();
    }

    function test04_ManagerInitialStateAndReplay() public {
        BondsManager x = BondsManager(_fresh(address(core.manager), abi.encodeCall(BondsManager.init, (address(0)))));
        assertEq(x.trancheImpl(), address(0));
        assertEq(x.owner(), address(this));
        assertEq(x.assetCount(), 0);
        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        x.init(address(1));
    }

    function test05_PriceConfigurationBeforeListing() public {
        _noOwner();
        core.manager.updateOracle(USER, address(123));
        uint256 beforeCount = core.manager.assetCount();
        vm.prank(ADMIN);
        core.manager.updateOracle(USER, address(123));
        assertEq(core.manager.oracles(USER), address(123));
        assertEq(core.manager.assetCount(), beforeCount);
    }

    function test06_ControllerInitialStateAndReplay() public {
        PerpController x = PerpController(
            _fresh(address(core.controller), abi.encodeCall(PerpController.init, (address(0), address(0), address(0))))
        );
        assertEq(x.owner(), address(this));
        assertEq(x.keeper(), address(this));
        assertEq(x.targetSystemRatio(), 3e18);
        assertEq(x.targetPerpJrVM(), 133e16);
        assertEq(x.valueCap(), type(uint256).max);
        assertEq(x.minMaturitySec(), 1);
        assertEq(x.minCleanupVal(), 0);
        assertEq(x.perpJrReservedUnderlyingAmt(), 0);
        assertEq(x.perpJrReservedUnderlyingPerc(), 0);
        assertEq(x.rebalanceFreqSec(), 1 days);
        assertEq(x.rebalanceWindowLengthSec(), 0);
        assertEq(x.rebalanceWindowOffsetSec(), 0);
        assertFalse(x.userOpsPaused());
        assertFalse(x.systemOpsPaused());
        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        x.init(address(0), address(0), address(0));
    }

    function test07_IndependentSwapperPermissions() public {
        _noOwner();
        ext.usdVault.updateSwapper(USER, true);
        vm.startPrank(ADMIN);
        ext.usdVault.updateSwapper(USER, true);
        ext.usdVault.updateSwapper(address(0), true);
        assertTrue(ext.usdVault.isSwapper(address(0)));
        ext.usdVault.updateSwapper(address(0), false);
        vm.stopPrank();
        assertFalse(ext.usdVault.isSwapper(address(0)));
        assertTrue(ext.usdVault.isSwapper(USER));
    }

    function _rows(address token, uint256 amount) private pure returns (PerpBalancer.ReserveAmounts memory r) {
        r.trancheAmts = new PerpBalancer.TokenAmount[](1);
        r.trancheAmts[0] = PerpBalancer.TokenAmount(token, amount);
    }

    // Use the shared getter for both runtimes. The product-only trancheTokens shortcut is not on Base.
    function _notes(PerpToken pool) internal view returns (address[] memory list) {
        IPerpToken.ReserveTokens memory r = pool.reserves();
        list = new address[](r.trancheTokens.length);
        for (uint256 i; i < list.length; ++i) {
            list[i] = r.trancheTokens[i].token;
        }
    }

    function _listed(PerpToken pool, address note) private view returns (bool) {
        address[] memory rows = _notes(pool);
        for (uint256 i; i < rows.length; ++i) {
            if (rows[i] == note) return true;
        }
        return false;
    }

    function test08_JRControlledRolloverAndSettlement() public {
        FixtureIssue issue = new FixtureIssue();
        IPerpToken.BondDeposit[] memory requests = new IPerpToken.BondDeposit[](1);
        requests[0] = IPerpToken.BondDeposit(bytes32(uint256(81)), 17);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        core.perpJr.bondDepositsForRollover(address(issue), requests);
        vm.prank(address(core.controller));
        core.perpJr.bondDepositsForRollover(address(issue), requests);
        assertEq(issue.jr().balanceOf(address(core.perpJr)), 17);
        assertTrue(_listed(core.perpJr, address(issue.sr())));
        assertTrue(_listed(core.perpJr, address(issue.jr())));
        issue.stop(true);
        vm.expectRevert(FixtureIssue.Retry.selector);
        vm.prank(address(core.controller));
        core.perpJr.bondDepositsForRollover(address(issue), requests);
        assertEq(issue.jr().balanceOf(address(core.perpJr)), 17);
    }

    function _receive(PerpToken pool) private {
        FixtureIssue issue = new FixtureIssue();
        address note = address(issue.sr());
        issue.sr().mint(address(pool), 9);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        pool.handleTransferReservesIn(_rows(note, 9));
        vm.prank(address(core.controller));
        pool.handleTransferReservesIn(_rows(note, 9));
        assertTrue(_listed(pool, note));
        assertFalse(_listed(pool, address(issue.jr())));
        assertEq(issue.count(), 1);
        address other = issue.otherNote();
        vm.expectRevert(Local18Perp.UnexpectedAsset.selector);
        vm.prank(address(core.controller));
        pool.handleTransferReservesIn(_rows(other, 0));
        assertFalse(_listed(pool, other));
        assertEq(issue.count(), 1);
    }

    function _recover(PerpToken pool) private {
        FixtureIssue issue = new FixtureIssue();
        address note = address(issue.sr());
        issue.sr().mint(address(pool), 10);
        issue.jr().mint(address(pool), 6);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        pool.recover();
        vm.prank(address(core.controller));
        pool.registerTranche(note);
        bytes32 prior = keccak256(abi.encode(_notes(pool)));
        issue.stop(true);
        vm.expectRevert(FixtureIssue.Retry.selector);
        vm.prank(address(core.controller));
        pool.recover();
        assertEq(keccak256(abi.encode(_notes(pool))), prior);
        assertEq(issue.sr().balanceOf(address(pool)), 10);
        issue.stop(false);
        vm.prank(address(core.controller));
        pool.recover();
        assertEq(issue.sr().balanceOf(address(pool)), 4);
        assertEq(issue.jr().balanceOf(address(pool)), 0);
        assertTrue(_listed(pool, note));
        assertEq(issue.count(), 1);
    }

    function _register(PerpToken pool) private {
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        pool.registerTranche(USER);
        uint256 start = _notes(pool).length + 1;
        vm.startPrank(address(core.controller));
        assertTrue(pool.registerTranche(USER));
        assertFalse(pool.registerTranche(USER));
        for (uint256 i = start; i < 50; ++i) {
            assertTrue(pool.registerTranche(address(uint160(2000 + i))));
        }
        vm.expectRevert(PerpToken.ReserveOverflow.selector);
        pool.registerTranche(address(0x7777));
        vm.stopPrank();
        // Capacity is tested above. Placeholder addresses are not ERC20 contracts.
        // Both implementations must reject the impossible balance read.
        vm.expectRevert();
        pool.reserves();
    }

    function _transfer(PerpToken pool) private {
        MockERC20 token = new MockERC20("Test receipt", "TEST", 8);
        token.mint(address(pool), 11);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        pool.transferReservesTo(USER, _rows(address(token), 3));
        vm.prank(address(core.controller));
        pool.transferReservesTo(USER, _rows(address(token), 3));
        assertEq(token.balanceOf(USER), 3);
        assertTrue(_listed(pool, address(token)));
        vm.prank(address(core.controller));
        pool.transferReservesTo(USER, _rows(address(token), 8));
        assertEq(token.balanceOf(USER), 11);
        assertFalse(_listed(pool, address(token)));
        uint256 beforeVal = core.underlying.balanceOf(address(pool));
        bytes32 rows = keccak256(abi.encode(_notes(pool)));
        core.underlying.mint(address(pool), 1);
        PerpBalancer.ReserveAmounts memory order = _rows(address(token), 1);
        order.underlyingAmt = 1;
        uint256 userBefore = core.underlying.balanceOf(USER);
        vm.expectRevert();
        vm.prank(address(core.controller));
        pool.transferReservesTo(USER, order);
        assertEq(core.underlying.balanceOf(USER), userBefore);
        assertEq(core.underlying.balanceOf(address(pool)), beforeVal + 1);
        assertEq(keccak256(abi.encode(_notes(pool))), rows);
    }

    function test09_JRReceive() public {
        _receive(core.perpJr);
    }

    function test10_JRRecoverAndRollback() public {
        _recover(core.perpJr);
    }

    function test11_JRRegistrationAndCapacity() public {
        _register(core.perpJr);
    }

    function test12_JRTransferAndRollback() public {
        _transfer(core.perpJr);
    }

    function test13_SRReceive() public {
        _receive(core.perpSr);
    }

    function test14_SRRecoverAndRollback() public {
        _recover(core.perpSr);
    }

    function test15_SRRegistrationAndCapacity() public {
        _register(core.perpSr);
    }

    function test16_SRTransferAndRollback() public {
        _transfer(core.perpSr);
    }

    function test17_RemoveRetainsIndependentPriceSource() public {
        vm.startPrank(ADMIN);
        core.manager.addAsset(USER);
        core.manager.updateOracle(USER, address(0x123));
        vm.stopPrank();
        _noOwner();
        core.manager.removeAsset(USER);
        vm.startPrank(ADMIN);
        core.manager.removeAsset(USER);
        assertEq(core.manager.oracles(USER), address(0x123));
        vm.expectRevert(BondsManager.UnexpectedAsset.selector);
        core.manager.removeAsset(USER);
        core.manager.addAsset(USER);
        assertEq(core.manager.oracles(USER), address(0x123));
        vm.stopPrank();
    }

    function _sample() private pure returns (FeePolicy.Fees memory) {
        FeePolicy.Curve memory c =
            FeePolicy.Curve(FeePolicy.Point(0, 0), FeePolicy.Point(1, 0), FeePolicy.Point(2, 0), FeePolicy.Point(3, 0));
        return FeePolicy.Fees(c, c, c, c, 0, 0);
    }

    function test18_FeeScheduleBoundsAndPriority() public {
        FeePolicy.Fees memory regular = _sample();
        _noOwner();
        core.feePolicy.updateFeeParams(regular, regular);
        vm.startPrank(ADMIN);
        FeePolicy.Fees memory candidate = _sample();
        candidate.subDRUp.p2.y = 1;
        core.feePolicy.updateFeeParams(candidate, regular);
        candidate = _sample();
        candidate.vmDRDown.p1.y = 1e18 + 1;
        core.feePolicy.updateFeeParams(regular, candidate);
        candidate = _sample();
        candidate.vmDRUp.p3.y = 1;
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        core.feePolicy.updateFeeParams(candidate, regular);
        candidate = _sample();
        candidate.vmDRDown.p3.x = 1;
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        core.feePolicy.updateFeeParams(regular, candidate);
        candidate = _sample();
        candidate.subDRDown.p1 = FeePolicy.Point(1, 0);
        candidate.subDRDown.p2 = FeePolicy.Point(2, 1);
        candidate.subDRDown.p3 = FeePolicy.Point(3, 1);
        candidate.subDRDown.p4 = FeePolicy.Point(4, 1);
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        core.feePolicy.updateFeeParams(candidate, regular);
        candidate = _sample();
        candidate.basePerc = 1e18;
        core.feePolicy.updateFeeParams(candidate, regular);
        candidate.basePerc = 1e18 + 1;
        vm.expectRevert(FeePolicy.InvalidPerc.selector);
        core.feePolicy.updateFeeParams(candidate, regular);
        candidate.vmDRUp.p1.x = 2;
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        core.feePolicy.updateFeeParams(candidate, regular);
        vm.stopPrank();
        (,,,, uint64 fee,) = core.feePolicy.perpSrFees();
        assertEq(fee, 1e18);
    }

    function test19_FeeInitialStateAndReplay() public {
        FeePolicy fresh = FeePolicy(_fresh(address(core.feePolicy), abi.encodeCall(FeePolicy.init, ())));
        for (uint256 i; i < 2; ++i) {
            FeePolicy.Fees memory fees = DiffFeePolicy.readFees(fresh, i == 0);
            FeePolicy.Debasement memory funding = DiffFeePolicy.readDebasement(fresh, i == 0);
            assertEq(keccak256(abi.encode(fees)), 0x5198658fe0b1ecae333a30d2696faa46b2b177d796c33f75f3f4748b996199b9);
            assertEq(fees.basePerc, 0);
            assertEq(fees.flashBasePerc, 5e15);
            assertEq(funding.lag, 30);
            assertEq(funding.tvlPercLimits.lower, 5e15);
            assertEq(funding.tvlPercLimits.upper, 25e15);
        }
        assertEq(fresh.protocolFeeCollector(), address(this));
        assertEq(fresh.owner(), address(this));
        assertEq(fresh.protocolMaxOpFeePerc(), 0);
        assertEq(fresh.perpSrAUMFeePerc(), 0);
        assertEq(fresh.perpJrAUMFeePerc(), 0);
        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        fresh.init();
    }
}

contract Base18Test is BaseBehavior {
    function _setupScript() private returns (ILocalSetup) {
        return ILocalSetup(vm.deployCode("DeployBaseLocal.s.sol:DeployBaseLocal"));
    }

    function setUp() public {
        (core, ext) = _setupScript().run();
    }

    function testOperatingProfileBeforeOrders() public view {
        for (uint256 i; i < 2; ++i) {
            FeePolicy.Fees memory f = DiffFeePolicy.readFees(core.feePolicy, i == 0);
            FeePolicy.Debasement memory d = DiffFeePolicy.readDebasement(core.feePolicy, i == 0);
            assertEq(keccak256(abi.encode(f)), 0xc7a784edb4669a4107c6f7110cb5504c4eecb13a75ec19af1c44a97396920b4a);
            assertEq(f.basePerc, 0);
            assertEq(f.flashBasePerc, 0);
            assertEq(d.lag, 168);
            assertEq(d.tvlPercLimits.lower, i == 0 ? 13_689_300_000_000 : 4_544_800_000_000);
            assertEq(d.tvlPercLimits.upper, i == 0 ? 1_642_710_500_000_000 : 547_570_200_000_000);
        }
        assertEq(core.feePolicy.protocolFeeCollector(), ADMIN);
    }

    function _fingerprint(ILocalSetup setup) private returns (bytes32) {
        (ILocalSetup.CoreDeployment memory c, ILocalSetup.PeripheryDeployment memory p) = setup.run();
        address[5] memory proxies =
            [address(c.issuer), address(c.manager), address(c.controller), address(c.feePolicy), address(p.usdVault)];
        bytes32[5] memory hashes;
        for (uint256 i; i < 5; ++i) {
            address impl = address(uint160(uint256(vm.load(proxies[i], IMPL))));
            assertGt(impl.code.length, 0);
            hashes[i] = impl.codehash;
        }
        vm.prank(address(c.controller));
        assertTrue(c.perpJr.registerTranche(USER));
        vm.prank(address(c.controller));
        assertTrue(c.perpSr.registerTranche(USER));
        return keccak256(
            abi.encode(
                hashes,
                address(c.perpJr).codehash,
                address(c.perpSr).codehash,
                c.controller.valueCap(),
                p.usdVault.targetDR()
            )
        );
    }

    function testBothBaseEntryNamesUseSameRules() public {
        // Identical starting nonce gives the embedded PerpMath and Manager addresses the same value.
        uint256 checkpoint = vm.snapshotState();
        bytes32 defaultRoute = _fingerprint(_setupScript());
        assertTrue(vm.revertToState(checkpoint));
        ILocalSetup oldName = ILocalSetup(vm.deployCode("DeployBase18Local.s.sol:DeployBase18Local"));
        assertEq(defaultRoute, _fingerprint(oldName));
    }

    function testRegistryCountWithReadableBalances() public {
        for (uint256 j; j < 2; ++j) {
            PerpToken pool = j == 0 ? core.perpJr : core.perpSr;
            uint256 n = _notes(pool).length;
            for (uint256 i = n; i < 50; ++i) {
                MockERC20 token = new MockERC20("Fixture", "FX", 8);
                vm.prank(address(core.controller));
                assertTrue(pool.registerTranche(address(token)));
            }
            assertEq(_notes(pool).length, 50);
        }
    }

    function testConfiguredBaseTenParameters() public view {
        assertEq(core.controller.valueCap(), 25e8);
        assertEq(ext.usdVault.targetDR(), 1_053_564_994_000_000_000);
        (uint96 lower, uint96 upper) = ext.usdVault.eqDRRange();
        assertEq(lower, 1_047_835_644_900_000_000);
        assertEq(upper, 1_059_242_161_600_000_000);
        assertEq(ext.usdVault.minOpUsdVal(), 250e18);
        assertEq(ext.usdVault.rebalanceOffsetSec(), 3600);
        assertEq(ext.usdVault.activeRebalanceDelaySec(), 1800);
        assertEq(ext.usdVault.oracleDeviationPerc(), 1e16);
        assertEq(ext.jrVault.rebalanceOffsetSec(), 2400);
        assertEq(ext.srVault.rebalanceOffsetSec(), 3000);
        (lower, upper) = ext.srVault.eqDRRange();
        assertEq(lower, 1_050_706_901_900_000_000);
        assertEq(upper, 1_056_410_040_700_000_000);
        assertEq(core.controller.targetSystemRatio(), 2_847_475_019_000_000_000);
        assertEq(core.controller.targetPerpJrVM(), 1_333_333_333_000_000_000);
        assertFalse(core.controller.userOpsPaused());
    }

    function testPublicNetworkDeploymentBlocked() public {
        ILocalSetup d = _setupScript();
        vm.chainId(8453);
        vm.expectRevert("Base profile requires a local chain");
        d.run();
    }
}
