// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";

abstract contract DiffBase is Test {
    struct Obs {
        bool success;
        bytes returndata;
    }

    uint256 internal constant PINNED_BLOCK = 54_990_962;

    bool internal forkReady;
    uint256 private _comparisonCount;
    uint256 internal diffMatches;
    uint256 internal diffMismatches;
    uint256 internal diffAllowlisted;
    string internal diffMismatchList;

    event DiffObservation(string caseName, bytes4 selector, bool matched, bool allowlisted);

    function setUp() public virtual {
        string memory rpcUrl = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) return;
        vm.createSelectFork(rpcUrl, PINNED_BLOCK);
        forkReady = true;
    }

    function diffCall(address target, address local, bytes memory input)
        public
        view
        returns (Obs memory targetObs, Obs memory localObs)
    {
        (targetObs.success, targetObs.returndata) = target.staticcall(input);
        (localObs.success, localObs.returndata) = local.staticcall(input);
    }

    function _requireFork() internal {
        if (!forkReady) vm.skip(true, "BASE_RPC_URL unset");
    }

    function _compareCall(string memory caseName, address target, address local, bytes memory input, bool allowlisted)
        internal
        returns (bool matched)
    {
        (Obs memory targetObs, Obs memory localObs) = diffCall(target, local, input);
        return _compareResult(caseName, input, targetObs, localObs, allowlisted);
    }

    function _compareResult(
        string memory caseName,
        bytes memory input,
        Obs memory targetObs,
        Obs memory localObs,
        bool allowlisted
    ) internal returns (bool matched) {
        bool wasAllowlisted;
        (matched, wasAllowlisted) = _recordResult(caseName, input, targetObs, localObs, allowlisted);
        if (!matched && !wasAllowlisted) {
            assertTrue(false, string.concat("DIFF_MISMATCH ", caseName, " ", _toHex(input)));
        }
    }

    function _recordResult(
        string memory caseName,
        bytes memory input,
        Obs memory targetObs,
        Obs memory localObs,
        bool allowlisted
    ) internal returns (bool matched, bool wasAllowlisted) {
        return _recordResultWithLogging(caseName, input, targetObs, localObs, allowlisted, true, true);
    }

    function _recordSurveyResult(
        string memory caseName,
        bytes memory input,
        Obs memory targetObs,
        Obs memory localObs,
        bool allowlisted
    ) internal returns (bool matched, bool wasAllowlisted) {
        return _recordResultWithLogging(caseName, input, targetObs, localObs, allowlisted, false, false);
    }

    function _recordResultWithLogging(
        string memory caseName,
        bytes memory input,
        Obs memory targetObs,
        Obs memory localObs,
        bool allowlisted,
        bool logAllowlisted,
        bool appendSummary
    ) private returns (bool matched, bool wasAllowlisted) {
        matched = targetObs.success == localObs.success
            && keccak256(targetObs.returndata) == keccak256(localObs.returndata);
        bytes4 selector;
        if (input.length >= 4) {
            assembly ("memory-safe") {
                selector := mload(add(input, 0x20))
            }
        }
        emit DiffObservation(caseName, selector, matched, allowlisted && !matched);
        if (matched) {
            ++diffMatches;
            return (true, false);
        }

        string memory calldataHex = _toHex(input);
        if (allowlisted) {
            ++diffAllowlisted;
            if (logAllowlisted) emit log_string(string.concat("DIFF_ALLOWED UNPAIRED_STALE_ROWS ", calldataHex));
            return (false, true);
        }

        ++diffMismatches;
        _writeMismatch(caseName, calldataHex, targetObs, localObs);
        if (appendSummary) diffMismatchList = string.concat(diffMismatchList, caseName, " ", calldataHex, "\n");
        return (false, false);
    }

    function _resetDiffResults() internal {
        _comparisonCount = 0;
        diffMatches = 0;
        diffMismatches = 0;
        diffAllowlisted = 0;
        diffMismatchList = "";
    }

    function _assertNoDiffMismatches() internal {
        if (diffMismatches == 0) return;
        string memory summary = string.concat(
            "DIFF_SUMMARY match=",
            _uintString(diffMatches),
            " mismatch=",
            _uintString(diffMismatches),
            " allowlisted=",
            _uintString(diffAllowlisted),
            "\n",
            diffMismatchList
        );
        emit log_string(summary);
        assertTrue(false, summary);
    }

    function _surveyRuns() internal returns (uint256 runs) {
        string memory enabled = vm.envOr("DIFF_SURVEY", string("0"));
        if (keccak256(bytes(enabled)) != keccak256(bytes("1"))) vm.skip(true, "DIFF_SURVEY != 1");
        _requireFork();
        runs = vm.envOr("DIFF_SURVEY_N", uint256(256));
    }

    function _mismatchCategory(Obs memory targetObs, Obs memory localObs)
        internal
        pure
        returns (string memory category, string memory details)
    {
        if (!targetObs.success && localObs.success) {
            return ("target-revert/local-ok", string.concat("target_selector=", _revertSelector(targetObs.returndata)));
        }
        if (targetObs.success && !localObs.success) {
            return ("local-revert/target-ok", string.concat("local_selector=", _revertSelector(localObs.returndata)));
        }
        if (targetObs.success) return ("both-ok-different-return", "");
        return (
            "both-revert-different-data",
            string.concat(
                "target_selector=",
                _revertSelector(targetObs.returndata),
                " local_selector=",
                _revertSelector(localObs.returndata)
            )
        );
    }

    function _revertSelector(bytes memory data) private pure returns (string memory) {
        if (data.length < 4) return "0x";
        bytes4 selector;
        assembly ("memory-safe") {
            selector := mload(add(data, 0x20))
        }
        return _toHex(abi.encodePacked(selector));
    }

    function _writeMismatch(
        string memory caseName,
        string memory calldataHex,
        Obs memory targetObs,
        Obs memory localObs
    ) internal {
        unchecked {
            ++_comparisonCount;
        }
        vm.createDir("out/diff", true);
        string memory json = vm.serializeString("diff", "case", caseName);
        json = vm.serializeString("diff", "calldata", calldataHex);
        json = vm.serializeBool("diff", "target_success", targetObs.success);
        json = vm.serializeBytes("diff", "target_returndata", targetObs.returndata);
        json = vm.serializeBool("diff", "local_success", localObs.success);
        json = vm.serializeBytes("diff", "local_returndata", localObs.returndata);
        vm.writeJson(json, string.concat("out/diff/", caseName, "-", _uintString(_comparisonCount), ".json"));
    }

    function _toHex(bytes memory data) internal pure returns (string memory) {
        bytes16 alphabet = "0123456789abcdef";
        bytes memory encoded = new bytes(2 + data.length * 2);
        encoded[0] = "0";
        encoded[1] = "x";
        for (uint256 i; i < data.length; ++i) {
            uint8 value = uint8(data[i]);
            encoded[2 + i * 2] = alphabet[value >> 4];
            encoded[3 + i * 2] = alphabet[value & 0x0f];
        }
        return string(encoded);
    }

    function _uintString(uint256 value) private pure returns (string memory) {
        if (value == 0) return "0";
        uint256 digits;
        uint256 remaining = value;
        while (remaining != 0) {
            ++digits;
            remaining /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            buffer[--digits] = bytes1(uint8(48 + value % 10));
            value /= 10;
        }
        return string(buffer);
    }
}
