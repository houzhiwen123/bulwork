// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {FeePolicy} from "../../src/policy/FeePolicy.sol";
import {DiffBase} from "./DiffBase.sol";
import {DiffFeePolicy} from "./DiffFeePolicy.sol";

contract PolicyDiffTest is DiffBase {
    address private constant TARGET_POLICY = 0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8;
    FeePolicy private localPolicy;

    function setUp() public override {
        super.setUp();
        if (!forkReady) return;

        FeePolicy target = FeePolicy(TARGET_POLICY);
        address targetOwner = target.owner();
        FeePolicy implementation = new FeePolicy();
        vm.prank(targetOwner);
        ERC1967Proxy proxy = new ERC1967Proxy(address(implementation), abi.encodeCall(FeePolicy.init, ()));
        localPolicy = FeePolicy(address(proxy));

        vm.startPrank(targetOwner);
        localPolicy.updateFeeParams(DiffFeePolicy.readFees(target, true), DiffFeePolicy.readFees(target, false));
        localPolicy.updateAumFeePerc(target.perpSrAUMFeePerc(), target.perpJrAUMFeePerc());
        localPolicy.updateProtocolFeeConfig(target.protocolMaxOpFeePerc(), target.protocolFeeCollector());
        localPolicy.updateRebalanceParams(
            DiffFeePolicy.readDebasement(target, true), DiffFeePolicy.readDebasement(target, false)
        );
        vm.stopPrank();

        _assertSharedGetters(target);
    }

    function testFuzz_ComputeOpFees(bool isSr, bool isFlash, uint64 subPre, uint64 subPost, uint64 vmPre, uint64 vmPost)
        public
    {
        _requireFork();
        _compareCall(
            "computeOpFees",
            TARGET_POLICY,
            address(localPolicy),
            _opFeesCall(isSr, isFlash, subPre, subPost, vmPre, vmPost),
            false
        );
    }

    function testFuzz_ComputeRebalanceVal(uint128 srTVL, uint128 jrTVL, uint64 ratioEntropy) public {
        _requireFork();
        _compareCall(
            "computeRebalanceVal",
            TARGET_POLICY,
            address(localPolicy),
            _rebalanceValCall(srTVL, jrTVL, ratioEntropy),
            false
        );
    }

    function testSurvey_computeOpFees() public {
        _runSurvey("computeOpFees", FeePolicy.computeOpFees.selector);
    }

    function testSurvey_computeRebalanceVal() public {
        _runSurvey("computeRebalanceVal", FeePolicy.computeRebalanceVal.selector);
    }

    function testOpFeeRoundingVectorsMatchTarget() public {
        _requireFork();
        _logOpFeeRounding("reported", false, false, 4, 5_832_391_729_492_099_823, 453, 1_989);
        _logOpFeeRounding(
            "survey",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_794,
            89_760_183_341_683_438,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-subPre-1",
            false,
            true,
            1_374_858_204_311_622_793,
            2_875_720_237_383_639_794,
            89_760_183_341_683_438,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-subPre+1",
            false,
            true,
            1_374_858_204_311_622_795,
            2_875_720_237_383_639_794,
            89_760_183_341_683_438,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-subPost-1",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_793,
            89_760_183_341_683_438,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-subPost+1",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_795,
            89_760_183_341_683_438,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-vmPre-1",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_794,
            89_760_183_341_683_437,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-vmPre+1",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_794,
            89_760_183_341_683_439,
            794_914_177_008_956_659
        );
        _logOpFeeRounding(
            "survey-vmPost-1",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_794,
            89_760_183_341_683_438,
            794_914_177_008_956_658
        );
        _logOpFeeRounding(
            "survey-vmPost+1",
            false,
            true,
            1_374_858_204_311_622_794,
            2_875_720_237_383_639_794,
            89_760_183_341_683_438,
            794_914_177_008_956_660
        );
    }

    function _logOpFeeRounding(
        string memory label,
        bool isSr,
        bool isFlash,
        uint256 subPre,
        uint256 subPost,
        uint256 vmPre,
        uint256 vmPost
    ) private {
        FeePolicy.OpFeeInput memory input = FeePolicy.OpFeeInput({
            isPerpSrOp: isSr,
            isFlashOp: isFlash,
            systemDeviation: FeePolicy.OpSystemChange(subPre, subPost, vmPre, vmPost)
        });
        FeePolicy.OpFees memory targetFees = FeePolicy(TARGET_POLICY).computeOpFees(input);
        FeePolicy.OpFees memory localFees = localPolicy.computeOpFees(input);
        require(targetFees.totalFeePerc == localFees.totalFeePerc, "total fee rounding differs from target");
        require(targetFees.protocolFeePerc == localFees.protocolFeePerc, "protocol fee rounding differs from target");
        emit log_string(string.concat(
                "OP_FEE_ROUNDING vector=",
                label,
                " target=",
                vm.toString(targetFees.totalFeePerc),
                " local=",
                vm.toString(localFees.totalFeePerc)
            ));
    }

    function _runSurvey(string memory functionName, bytes4 selector) private {
        uint256 runs = _surveyRuns();
        _resetDiffResults();
        uint256 matches;
        uint256 mismatches;
        uint256 allowlisted;
        uint256[4] memory categoryCounts;
        uint256[4] memory firstSeedCounts;

        for (uint256 i; i < runs; ++i) {
            bytes32 seed = keccak256(abi.encode(i));
            bytes memory input = _surveyInput(selector, seed);
            (Obs memory targetObs, Obs memory localObs) = diffCall(TARGET_POLICY, address(localPolicy), input);
            (bool matched, bool wasAllowlisted) = _recordSurveyResult(functionName, input, targetObs, localObs, false);
            if (matched) {
                ++matches;
            } else if (wasAllowlisted) {
                ++allowlisted;
            } else {
                ++mismatches;
                (string memory category, string memory details) = _mismatchCategory(targetObs, localObs);
                uint256 categoryIndex = _categoryIndex(targetObs, localObs);
                ++categoryCounts[categoryIndex];
                if (firstSeedCounts[categoryIndex] < 3) {
                    ++firstSeedCounts[categoryIndex];
                    emit log_string(string.concat(
                            "DIFF_SURVEY_MISMATCH function=",
                            functionName,
                            " seed=",
                            _toHex(abi.encodePacked(seed)),
                            " category=",
                            category,
                            " ",
                            details
                        ));
                }
            }
        }

        emit log_string(string.concat(
                "DIFF_SURVEY ",
                functionName,
                " match=",
                vm.toString(matches),
                " mismatch=",
                vm.toString(mismatches),
                " allowlisted=",
                vm.toString(allowlisted)
            ));
        _logSurveyCategory(functionName, "target-revert/local-ok", categoryCounts[0]);
        _logSurveyCategory(functionName, "local-revert/target-ok", categoryCounts[1]);
        _logSurveyCategory(functionName, "both-ok-different-return", categoryCounts[2]);
        _logSurveyCategory(functionName, "both-revert-different-data", categoryCounts[3]);
    }

    function _surveyInput(bytes4 selector, bytes32 seed) private pure returns (bytes memory) {
        if (selector == FeePolicy.computeOpFees.selector) {
            return _opFeesCall(
                uint256(seed) & 1 != 0,
                uint256(seed) & 2 != 0,
                uint64(uint256(keccak256(abi.encode(seed, "subPre")))),
                uint64(uint256(keccak256(abi.encode(seed, "subPost")))),
                uint64(uint256(keccak256(abi.encode(seed, "vmPre")))),
                uint64(uint256(keccak256(abi.encode(seed, "vmPost"))))
            );
        }
        if (selector == FeePolicy.computeRebalanceVal.selector) {
            return _rebalanceValCall(
                uint128(uint256(keccak256(abi.encode(seed, "srTVL")))),
                uint128(uint256(keccak256(abi.encode(seed, "jrTVL")))),
                uint64(uint256(keccak256(abi.encode(seed, "ratio"))))
            );
        }
        revert("unknown policy selector");
    }

    function _opFeesCall(bool isSr, bool isFlash, uint64 subPre, uint64 subPost, uint64 vmPre, uint64 vmPost)
        private
        pure
        returns (bytes memory)
    {
        FeePolicy.OpFeeInput memory input = FeePolicy.OpFeeInput({
            isPerpSrOp: isSr,
            isFlashOp: isFlash,
            systemDeviation: FeePolicy.OpSystemChange({
                subDRPre: uint256(subPre) % 3e18,
                subDRPost: uint256(subPost) % 3e18,
                vmDRPre: uint256(vmPre) % 3e18,
                vmDRPost: uint256(vmPost) % 3e18
            })
        });
        return abi.encodeWithSelector(FeePolicy.computeOpFees.selector, input);
    }

    function _rebalanceValCall(uint128 srTVL, uint128 jrTVL, uint64 ratioEntropy) private pure returns (bytes memory) {
        uint256 targetRatio = 1e18 + uint256(ratioEntropy) % 18e18;
        return
            abi.encodeWithSelector(FeePolicy.computeRebalanceVal.selector, uint256(srTVL), uint256(jrTVL), targetRatio);
    }

    function _categoryIndex(Obs memory targetObs, Obs memory localObs) private pure returns (uint256) {
        if (!targetObs.success && localObs.success) return 0;
        if (targetObs.success && !localObs.success) return 1;
        if (targetObs.success) return 2;
        return 3;
    }

    function _logSurveyCategory(string memory functionName, string memory category, uint256 count) private {
        emit log_string(string.concat(
                "DIFF_SURVEY_CATEGORY function=", functionName, " category=", category, " count=", vm.toString(count)
            ));
    }

    function _assertSharedGetters(FeePolicy target) private view {
        _assertGetter(target, "owner()");
        _assertGetter(target, "pendingOwner()");
        _assertGetter(target, "perpSrFees()");
        _assertGetter(target, "perpJrFees()");
        _assertGetter(target, "perpSrDebasement()");
        _assertGetter(target, "perpJrDebasement()");
        _assertGetter(target, "perpSrAUMFeePerc()");
        _assertGetter(target, "perpJrAUMFeePerc()");
        _assertGetter(target, "protocolMaxOpFeePerc()");
        _assertGetter(target, "protocolFeeCollector()");
    }

    function _assertGetter(FeePolicy target, string memory signature) private view {
        bytes memory callData = abi.encodeWithSelector(bytes4(keccak256(bytes(signature))));
        (bool targetOk, bytes memory targetData) = address(target).staticcall(callData);
        (bool localOk, bytes memory localData) = address(localPolicy).staticcall(callData);
        assertTrue(targetOk && localOk, signature);
        assertEq(targetData, localData, signature);
    }
}
