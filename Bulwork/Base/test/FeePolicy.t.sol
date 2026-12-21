// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {FeePolicy} from "../src/policy/FeePolicy.sol";
import {RebalanceReference} from "./ref/RebalanceReference.sol";

contract FeePolicyTest is Test {
    FeePolicy private policy;

    function setUp() public {
        FeePolicy implementation = new FeePolicy();
        TransparentUpgradeableProxy proxy =
            new TransparentUpgradeableProxy(address(implementation), address(this), abi.encodeCall(FeePolicy.init, ()));
        policy = FeePolicy(address(proxy));
    }

    function testDefaultConfigurationMatchesPinnedTargetLiveProfile() public view {
        FeePolicy.Fees memory srFees = _readFees(true);
        FeePolicy.Fees memory jrFees = _readFees(false);
        bytes32 expectedHash = 0xc7a784edb4669a4107c6f7110cb5504c4eecb13a75ec19af1c44a97396920b4a;
        assertEq(keccak256(abi.encode(srFees)), expectedHash);
        assertEq(keccak256(abi.encode(jrFees)), expectedHash);
        assertEq(srFees.basePerc, 0);
        assertEq(srFees.flashBasePerc, 0);
        assertEq(jrFees.basePerc, 0);
        assertEq(jrFees.flashBasePerc, 0);

        (uint64 srLag, FeePolicy.Range memory srLimits) = policy.perpSrDebasement();
        assertEq(srLag, 168);
        assertEq(srLimits.lower, 13_689_300_000_000);
        assertEq(srLimits.upper, 1_642_710_500_000_000);

        (uint64 jrLag, FeePolicy.Range memory jrLimits) = policy.perpJrDebasement();
        assertEq(jrLag, 168);
        assertEq(jrLimits.lower, 4_544_800_000_000);
        assertEq(jrLimits.upper, 547_570_200_000_000);

        assertEq(policy.perpSrAUMFeePerc(), 0);
        assertEq(policy.perpJrAUMFeePerc(), 0);
        assertEq(policy.protocolMaxOpFeePerc(), 0);
    }

    function testComputeOpFeesGoldenVectors() public view {
        _assertFee(1e18, 1_200_000_000_000_000_000, 1e18, 1e18, 11_549_414_793_129_602);
        _assertFee(1_200_000_000_000_000_000, 1e18, 1e18, 1e18, 1_607_449_202_625_840);
        _assertFee(1e18, 800_000_000_000_000_000, 1e18, 1e18, 23_095_912_909_054_698);
        _assertFee(800_000_000_000_000_000, 1e18, 1e18, 1e18, 0);
        _assertFee(1e18, 1_500_000_000_000_000_000, 1e18, 1e18, 21_540_710_379_864_000);
        _assertFee(1e18, 2e18, 1e18, 1e18, 31_578_350_210_000_000);
        _assertFee(1e18, 500_000_000_000_000_000, 1e18, 1e18, 27_579_927_424_212_248);
        _assertFee(900_000_000_000_000_000, 1_100_000_000_000_000_000, 1e18, 1e18, 854_808_339_014_020);
        _assertFee(1e18, 1e18, 1e18, 1_200_000_000_000_000_000, 1e18);
        _assertFee(1e18, 1e18, 1e18, 800_000_000_000_000_000, 1e18);
        _assertFee(1e18, 1e18, 1e18, 1_050_000_000_000_000_000, 153_353_658_536_585_365);
        _assertFee(1e18, 1e18, 1e18, 950_000_000_000_000_000, 165_384_616_565_088_768);
        _assertFee(1e18, 1e18, 1e18, 1e18, 0);
    }

    function testTargetEqualityAndIndependentImpactCaps() public view {
        _assertFee(
            1_200_000_000_000_000_000,
            1_200_000_000_000_000_000,
            1_050_000_000_000_000_000,
            1_050_000_000_000_000_000,
            0
        );
        _assertFee(2e18, 3e18, 2e18, 3e18, 1_066_768_019_919_728_001);
        _assertFee(
            847_534_510_909_630_408,
            1_329_227_995_784_915_872_903_807_060_280_344_575,
            1_060_773_479_096_730_879,
            0,
            2e18
        );
    }

    function testAbsoluteCoordinateRoundingVectors() public {
        _setRationalIncreasingCurve(1e18);
        _assertFee(1e18, 1e18 + 1, 1e18, 1e18, 1);

        _setRationalIncreasingCurve(1_078_564_994_000_000_000);
        _assertFee(1_078_564_994_000_000_000, 1_078_564_994_000_000_001, 1e18, 1e18, 0);

        _setRationalIncreasingCurve(1e18 + 1);
        _assertFee(1e18 + 1, 1e18 + 2, 1e18, 1e18, 1);
    }

    function testComputeRebalanceValGoldenVectors() public view {
        _assertRebalance(1e10, 5e9, 1e18, 14_880_952, true);
        _assertRebalance(1e10, 2e10, 1e18, 10_951_404, false);
        _assertRebalance(1e11, 5e10, 1e18, 148_809_523, true);
        _assertRebalance(1e10, 3e10, 3e18, 0, false);
        _assertRebalance(1e10, 2e10, 3e18, 14_880_952, true);
        _assertRebalance(1e10, 4e10, 3e18, 14_880_952, false);
        _assertRebalance(1e10, 0, 1e18, 16_427_105, true);
        _assertRebalance(0, 1e10, 1e18, 5_475_702, false);
        _assertRebalance(128_490_118, 387_274_512, 2_847_475_019_000_000_000, 33_110, false);
        _assertRebalance(1e10, 29_900_000_000, 3e18, 148_809, true);
        _assertRebalance(1e10, 29_990_000_000, 3e18, 136_893, true);
        _assertRebalance(1e10, 29_999_900_000, 3e18, 25_000, true);
        _assertRebalance(1e10, 30_000_100_000, 3e18, 25_000, false);
        _assertRebalance(1e10, 30_100_000_000, 3e18, 148_809, false);
        _assertRebalance(100e8, 100e8, 1e18, 0, false);
        _assertRebalance(100e8, 50e8, 1e18, 14_880_952, true);
        _assertRebalance(100e8, 200e8, 1e18, 10_951_404, false);
        _assertRebalance(1_000e8, 500e8, 1e18, 148_809_523, true);
        _assertRebalance(50e8, 100e8, 1e18, 5_475_702, false);
    }

    function testFuzzRebalanceValMatchesIndependentModel(uint128 sr, uint128 jr, uint64 ratio) public view {
        vm.assume(ratio <= 20e18);
        (uint256 value, bool srPayer) = policy.computeRebalanceVal(sr, jr, ratio);
        (uint256 expected, bool expectedPayer) = RebalanceReference.quote(
            sr, jr, ratio, 168, 13_689_300_000_000, 1_642_710_500_000_000, 168, 4_544_800_000_000, 547_570_200_000_000
        );
        assertEq(value, expected);
        assertEq(srPayer, expectedPayer);
        uint256 targetSr = (uint256(sr) + jr) * 1e18 / (uint256(ratio) + 1e18);
        uint256 imbalance = sr > targetSr ? sr - targetSr : targetSr - sr;
        uint256 payerTVL = srPayer ? sr : jr;
        assertLe(value, imbalance);
        assertLe(value, payerTVL);
    }

    function testAumFeeMustRemainStrictlyBelowOneHundredPercent() public {
        vm.expectRevert(FeePolicy.InvalidPerc.selector);
        policy.updateAumFeePerc(1e18, 0);

        policy.updateAumFeePerc(1e18 - 1, 1e18 - 1);
        assertEq(policy.perpSrAUMFeePerc(), 1e18 - 1);
        assertEq(policy.perpJrAUMFeePerc(), 1e18 - 1);
    }

    function testAdminSetterBoundariesAndLocalCurveHardening() public {
        policy.updateProtocolFeeConfig(1e18, address(0));
        assertEq(policy.protocolMaxOpFeePerc(), 1e18);
        assertEq(policy.protocolFeeCollector(), address(0));
        vm.expectRevert(FeePolicy.InvalidPerc.selector);
        policy.updateProtocolFeeConfig(uint64(1e18 + 1), address(this));

        FeePolicy.Debasement memory valid = FeePolicy.Debasement(1, FeePolicy.Range(0, 1e18));
        policy.updateRebalanceParams(valid, valid);
        FeePolicy.Debasement memory zeroLag = FeePolicy.Debasement(0, FeePolicy.Range(0, 1e18));
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        policy.updateRebalanceParams(zeroLag, valid);
        FeePolicy.Debasement memory reversed = FeePolicy.Debasement(1, FeePolicy.Range(2, 1));
        vm.expectRevert(FeePolicy.InvalidRange.selector);
        policy.updateRebalanceParams(reversed, valid);
        FeePolicy.Debasement memory over = FeePolicy.Debasement(1, FeePolicy.Range(0, 1e18 + 1));
        vm.expectRevert(FeePolicy.InvalidPerc.selector);
        policy.updateRebalanceParams(over, valid);

        FeePolicy.Curve memory flat = FeePolicy.Curve({
            p1: FeePolicy.Point(0, 0), p2: FeePolicy.Point(1, 0), p3: FeePolicy.Point(2, 0), p4: FeePolicy.Point(3, 0)
        });
        FeePolicy.Fees memory fees = FeePolicy.Fees({
            subDRUp: flat, subDRDown: flat, vmDRUp: flat, vmDRDown: flat, basePerc: 0, flashBasePerc: 0
        });
        fees.subDRUp.p1.y = 1e18 + 1;
        vm.expectRevert(FeePolicy.InvalidPerc.selector);
        policy.updateFeeParams(fees, fees);

        fees.subDRUp.p1.y = 0;
        fees.basePerc = uint64(1e18 + 1);
        vm.expectRevert(FeePolicy.InvalidPerc.selector);
        policy.updateFeeParams(fees, fees);
    }

    function testRejectsUnsafeEndpointExtrapolationBeforeItCanDisableFeeComputation() public {
        FeePolicy.Curve memory safe = FeePolicy.Curve({
            p1: FeePolicy.Point(0, 0),
            p2: FeePolicy.Point(1e18, 0),
            p3: FeePolicy.Point(1e18 + 1, 0),
            p4: FeePolicy.Point(2e18, 0)
        });
        FeePolicy.Fees memory fees = FeePolicy.Fees({
            subDRUp: safe, subDRDown: safe, vmDRUp: safe, vmDRDown: safe, basePerc: 0, flashBasePerc: 0
        });

        fees.subDRUp.p2.y = 1;
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        policy.updateFeeParams(fees, fees);

        fees.subDRUp.p2.y = 0;
        fees.vmDRDown.p3.y = 1;
        vm.expectRevert(FeePolicy.InvalidParamDefn.selector);
        policy.updateFeeParams(fees, fees);
    }

    function _setRationalIncreasingCurve(uint256 origin) private {
        FeePolicy.Curve memory zero = FeePolicy.Curve({
            p1: FeePolicy.Point(0, 0),
            p2: FeePolicy.Point(1e18, 0),
            p3: FeePolicy.Point(1e18 + 100, 0),
            p4: FeePolicy.Point(2e18, 0)
        });
        FeePolicy.Curve memory rising = FeePolicy.Curve({
            p1: FeePolicy.Point(0, 0),
            p2: FeePolicy.Point(origin, 0),
            p3: FeePolicy.Point(origin + 43, 32),
            p4: FeePolicy.Point(2e18, 1_000)
        });
        FeePolicy.Fees memory fees = FeePolicy.Fees({
            subDRUp: rising, subDRDown: zero, vmDRUp: zero, vmDRDown: zero, basePerc: 0, flashBasePerc: 0
        });
        policy.updateFeeParams(fees, fees);
    }

    function _readFees(bool senior) private view returns (FeePolicy.Fees memory fees) {
        if (senior) {
            (
                FeePolicy.Curve memory subDRUp,
                FeePolicy.Curve memory subDRDown,
                FeePolicy.Curve memory vmDRUp,
                FeePolicy.Curve memory vmDRDown,
                uint64 basePerc,
                uint64 flashBasePerc
            ) = policy.perpSrFees();
            return FeePolicy.Fees(subDRUp, subDRDown, vmDRUp, vmDRDown, basePerc, flashBasePerc);
        }
        (
            FeePolicy.Curve memory jrSubDRUp,
            FeePolicy.Curve memory jrSubDRDown,
            FeePolicy.Curve memory jrVmDRUp,
            FeePolicy.Curve memory jrVmDRDown,
            uint64 jrBasePerc,
            uint64 jrFlashBasePerc
        ) = policy.perpJrFees();
        return FeePolicy.Fees(jrSubDRUp, jrSubDRDown, jrVmDRUp, jrVmDRDown, jrBasePerc, jrFlashBasePerc);
    }

    function _assertFee(uint256 subPre, uint256 subPost, uint256 vmPre, uint256 vmPost, uint256 expected) private view {
        FeePolicy.OpFeeInput memory input = FeePolicy.OpFeeInput({
            isPerpSrOp: true,
            isFlashOp: false,
            systemDeviation: FeePolicy.OpSystemChange({
                subDRPre: subPre, subDRPost: subPost, vmDRPre: vmPre, vmDRPost: vmPost
            })
        });
        FeePolicy.OpFees memory result = policy.computeOpFees(input);
        assertEq(result.totalFeePerc, expected);
        assertEq(result.protocolFeePerc, 0);
    }

    function _assertRebalance(uint256 sr, uint256 jr, uint256 ratio, uint256 expected, bool expectedPayer)
        private
        view
    {
        (uint256 actual, bool payer) = policy.computeRebalanceVal(sr, jr, ratio);
        assertEq(actual, expected);
        assertEq(payer, expectedPayer);
    }
}
