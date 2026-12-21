// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test, Vm, console2} from "forge-std/Test.sol";

interface IDoubleRecoverController {
    function underlyingOracle() external view returns (address);
}

interface IDoubleRecoverOracle {
    function FEED() external view returns (address);
    function SEQUENCER_FEED() external view returns (address);
    function GRACE_PERIOD() external view returns (uint32);
    function cachePrice() external;
    function resetCache() external;
}

interface IDoubleRecoverFeed {
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

interface IDoubleRecoverTranche {
    function bondID() external view returns (bytes32);
    function manager() external view returns (address);
}

interface IDoubleRecoverManager {
    struct BondData {
        address underlying;
        uint64 srTrancheRatio;
        bool isMature;
        uint64 maturityDate;
        address senior;
        address junior;
        uint256 openPrice;
        uint256 underlyingBal;
        uint256 srClaim;
        uint256 jrClaim;
    }

    function bondsData(bytes32 bondID) external view returns (BondData memory);
    function tryMature(bytes32 bondID) external returns (bool);
}

interface IDoubleRecoverPerp {
    struct TokenAmount {
        address token;
        uint256 amount;
    }

    struct ReserveTokens {
        uint256 underlyingBal;
        TokenAmount[] trancheTokens;
    }

    function reserves() external view returns (ReserveTokens memory);
    function recover() external returns (bool recovered);
}

interface IDoubleRecoverErc20 {
    function balanceOf(address account) external view returns (uint256);
}

contract PerpTokenDoubleRecoverTargetProbe is Test {
    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant PERP_SR = 0x4be28E7597A928835245a10E9161E0c44687b70b;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    bytes32 private constant RESERVE_SYNCED = keccak256("ReserveSynced(address,uint256)");

    IDoubleRecoverOracle private oracle;
    address private priceFeed;
    address private sequencerFeed;
    uint32 private gracePeriod;
    uint80 private priceRoundId;
    int256 private priceAnswer;
    uint80 private priceAnsweredInRound;
    uint80 private sequencerRoundId;
    uint80 private sequencerAnsweredInRound;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc, 54_990_962);
        oracle = IDoubleRecoverOracle(IDoubleRecoverController(CONTROLLER).underlyingOracle());
        priceFeed = oracle.FEED();
        sequencerFeed = oracle.SEQUENCER_FEED();
        gracePeriod = oracle.GRACE_PERIOD();
        (priceRoundId, priceAnswer,,, priceAnsweredInRound) = IDoubleRecoverFeed(priceFeed).latestRoundData();
        if (sequencerFeed != address(0)) {
            (sequencerRoundId,,,, sequencerAnsweredInRound) = IDoubleRecoverFeed(sequencerFeed).latestRoundData();
        }
    }

    function testTargetRecoverTwoMatureRowsUsesDeterministicSwapPopAndEventOrder() public {
        if (address(oracle) == address(0)) vm.skip(true, "BASE_RPC_URL unset");
        IDoubleRecoverPerp.ReserveTokens memory beforeRows = IDoubleRecoverPerp(PERP_SR).reserves();
        assertGe(beforeRows.trancheTokens.length, 3, "need at least three target rows");

        uint256[] memory maturities = new uint256[](beforeRows.trancheTokens.length);
        address[] memory expectedSyncTokens = new address[](beforeRows.trancheTokens.length * 2 + 1);
        uint256 first = type(uint256).max;
        uint256 second = type(uint256).max;
        for (uint256 i; i < beforeRows.trancheTokens.length; ++i) {
            address tranche = beforeRows.trancheTokens[i].token;
            bytes32 bondID = IDoubleRecoverTranche(tranche).bondID();
            address manager = IDoubleRecoverTranche(tranche).manager();
            IDoubleRecoverManager.BondData memory bond = IDoubleRecoverManager(manager).bondsData(bondID);
            maturities[i] = bond.maturityDate;
            expectedSyncTokens[i * 2] = bond.senior;
            expectedSyncTokens[i * 2 + 1] = bond.junior;
            if (first == type(uint256).max || maturities[i] < maturities[first]) {
                second = first;
                first = i;
            } else if (second == type(uint256).max || maturities[i] < maturities[second]) {
                second = i;
            }
        }
        expectedSyncTokens[expectedSyncTokens.length - 1] = CBBTC;
        assertTrue(first != type(uint256).max && second != type(uint256).max, "missing two rows");
        uint256 cutoff = maturities[second];
        uint256 recoverableCount;
        for (uint256 i; i < maturities.length; ++i) {
            if (maturities[i] <= cutoff) ++recoverableCount;
        }
        assertEq(recoverableCount, 2, "probe requires exactly two mature rows");

        _refreshOracle(cutoff);
        for (uint256 i; i < beforeRows.trancheTokens.length; ++i) {
            if (maturities[i] > cutoff) continue;
            address tranche = beforeRows.trancheTokens[i].token;
            assertTrue(
                IDoubleRecoverManager(IDoubleRecoverTranche(tranche).manager())
                    .tryMature(IDoubleRecoverTranche(tranche).bondID()),
                "target bond did not mature"
            );
        }

        address[] memory expected = new address[](beforeRows.trancheTokens.length);
        for (uint256 i; i < expected.length; ++i) {
            expected[i] = beforeRows.trancheTokens[i].token;
        }
        uint256 expectedLength = expected.length;
        for (uint256 i; i < beforeRows.trancheTokens.length; ++i) {
            if (maturities[i] <= cutoff) {
                expectedLength = _swapPop(expected, expectedLength, beforeRows.trancheTokens[i].token);
            }
        }

        uint256 underlyingBefore = IDoubleRecoverErc20(CBBTC).balanceOf(PERP_SR);
        vm.recordLogs();
        vm.prank(CONTROLLER);
        bool recovered = IDoubleRecoverPerp(PERP_SR).recover();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 underlyingAfter = IDoubleRecoverErc20(CBBTC).balanceOf(PERP_SR);
        IDoubleRecoverPerp.ReserveTokens memory afterRows = IDoubleRecoverPerp(PERP_SR).reserves();

        assertTrue(recovered, "recover returned false");
        assertGt(underlyingAfter, underlyingBefore, "underlying did not increase");
        assertEq(afterRows.trancheTokens.length, expectedLength, "row count");
        for (uint256 i; i < expectedLength; ++i) {
            assertEq(afterRows.trancheTokens[i].token, expected[i], "swap-pop order");
        }

        uint256 syncCount;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != PERP_SR || logs[i].topics.length == 0 || logs[i].topics[0] != RESERVE_SYNCED) {
                continue;
            }
            (address token, uint256 balance) = abi.decode(logs[i].data, (address, uint256));
            assertLt(syncCount, expectedSyncTokens.length, "unexpected balance sync");
            assertEq(token, expectedSyncTokens[syncCount], "balance sync token order");
            console2.log("OBS:DOUBLE_RECOVER_SYNC_INDEX", syncCount);
            console2.log("OBS:DOUBLE_RECOVER_SYNC_TOKEN", token);
            console2.log("OBS:DOUBLE_RECOVER_SYNC_BALANCE", balance);
            ++syncCount;
        }
        console2.log("OBS:DOUBLE_RECOVER_CUTOFF", cutoff);
        console2.log("OBS:DOUBLE_RECOVER_UNDERLYING_DELTA", underlyingAfter - underlyingBefore);
        console2.log("OBS:DOUBLE_RECOVER_SYNC_COUNT", syncCount);
        assertEq(syncCount, expectedSyncTokens.length, "pair syncs plus one final underlying sync");
    }

    function _refreshOracle(uint256 timestamp) private {
        vm.warp(timestamp);
        vm.mockCall(
            priceFeed,
            abi.encodeWithSelector(IDoubleRecoverFeed.latestRoundData.selector),
            abi.encode(priceRoundId, priceAnswer, timestamp, timestamp, priceAnsweredInRound)
        );
        if (sequencerFeed != address(0)) {
            uint256 startedAt = timestamp > gracePeriod ? timestamp - gracePeriod - 1 : 0;
            vm.mockCall(
                sequencerFeed,
                abi.encodeWithSelector(IDoubleRecoverFeed.latestRoundData.selector),
                abi.encode(sequencerRoundId, int256(0), startedAt, timestamp, sequencerAnsweredInRound)
            );
        }
        vm.prank(CONTROLLER);
        oracle.resetCache();
        oracle.cachePrice();
    }

    function _swapPop(address[] memory rows, uint256 length, address token) private pure returns (uint256) {
        for (uint256 i; i < length; ++i) {
            if (rows[i] != token) continue;
            rows[i] = rows[length - 1];
            return length - 1;
        }
        revert("expected token absent");
    }
}
