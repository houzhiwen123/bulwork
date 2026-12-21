// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console2} from "forge-std/Test.sol";

library R18Types {
    struct TrancheData {
        uint256 trancheSupply;
        uint256 trancheClaim;
        uint256 totalClaim;
        uint256 volatilityMultiplier;
        uint256 underlyingOpenPrice;
        bool isMature;
        uint64 secondsToMaturity;
        uint64 trancheRatio;
        uint64 valueRatio;
        bytes32 bondID;
        bool isSenior;
        address tranche;
        address counterpart;
        address manager;
    }

    struct ReserveTrancheData {
        TrancheData data;
        uint256 balance;
        uint256 value;
    }

    struct ReserveData {
        uint256 underlyingBal;
        ReserveTrancheData[] trancheData;
    }

    struct TokenAmount {
        address token;
        uint256 amount;
    }

    struct ReserveAmounts {
        uint256 underlyingAmt;
        TokenAmount[] trancheAmts;
    }

    struct PerpSrRolloverState {
        uint256 staleUnderlyingBal;
        uint256 totalStaleVal;
        ReserveTrancheData[] staleSrTrs;
        ReserveTrancheData[] freshSrTrs;
    }

    struct BondDepositParams {
        bytes32 bondID;
        uint256 underlyingAmt;
    }

    struct RolloverExecution {
        ReserveAmounts stale;
        BondDepositParams[] freshBondDepositAmts;
        TokenAmount[] freshSrTrAmts;
        uint256 underlyingValRolled;
    }
}

interface IR18Balancer {
    function computeSystemRebalancePlan(R18Types.ReserveData memory reserves, uint256 rebalVal)
        external
        pure
        returns (R18Types.ReserveAmounts memory);
    function computePerpSrRolloverState(R18Types.ReserveData memory reserves, uint32 minMaturitySec, address manager)
        external
        pure
        returns (R18Types.PerpSrRolloverState memory);
    function computeBackupRolloverPolicy(R18Types.PerpSrRolloverState memory state, uint256 free)
        external
        pure
        returns (R18Types.RolloverExecution memory);
    function computePerpSrRolloverPlan(
        R18Types.ReserveData memory perpSrReserveData,
        R18Types.ReserveData memory perpJrReserveData,
        address bondsManager,
        uint32 minMaturitySec,
        uint256 reservedPerpJrLiquidity
    ) external pure returns (R18Types.RolloverExecution memory);
}

