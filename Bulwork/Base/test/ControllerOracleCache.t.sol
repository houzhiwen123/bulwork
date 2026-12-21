// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {PerpController, IFeePolicyController, IBondIssuerController} from "../src/controller/PerpController.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract ControllerOracleCacheRegistry {
    mapping(address => address) public oracleOf;

    function setOracle(address asset, address oracle) external {
        oracleOf[asset] = oracle;
    }
}

contract ControllerOracleCacheIssuer is IBondIssuerController {
    address public immutable override bondsManager;
    BondInfo private _bondInfo;

    constructor(address manager) {
        bondsManager = manager;
        _bondInfo = BondInfo(manager, bytes32(uint256(1)), address(0), address(0));
    }

    function issue() external view override returns (bool issued, BondInfo memory info) {
        return (true, _bondInfo);
    }

    function latestBondInfo() external view override returns (BondInfo memory) {
        return _bondInfo;
    }
}

contract ControllerOracleCacheFeePolicy is IFeePolicyController {
    function computeOpFees(OpFeeInput calldata) external pure override returns (OpFees memory) {
        return OpFees(0, 0);
    }

    function computeRebalanceVal(uint256, uint256, uint256) external pure override returns (uint256, bool) {
        return (0, false);
    }

    function protocolFeeCollector() external pure override returns (address) {
        return address(0xCAFE);
    }

    function perpSrAUMFeePerc() external pure override returns (uint64) {
        return 0;
    }

    function perpJrAUMFeePerc() external pure override returns (uint64) {
        return 0;
    }
}

contract ControllerOracleCacheBalancer {
    function computePerpSrRolloverPlan(
        PerpBalancer.ReserveData memory perpSrReserveData,
        PerpBalancer.ReserveData memory,
        address,
        uint32,
        uint256
    ) external pure returns (PerpBalancer.RolloverExecution memory execution) {
        execution.stale.underlyingAmt = perpSrReserveData.underlyingBal;
        execution.stale.trancheAmts = new PerpBalancer.TokenAmount[](0);
        execution.freshBondDepositAmts = new PerpBalancer.BondDepositParams[](0);
        execution.freshSrTrAmts = new PerpBalancer.TokenAmount[](0);
        execution.underlyingValRolled = perpSrReserveData.underlyingBal;
    }

    function computeSystemRebalancePlan(PerpBalancer.ReserveData memory, uint256)
        external
        pure
        returns (PerpBalancer.ReserveAmounts memory plan)
    {
        plan.trancheAmts = new PerpBalancer.TokenAmount[](0);
    }
}

contract RecordingControllerOracle {
    error CacheFailure();

    bytes4 private constant CACHE_PRICE = bytes4(keccak256("cachePrice()"));
    bytes4 private constant RESET_CACHE = bytes4(keccak256("resetCache()"));

    bytes4[] private _calls;
    bool public cached;
    bool public failCache;
    uint256 public cacheCalls;
    uint256 public resetCalls;

    function setFailCache(bool fail) external {
        failCache = fail;
    }

    function cachePrice() external {
        if (failCache) revert CacheFailure();
        _calls.push(CACHE_PRICE);
        ++cacheCalls;
        cached = true;
    }

    function resetCache() external {
        _calls.push(RESET_CACHE);
        ++resetCalls;
        cached = false;
    }

    function callCount() external view returns (uint256) {
        return _calls.length;
    }

    function callAt(uint256 index) external view returns (bytes4) {
        return _calls[index];
    }
}

contract ControllerOracleCacheTest is Test {
    uint256 private constant SEED = 100_000;
    address private constant HOLDER = address(0xBEEF);

    MockERC20 private underlying;
    PerpToken private perpSr;
    PerpToken private perpJr;
    PerpController private controller;
    RecordingControllerOracle private oracle;

    function setUp() public {
        underlying = new MockERC20("Underlying", "UND", 8);
        address reserveManager = address(0xB0B);
        perpSr =
            new PerpToken("Senior Perp", "pSR", address(underlying), reserveManager, address(0), false, address(this));
        perpJr =
            new PerpToken("Junior Perp", "pJR", address(underlying), reserveManager, address(0), true, address(this));

        PerpController implementation = new PerpController();
        ERC1967Proxy proxy = new ERC1967Proxy(
            address(implementation),
            abi.encodeCall(PerpController.init, (address(underlying), address(perpSr), address(perpJr)))
        );
        controller = PerpController(address(proxy));
        perpSr.updateController(address(controller));
        perpJr.updateController(address(controller));
        controller.pauseUserOps(false);

        ControllerOracleCacheRegistry registry = new ControllerOracleCacheRegistry();
        oracle = new RecordingControllerOracle();
        registry.setOracle(address(underlying), address(oracle));
        ControllerOracleCacheIssuer issuer = new ControllerOracleCacheIssuer(address(registry));
        controller.updateIssuer(address(issuer));
        controller.setUnderlyingOracle();
        controller.updateFeePolicy(address(new ControllerOracleCacheFeePolicy()));
        controller.updatePerpBalancer(address(new ControllerOracleCacheBalancer()));
        controller.updateMinCleanupVal(type(uint256).max);

        underlying.mint(address(perpSr), SEED);
        underlying.mint(address(perpJr), SEED);
        vm.prank(address(controller));
        perpSr.mintTo(HOLDER, SEED);
        vm.prank(address(controller));
        perpJr.mintTo(HOLDER, SEED);
        underlying.mint(address(this), SEED);
        underlying.approve(address(controller), type(uint256).max);
    }

    function testFlashMint2CachesAtEntryAndResetsLast() public {
        controller.flashMint2(1_000, 0, 0, 0);
        _assertCacheSequence();
    }

    function testRolloverCachesAtEntryAndResetsLast() public {
        controller.updateMinCleanupVal(1);
        controller.rollover();
        _assertCacheSequence();
    }

    function testRebalanceCachesAtEntryAndResetsLast() public {
        vm.warp(86_400);
        controller.rebalance();
        _assertCacheSequence();
    }

    function testUpkeepStillCachesAndResets() public {
        controller.upkeep();
        _assertCacheSequence();
    }

    function testFlashMint2CacheFailureReverts() public {
        oracle.setFailCache(true);
        vm.expectRevert(RecordingControllerOracle.CacheFailure.selector);
        controller.flashMint2(1_000, 0, 0, 0);
    }

    function testRolloverCacheFailureReverts() public {
        oracle.setFailCache(true);
        vm.expectRevert(RecordingControllerOracle.CacheFailure.selector);
        controller.rollover();
    }

    function testRebalanceCacheFailureReverts() public {
        vm.warp(86_400);
        oracle.setFailCache(true);
        vm.expectRevert(RecordingControllerOracle.CacheFailure.selector);
        controller.rebalance();
    }

    function testUpkeepCacheFailureReverts() public {
        oracle.setFailCache(true);
        vm.expectRevert(RecordingControllerOracle.CacheFailure.selector);
        controller.upkeep();
    }

    function _assertCacheSequence() private view {
        assertEq(oracle.callCount(), 2);
        assertEq(oracle.callAt(0), bytes4(keccak256("cachePrice()")));
        assertEq(oracle.callAt(1), bytes4(keccak256("resetCache()")));
        assertEq(oracle.cacheCalls(), 1);
        assertEq(oracle.resetCalls(), 1);
        assertFalse(oracle.cached());
    }
}
