// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Inventory} from "../../src/inventory/Inventory.sol";

contract InventoryReplayDiffTest is Test {
    address private constant TARGET = 0x7f3D9cA062371429666018E949FbCB39fa602e25;
    address private constant VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;
    address private constant USD = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant UNDERLYING = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant COW_ROUTER = 0x9da8B48441583a2b93e2eF8213aAD0EC0b392C69;
    address private constant SETTLEMENT = 0x9008D19f58AAbD9eD0D60971565AA8510560ab41;
    address private constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address private constant HOOKS = 0x60Bf78233f48eC42eE3F101b9a05eC7878728006;
    address private constant RELAYER = 0xC92E8bdf79f0507f65a392b0ab4667716BFE0110;
    address private constant COMPOSABLE_COW = 0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74;
    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;

    bytes32[5] private _txHashes = [
        bytes32(0x9000733b5656e35583b7aaa58e3fa45873e3d69ff45c799e1f0a09d0e0120d9c),
        bytes32(0xf49ebfa4f7833f8dec9ed901eb4edaddfaeed352e84362c6c687d52f17c7568e),
        bytes32(0x4adb0572701aa84dabb661ad72d31617cf80a441f5696f69825b8a4ee5b80276),
        bytes32(0x9a9970e7d306dc09f3731586a564a43a6e49b19b5a47180af890e556b6583546),
        bytes32(0x377dbd980f5138bef9c69b200515a3627c28d260a2380e3546d2b0d3a58783dc)
    ];

    function testFiveHistoricalTransactionsMatchEtchedInventory() public {
        string memory rpcUrl = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) vm.skip(true, "BASE_RPC_URL unset");

        uint256 mismatches;
        for (uint256 i; i < _txHashes.length; ++i) {
            vm.createSelectFork(rpcUrl, _txHashes[i]);
            uint256 snapshot = vm.snapshotState();
            int256[] memory baseline = _balances();

            vm.recordLogs();
            (bool targetInvocationSuccess, bytes memory targetInvocationError) = _transact(_txHashes[i]);
            Vm.Log[] memory targetLogs = vm.getRecordedLogs();
            int256[] memory targetDeltas = _balanceDeltas(baseline);

            require(vm.revertToState(snapshot), "restore pre-transaction state");
            Inventory local =
                new Inventory(VAULT, USD, UNDERLYING, COW_ROUTER, SETTLEMENT, MORPHO, HOOKS, RELAYER, COMPOSABLE_COW);
            vm.etch(TARGET, address(local).code);

            vm.recordLogs();
            (bool localInvocationSuccess, bytes memory localInvocationError) = _transact(_txHashes[i]);
            Vm.Log[] memory localLogs = vm.getRecordedLogs();
            int256[] memory localDeltas = _balanceDeltas(baseline);

            string memory firstDifference = _firstDifference(
                targetInvocationSuccess,
                targetInvocationError,
                targetLogs,
                targetDeltas,
                localInvocationSuccess,
                localInvocationError,
                localLogs,
                localDeltas
            );
            if (bytes(firstDifference).length == 0) {
                emit log_named_string("INVENTORY_DIFF MATCH", vm.toString(_txHashes[i]));
            } else {
                ++mismatches;
                emit log_named_string("INVENTORY_DIFF MISMATCH", vm.toString(_txHashes[i]));
                emit log_named_string("first difference", firstDifference);
            }
        }
        require(mismatches == 0, "Inventory replay differences; see per-transaction first difference");
    }

    function testTargetReplayReceiptControl() public {
        string memory rpcUrl = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) vm.skip(true, "BASE_RPC_URL unset");

        vm.createSelectFork(rpcUrl, _txHashes[4]);
        vm.recordLogs();
        (bool success, bytes memory result) = _transact(_txHashes[4]);
        assertTrue(success, string.concat("target replay failed: ", vm.toString(result)));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 39, "receipt log count changed");
        emit log_named_uint("target replay receipt control log count", logs.length);
        for (uint256 i; i < logs.length; ++i) {
            string memory topics;
            for (uint256 j; j < logs[i].topics.length; ++j) {
                if (j != 0) topics = string.concat(topics, ",");
                topics = string.concat(topics, vm.toString(logs[i].topics[j]));
            }
            emit log_string(string.concat(
                    "TARGET_REPLAY_LOG|",
                    vm.toString(i),
                    "|",
                    vm.toString(logs[i].emitter),
                    "|",
                    topics,
                    "|",
                    vm.toString(logs[i].data)
                ));
        }
    }

    function _transact(bytes32 txHash) private returns (bool success, bytes memory result) {
        return address(vm).call(abi.encodeWithSelector(bytes4(keccak256("transact(bytes32)")), txHash));
    }

    function _balances() private view returns (int256[] memory balances) {
        address sr = _readAddress(CONTROLLER, bytes4(keccak256("perpSr()")));
        address jr = _readAddress(CONTROLLER, bytes4(keccak256("perpJr()")));
        address[7] memory accounts = [TARGET, VAULT, SETTLEMENT, MORPHO, CONTROLLER, sr, jr];
        address[4] memory tokens = [USD, UNDERLYING, sr, jr];
        uint256 count = accounts.length * tokens.length;
        balances = new int256[](count);
        uint256 k;
        for (uint256 i; i < accounts.length; ++i) {
            for (uint256 j; j < tokens.length; ++j) {
                if (tokens[j] == address(0)) continue;
                balances[k++] = int256(IERC20(tokens[j]).balanceOf(accounts[i]));
            }
        }
    }

    function _balanceDeltas(int256[] memory baseline) private view returns (int256[] memory deltas) {
        int256[] memory afterBalances = _balances();
        deltas = new int256[](baseline.length);
        for (uint256 i; i < baseline.length; ++i) {
            deltas[i] = afterBalances[i] - baseline[i];
        }
    }

    function _firstDifference(
        bool targetInvocationSuccess,
        bytes memory targetInvocationError,
        Vm.Log[] memory targetLogs,
        int256[] memory targetBalances,
        bool localInvocationSuccess,
        bytes memory localInvocationError,
        Vm.Log[] memory localLogs,
        int256[] memory localBalances
    ) private pure returns (string memory) {
        if (targetInvocationSuccess != localInvocationSuccess) {
            return "vm.transact invocation success";
        }
        if (keccak256(targetInvocationError) != keccak256(localInvocationError)) return "vm.transact invocation error";
        string memory firstDifference;
        uint256 commonLogCount = targetLogs.length < localLogs.length ? targetLogs.length : localLogs.length;
        for (uint256 i; i < commonLogCount; ++i) {
            if (
                targetLogs[i].emitter != localLogs[i].emitter
                    || keccak256(abi.encode(targetLogs[i].topics, targetLogs[i].data))
                        != keccak256(abi.encode(localLogs[i].topics, localLogs[i].data))
            ) {
                firstDifference = string.concat(
                    "log[",
                    vm.toString(i),
                    "] targetEmitter=",
                    vm.toString(targetLogs[i].emitter),
                    " localEmitter=",
                    vm.toString(localLogs[i].emitter),
                    " targetTopic0=",
                    targetLogs[i].topics.length == 0 ? "none" : vm.toString(targetLogs[i].topics[0]),
                    " localTopic0=",
                    localLogs[i].topics.length == 0 ? "none" : vm.toString(localLogs[i].topics[0]),
                    " targetTopics=",
                    vm.toString(abi.encode(targetLogs[i].topics)),
                    " localTopics=",
                    vm.toString(abi.encode(localLogs[i].topics)),
                    " targetData=",
                    vm.toString(targetLogs[i].data),
                    " localData=",
                    vm.toString(localLogs[i].data)
                );
                break;
            }
        }
        if (bytes(firstDifference).length == 0 && targetLogs.length != localLogs.length) {
            uint256 index = commonLogCount;
            if (targetLogs.length > localLogs.length) {
                firstDifference = string.concat(
                    "log[",
                    vm.toString(index),
                    "] target-only emitter=",
                    vm.toString(targetLogs[index].emitter),
                    " topic0=",
                    targetLogs[index].topics.length == 0 ? "none" : vm.toString(targetLogs[index].topics[0]),
                    " targetCount=",
                    vm.toString(targetLogs.length),
                    " localCount=",
                    vm.toString(localLogs.length)
                );
            } else {
                firstDifference = string.concat(
                    "log[",
                    vm.toString(index),
                    "] local-only emitter=",
                    vm.toString(localLogs[index].emitter),
                    " topic0=",
                    localLogs[index].topics.length == 0 ? "none" : vm.toString(localLogs[index].topics[0]),
                    " targetCount=",
                    vm.toString(targetLogs.length),
                    " localCount=",
                    vm.toString(localLogs.length)
                );
            }
        }
        if (keccak256(abi.encode(targetBalances)) != keccak256(abi.encode(localBalances))) {
            for (uint256 i; i < targetBalances.length; ++i) {
                if (targetBalances[i] != localBalances[i]) {
                    string memory balanceDifference = string.concat(
                        "balance delta[",
                        vm.toString(i),
                        "]",
                        " target=",
                        vm.toString(targetBalances[i]),
                        " local=",
                        vm.toString(localBalances[i])
                    );
                    if (bytes(firstDifference).length == 0) firstDifference = balanceDifference;
                    else firstDifference = string.concat(firstDifference, "; ", balanceDifference);
                    break;
                }
            }
        }
        return firstDifference;
    }

    function _readAddress(address target, bytes4 selector) private view returns (address value) {
        (bool success, bytes memory result) = target.staticcall(abi.encodeWithSelector(selector));
        if (success && result.length >= 32) value = abi.decode(result, (address));
    }
}