/// @notice Round 18: planner-input order versus secondsToMaturity order.
/// Every vector places two rows in an input order that is the reverse of their maturity order:
/// row A (token 0x111, maturity 200) comes first, row B (token 0x112, maturity 100) second.
contract Round18StaleOrderProbe is Test {
    address internal constant TARGET_BALANCER = 0x30333a6B8744a1203D060E108dDC8C155059aCbf;
    address internal constant MANAGER = address(0xB0B);
    uint32 internal constant MIN_MATURITY = 604_800;
    address internal constant TOKEN_A = address(0x111);
    address internal constant TOKEN_B = address(0x112);
    address internal constant TOKEN_F = address(0x121);
    address internal constant TOKEN_G = address(0x122);

    function setUp() public virtual {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), 54_990_962);
    }

    function testRound18StaleOrderVectors() public {
        _observeBackupDirect();
        _observeRolloverState();
        _observePlan("plan_backup", 1_000);
        _observePlan("plan_standard", 5_000);
        _observeSystemRebalance();
    }

    function balancerUnderTest() internal view virtual returns (address) {
        return TARGET_BALANCER;
    }

    // Round 14 state with stale maturities swapped so input order != maturity order.
    function backupState() internal pure returns (R18Types.PerpSrRolloverState memory state) {
        state.staleUnderlyingBal = 100;
        state.totalStaleVal = 600;
        state.staleSrTrs = new R18Types.ReserveTrancheData[](2);
        state.staleSrTrs[0] = row(bytes32(uint256(11)), TOKEN_A, 200, 1_000, 200, 5e17);
        state.staleSrTrs[1] = row(bytes32(uint256(12)), TOKEN_B, 100, 600, 300, 5e17);
        state.freshSrTrs = new R18Types.ReserveTrancheData[](2);
        state.freshSrTrs[0] = row(bytes32(uint256(21)), TOKEN_F, 1_000, 1, 0, 4e17);
        state.freshSrTrs[1] = row(bytes32(uint256(22)), TOKEN_G, 2_000, 1, 0, 5e17);
    }

    // SR reserves: idle 100, stale A (maturity 200), stale B (maturity 100), fresh G (2,000,000) then F (1,000,000).
    function srReserves() internal pure returns (R18Types.ReserveData memory rd) {
        rd.underlyingBal = 100;
        rd.trancheData = new R18Types.ReserveTrancheData[](4);
        rd.trancheData[0] = row(bytes32(uint256(11)), TOKEN_A, 200, 1_000, 200, 5e17);
        rd.trancheData[1] = row(bytes32(uint256(12)), TOKEN_B, 100, 600, 300, 5e17);
        rd.trancheData[2] = row(bytes32(uint256(22)), TOKEN_G, 2_000_000, 1, 0, 5e17);
        rd.trancheData[3] = row(bytes32(uint256(21)), TOKEN_F, 1_000_000, 1, 0, 5e17);
    }

    function systemReserves() internal pure returns (R18Types.ReserveData memory rd) {
        rd.underlyingBal = 100;
        rd.trancheData = new R18Types.ReserveTrancheData[](2);
        rd.trancheData[0] = row(bytes32(uint256(11)), TOKEN_A, 200, 1_000, 200, 5e17);
        rd.trancheData[1] = row(bytes32(uint256(12)), TOKEN_B, 100, 600, 300, 5e17);
    }

    function _observeBackupDirect() private {
        (bool ok, bytes memory ret) = balancerUnderTest()
            .staticcall(abi.encodeCall(IR18Balancer.computeBackupRolloverPolicy, (backupState(), 1_199)));
        if (!ok) return _logRevert("backup_direct", ret);
        _logExecution("backup_direct", abi.decode(ret, (R18Types.RolloverExecution)));
    }

    function _observeRolloverState() private {
        (bool ok, bytes memory ret) = balancerUnderTest()
            .staticcall(abi.encodeCall(IR18Balancer.computePerpSrRolloverState, (srReserves(), MIN_MATURITY, MANAGER)));
        if (!ok) return _logRevert("rollover_state", ret);
        R18Types.PerpSrRolloverState memory s = abi.decode(ret, (R18Types.PerpSrRolloverState));
        console2.log(
            string.concat(
                "OBS:R18_STATE {\"staleUnderlying\":",
                vm.toString(s.staleUnderlyingBal),
                ",\"totalStale\":",
                vm.toString(s.totalStaleVal),
                ",\"stale\":",
                _tokens(s.staleSrTrs),
                ",\"fresh\":",
                _tokens(s.freshSrTrs),
                "}"
            )
        );
    }

    function _observePlan(string memory label, uint256 jrIdle) private {
        R18Types.ReserveData memory jr;
        jr.underlyingBal = jrIdle;
        jr.trancheData = new R18Types.ReserveTrancheData[](0);
        (bool ok, bytes memory ret) = balancerUnderTest()
            .staticcall(
                abi.encodeCall(IR18Balancer.computePerpSrRolloverPlan, (srReserves(), jr, MANAGER, MIN_MATURITY, 0))
            );
        if (!ok) return _logRevert(label, ret);
        _logExecution(label, abi.decode(ret, (R18Types.RolloverExecution)));
    }

    function _observeSystemRebalance() private {
        (bool ok, bytes memory ret) = balancerUnderTest()
            .staticcall(abi.encodeCall(IR18Balancer.computeSystemRebalancePlan, (systemReserves(), 399)));
        if (!ok) return _logRevert("system_rebalance", ret);
        R18Types.ReserveAmounts memory plan = abi.decode(ret, (R18Types.ReserveAmounts));
        console2.log(
            string.concat(
                "OBS:R18_SYSTEM_REBALANCE {\"underlying\":",
                vm.toString(plan.underlyingAmt),
                ",\"tranches\":",
                _amounts(plan.trancheAmts),
                "}"
            )
        );
    }

    function _logExecution(string memory label, R18Types.RolloverExecution memory e) private pure {
        string memory deposits = "[";
        for (uint256 i; i < e.freshBondDepositAmts.length; ++i) {
            deposits = string.concat(
                deposits,
                i == 0 ? "" : ",",
                "[\"",
                vm.toString(e.freshBondDepositAmts[i].bondID),
                "\",",
                vm.toString(e.freshBondDepositAmts[i].underlyingAmt),
                "]"
            );
        }
        console2.log(
            string.concat(
                "OBS:R18_EXEC {\"label\":\"",
                label,
                "\",\"staleUnderlying\":",
                vm.toString(e.stale.underlyingAmt),
                ",\"stale\":",
                _amounts(e.stale.trancheAmts),
                ",\"deposits\":",
                deposits,
                "],\"freshSr\":",
                _amounts(e.freshSrTrAmts),
                ",\"rolled\":",
                vm.toString(e.underlyingValRolled),
                "}"
            )
        );
    }

    function _logRevert(string memory label, bytes memory ret) private pure {
        bytes4 selector;
        if (ret.length >= 4) {
            assembly {
                selector := mload(add(ret, 0x20))
            }
        }
        console2.log(
            string.concat(
                "OBS:R18_REVERT {\"label\":\"", label, "\",\"selector\":\"", vm.toString(bytes32(selector)), "\"}"
            )
        );
    }

    function _amounts(R18Types.TokenAmount[] memory items) private pure returns (string memory out) {
        out = "[";
        for (uint256 i; i < items.length; ++i) {
            out = string.concat(
                out, i == 0 ? "" : ",", "[\"", vm.toString(items[i].token), "\",", vm.toString(items[i].amount), "]"
            );
        }
        out = string.concat(out, "]");
    }

    function _tokens(R18Types.ReserveTrancheData[] memory rows) private pure returns (string memory out) {
        out = "[";
        for (uint256 i; i < rows.length; ++i) {
            out = string.concat(out, i == 0 ? "" : ",", "\"", vm.toString(rows[i].data.tranche), "\"");
        }
        out = string.concat(out, "]");
    }

    function row(bytes32 bondID, address token, uint64 maturity, uint256 balance, uint256 value, uint64 valueRatio)
        internal
        pure
        returns (R18Types.ReserveTrancheData memory r)
    {
        r.data.trancheSupply = balance;
        r.data.trancheClaim = value;
        r.data.totalClaim = value;
        r.data.underlyingOpenPrice = 2e18;
        r.data.secondsToMaturity = maturity;
        r.data.trancheRatio = 5e17;
        r.data.valueRatio = valueRatio;
        r.data.bondID = bondID;
        r.data.isSenior = true;
        r.data.tranche = token;
        r.data.manager = MANAGER;
        r.balance = balance;
        r.value = value;
    }
}
