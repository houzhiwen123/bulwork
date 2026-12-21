// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {IBondsManager} from "../src/interfaces/IBondsManager.sol";
import {IPerpToken} from "../src/interfaces/IPerpToken.sol";
import {ITranche} from "../src/interfaces/ITranche.sol";
import {BondsManager} from "../src/bond/BondsManager.sol";
import {BondIssuer} from "../src/bond/BondIssuer.sol";
import {Tranche} from "../src/bond/Tranche.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPriceOracle} from "./mocks/MockPriceOracle.sol";
import {SettlementReference} from "./ref/SettlementReference.sol";

contract BondsManagerTest is Test {
    uint256 private constant WAD = 1e18;

    MockERC20 private underlying;
    MockPriceOracle private oracle;
    BondsManager private manager;

    function setUp() public {
        vm.warp(1_800_000_000);
        underlying = new MockERC20("cbBTC", "cbBTC", 8);
        oracle = new MockPriceOracle(80_248_101_897_110_000_000_000);
        Tranche trancheImplementation = new Tranche();
        BondsManager implementation = new BondsManager();
        TransparentUpgradeableProxy proxy = new TransparentUpgradeableProxy(
            address(implementation), address(this), abi.encodeCall(BondsManager.init, (address(trancheImplementation)))
        );
        manager = BondsManager(address(proxy));
        manager.addAsset(address(underlying));
        manager.updateOracle(address(underlying), address(oracle));
        manager.addIssuer(address(this));
    }

    function testLocalAdminHardeningRemainsExplicitTargetDivergence() public {
        vm.expectRevert(BondsManager.InvalidParamDefn.selector);
        manager.addAsset(address(0));

        address extraAsset = address(0xA551);
        address extraOracle = address(0x0A11CE);
        manager.addAsset(extraAsset);
        manager.updateOracle(extraAsset, extraOracle);
        manager.removeAsset(extraAsset);
        assertEq(manager.oracles(extraAsset), address(0), "local removal clears stale oracle");

        vm.expectRevert(BondsManager.UnexpectedAsset.selector);
        manager.updateOracle(address(0xDEAD), extraOracle);

        vm.expectRevert(BondsManager.InvalidParamDefn.selector);
        manager.addIssuer(address(0));

        vm.expectRevert(BondsManager.UnknownIssuer.selector);
        manager.removeIssuer(address(0xDEAD));
    }

    function testBondIdAndDepositConstructionVector() public {
        uint64 ratio = 300_000_000_000_000_000;
        uint64 maturity = uint64(block.timestamp + 100);
        (bytes32 bondID, IBondsManager.BondData memory bond) = manager.createBond(address(underlying), ratio, maturity);
        bytes32 expectedID =
            keccak256(abi.encode(address(manager), address(underlying), ratio, maturity, oracle.price()));
        assertEq(bondID, expectedID);
        assertEq(ITranche(bond.senior).manager(), address(manager));
        assertEq(ITranche(bond.senior).bondID(), bondID);
        assertTrue(ITranche(bond.senior).isSenior());
        assertFalse(ITranche(bond.junior).isSenior());

        underlying.mint(address(this), 250_003);
        underlying.approve(address(manager), type(uint256).max);
        (, IBondsManager.TokenAmount memory sr, IBondsManager.TokenAmount memory jr) = _deposit(bondID, 250_003);
        assertEq(sr.amount, 6_018_679_865);
        assertEq(jr.amount, 14_043_586_353);
        assertEq(manager.bondClaim(bondID), 250_003);
        assertEq(ITranche(bond.senior).decimals(), 8);
    }

    function testCreateBondEmitsTargetBondCreatedLayout() public {
        uint64 ratio = 300_000_000_000_000_000;
        uint64 maturity = uint64(block.timestamp + 100);

        vm.recordLogs();
        (bytes32 bondID, IBondsManager.BondData memory bond) = manager.createBond(address(underlying), ratio, maturity);
        Vm.Log[] memory entries = vm.getRecordedLogs();

        bytes32 expectedTopic0 = keccak256("BondCreated(bytes32,address,uint64,uint64,address,address,uint256)");
        bool found;
        for (uint256 i; i < entries.length; ++i) {
            Vm.Log memory entry = entries[i];
            if (entry.emitter != address(manager) || entry.topics.length == 0 || entry.topics[0] != expectedTopic0) {
                continue;
            }

            found = true;
            assertEq(entry.topics.length, 2, "only bondID is indexed");
            assertEq(entry.topics[1], bondID, "indexed bondID");
            (
                address loggedUnderlying,
                uint64 loggedRatio,
                uint64 loggedMaturity,
                address loggedSenior,
                address loggedJunior,
                uint256 loggedOpenPrice
            ) = abi.decode(entry.data, (address, uint64, uint64, address, address, uint256));
            assertEq(loggedUnderlying, address(underlying));
            assertEq(loggedRatio, ratio);
            assertEq(loggedMaturity, maturity);
            assertEq(loggedSenior, bond.senior);
            assertEq(loggedJunior, bond.junior);
            assertEq(loggedOpenPrice, oracle.price());
        }
        assertTrue(found, "BondCreated was not emitted");
    }

    function testBondsDataUsesTargetExpandedReturnLayout() public {
        uint64 ratio = 300_000_000_000_000_000;
        uint64 maturity = uint64(block.timestamp + 100);
        (bytes32 bondID, IBondsManager.BondData memory expected) =
            manager.createBond(address(underlying), ratio, maturity);

        (bool ok, bytes memory data) =
            address(manager).staticcall(abi.encodeWithSelector(bytes4(keccak256("bondsData(bytes32)")), bondID));
        assertTrue(ok);
        assertEq(data.length, 10 * 32, "ten expanded ABI words");

        (
            address returnedUnderlying,
            uint64 returnedRatio,
            bool returnedMature,
            uint64 returnedMaturity,
            address returnedSenior,
            address returnedJunior,
            uint256 returnedOpenPrice,
            uint256 returnedUnderlyingBal,
            uint256 returnedSrClaim,
            uint256 returnedJrClaim
        ) = abi.decode(data, (address, uint64, bool, uint64, address, address, uint256, uint256, uint256, uint256));

        assertEq(returnedUnderlying, expected.underlying);
        assertEq(returnedRatio, expected.srTrancheRatio);
        assertEq(returnedMature, expected.isMature);
        assertEq(returnedMaturity, expected.maturityDate);
        assertEq(returnedSenior, expected.senior);
        assertEq(returnedJunior, expected.junior);
        assertEq(returnedOpenPrice, expected.openPrice);
        assertEq(returnedUnderlyingBal, expected.underlyingBal);
        assertEq(returnedSrClaim, expected.srClaim);
        assertEq(returnedJrClaim, expected.jrClaim);
    }

    function testDepositRejectsAmountThatWouldMintZeroTotalTrancheWithoutMovingUnderlying() public {
        oracle.setPrice(1);
        (bytes32 bondID,) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 100));
        underlying.mint(address(this), 1);
        underlying.approve(address(manager), 1);
        uint256 userBefore = underlying.balanceOf(address(this));

        vm.expectRevert(BondsManager.InvalidParamDefn.selector);
        manager.deposit(bondID, 1);

        assertEq(underlying.balanceOf(address(this)), userBefore);
        assertEq(manager.bondClaim(bondID), 0);
    }

    function testZeroDepositReturnsCanonicalTokensAndMovesNothing() public {
        (bytes32 bondID, IBondsManager.BondData memory info) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 100));
        uint256 userBefore = underlying.balanceOf(address(this));

        (IBondsManager.TokenAmount memory sr, IBondsManager.TokenAmount memory jr) = manager.deposit(bondID, 0);

        assertEq(sr.token, info.senior);
        assertEq(sr.amount, 0);
        assertEq(jr.token, info.junior);
        assertEq(jr.amount, 0);
        assertEq(underlying.balanceOf(address(this)), userBefore);
        assertEq(manager.bondClaim(bondID), 0);
    }

    function testRealJuniorPerpAcceptsZeroRolloverRowWithoutRegisteringEmptyReserve() public {
        (bytes32 bondID,) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 100));
        PerpToken juniorPerp = new PerpToken(
            "Junior Perp", "JR-P", address(underlying), address(manager), address(this), true, address(this)
        );
        IPerpToken.BondDeposit[] memory deposits = new IPerpToken.BondDeposit[](1);
        deposits[0] = IPerpToken.BondDeposit({bondID: bondID, underlyingAmt: 0});

        juniorPerp.bondDepositsForRollover(address(manager), deposits);

        assertEq(juniorPerp.trancheTokens().length, 0);
        assertEq(underlying.balanceOf(address(juniorPerp)), 0);
        assertEq(manager.bondClaim(bondID), 0);
    }

    function testSettlementAndTwoCeilingVectors() public view {
        (uint256 senior, uint256 junior) = manager.computeSettlement(
            500_000_000_000_000_000, 77_232_982, 81_145_332_071_360_000_000_000, 75_056_153_820_660_000_000_000
        );
        assertEq(senior, 41_749_382);
        assertEq(junior, 35_483_600);

        (senior, junior) = manager.computeSettlement(
            500_000_000_000_000_000, 168_577, 84_015_086_985_250_000_000_000, 81_145_332_071_360_000_000_000
        );
        assertEq(senior, 87_270);
        assertEq(junior, 81_307);

        (senior, junior) = manager.computeSettlement(700_000_000_000_000_000, 999_999, 90e18, 110e18);
        assertEq(senior, 572_728);
        assertEq(junior, 427_271);
        assertEq(senior + junior, 999_999);
    }

    function testTrancheValueRatioAndVolatilityVector() public {
        uint256 open = 81_145_332_071_360_000_000_000;
        oracle.setPrice(open);
        (bytes32 bondID,) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 1000));
        underlying.mint(address(this), 77_232_982);
        underlying.approve(address(manager), type(uint256).max);
        _deposit(bondID, 77_232_982);
        oracle.setPrice(75_056_153_820_660_000_000_000);

        IBondsManager.TrancheData memory senior = manager.trancheData(bondID, true);
        IBondsManager.TrancheData memory junior = manager.trancheData(bondID, false);
        assertEq(senior.trancheClaim, 41_749_382);
        assertEq(junior.trancheClaim, 35_483_600);
        assertEq(senior.valueRatio, 540_564_159_493_414_355);
        assertEq(junior.valueRatio, 459_435_840_506_585_644);
        assertEq(senior.volatilityMultiplier, 0);
        assertEq(junior.volatilityMultiplier, 2_176_582_477_538_919_392);
    }

    function testZeroJuniorClaimUsesSaturatingVm() public {
        oracle.setPrice(100e18);
        (bytes32 bondID,) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 1000));
        underlying.mint(address(this), 1_000);
        underlying.approve(address(manager), type(uint256).max);
        _deposit(bondID, 1_000);
        oracle.setPrice(1);

        IBondsManager.TrancheData memory senior = manager.trancheData(bondID, true);
        IBondsManager.TrancheData memory junior = manager.trancheData(bondID, false);
        assertEq(senior.trancheClaim, 1_000);
        assertEq(junior.trancheClaim, 0);
        assertEq(senior.valueRatio, 1e18);
        assertEq(junior.valueRatio, 0);
        assertEq(senior.volatilityMultiplier, 1e18);
        assertEq(junior.volatilityMultiplier, type(uint128).max);
    }

    function testMatureRedemptionPaysResidualClaims() public {
        oracle.setPrice(84_015_086_985_250_000_000_000);
        (bytes32 bondID, IBondsManager.BondData memory bond) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 20));
        underlying.mint(address(this), 168_577);
        underlying.approve(address(manager), type(uint256).max);
        _deposit(bondID, 168_577);
        oracle.setPrice(81_145_332_071_360_000_000_000);
        vm.warp(bond.maturityDate);
        assertTrue(manager.tryMature(bondID));
        assertEq(manager.bondClaim(bondID), 168_577);

        uint256 srSupply = ITranche(bond.senior).totalSupply();
        uint256 jrSupply = ITranche(bond.junior).totalSupply();
        assertEq(manager.redeemMature(bondID, true, srSupply), 87_270);
        assertEq(manager.redeemMature(bondID, false, jrSupply), 81_307);
        assertEq(manager.bondClaim(bondID), 0);
        assertEq(ITranche(bond.senior).totalSupply(), 0);
        assertEq(ITranche(bond.junior).totalSupply(), 0);
    }

    function testMatureZeroSupplyCannotClaimResidual() public {
        oracle.setPrice(WAD);
        (bytes32 bondID,) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 5));
        underlying.mint(address(this), 1);
        underlying.approve(address(manager), 1);
        _deposit(bondID, 1);
        vm.warp(block.timestamp + 5);
        assertTrue(manager.tryMature(bondID));
        assertEq(ITranche(manager.srTranche(bondID)).totalSupply(), 0);
        assertEq(manager.redeemMature(bondID, true, 0), 0);
        assertEq(manager.bondClaim(bondID), 1);
    }

    function testFuzzSettlementMatchesIndependentModel(
        uint64 ratio,
        uint128 balance,
        uint96 openPrice,
        uint96 closePrice
    ) public view {
        vm.assume(ratio <= WAD);
        vm.assume(closePrice != 0);
        uint256 expectedSenior;
        uint256 expectedJunior;
        (expectedSenior, expectedJunior) = SettlementReference.settle(ratio, balance, openPrice, closePrice);
        (uint256 actualSenior, uint256 actualJunior) = manager.computeSettlement(ratio, balance, openPrice, closePrice);
        assertEq(actualSenior, expectedSenior);
        assertEq(actualJunior, expectedJunior);
        assertEq(actualSenior + actualJunior, balance);
        assertLe(actualSenior, balance);
    }

    function testFuzzImmatureRedemptionUsesFractionalProRata(uint96 amount, uint64 srSeed, uint64 jrSeed) public {
        amount = uint96(bound(amount, 2, 1e12));
        oracle.setPrice(WAD);
        (bytes32 bondID, IBondsManager.BondData memory bond) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 100));
        underlying.mint(address(this), amount);
        underlying.approve(address(manager), type(uint256).max);
        _deposit(bondID, amount);

        uint256 srSupply = ITranche(bond.senior).totalSupply();
        uint256 jrSupply = ITranche(bond.junior).totalSupply();
        uint256 srAvail = uint256(srSeed) % (srSupply + 1);
        uint256 jrAvail = uint256(jrSeed) % (jrSupply + 1);
        (uint256 paid, IBondsManager.TokenAmount memory srBurn, IBondsManager.TokenAmount memory jrBurn) =
            manager.redeemImmature(bondID, srAvail, jrAvail);
        uint256 expected;
        if (srSupply != 0 && (jrSupply == 0 || srAvail * jrSupply <= jrAvail * srSupply)) {
            expected = amount * srAvail / srSupply;
        } else if (jrSupply != 0) {
            expected = amount * jrAvail / jrSupply;
        }
        assertEq(paid, expected);
        assertLe(paid, amount);
        assertLe(srBurn.amount, srAvail);
        assertLe(jrBurn.amount, jrAvail);
    }

    function testImmatureRedemptionHandlesWideProductComparisons() public {
        uint256 amount = 10 ** 40;
        oracle.setPrice(WAD);
        (bytes32 bondID, IBondsManager.BondData memory bond) =
            manager.createBond(address(underlying), 500_000_000_000_000_000, uint64(block.timestamp + 100));
        underlying.mint(address(this), amount);
        underlying.approve(address(manager), amount);
        _deposit(bondID, amount);

        uint256 srSupply = ITranche(bond.senior).totalSupply();
        uint256 jrSupply = ITranche(bond.junior).totalSupply();
        (uint256 paid, IBondsManager.TokenAmount memory srBurn, IBondsManager.TokenAmount memory jrBurn) =
            manager.redeemImmature(bondID, srSupply, jrSupply - 1);
        assertEq(paid, amount - 2);
        assertEq(srBurn.amount, srSupply - 1);
        assertEq(jrBurn.amount, jrSupply - 1);
        assertEq(manager.bondClaim(bondID), 2);
    }

    function testBondIssuerSchedulingAndMaturityCleanup() public {
        BondIssuer implementation = new BondIssuer();
        TransparentUpgradeableProxy proxy = new TransparentUpgradeableProxy(
            address(implementation),
            address(this),
            abi.encodeCall(BondIssuer.init, (address(manager), address(underlying)))
        );
        BondIssuer issuer = BondIssuer(address(proxy));
        manager.addIssuer(address(issuer));

        (bool issued, BondIssuer.BondInfo memory info) = issuer.issue();
        assertTrue(issued);
        assertEq(info.manager, address(manager));
        assertEq(issuer.latestBondID(), info.bondID);
        assertEq(issuer.activeBondIDs().length, 1);
        (issued,) = issuer.issue();
        assertFalse(issued);

        vm.warp(manager.maturityDate(info.bondID));
        assertTrue(issuer.cleanupMature());
        assertEq(issuer.activeBondIDs().length, 0);
        assertTrue(manager.isMature(info.bondID));
    }

    function _deposit(bytes32 bondID, uint256 amount)
        private
        returns (uint256 output, IBondsManager.TokenAmount memory sr, IBondsManager.TokenAmount memory jr)
    {
        (sr, jr) = manager.deposit(bondID, amount);
        output = amount;
    }
}
