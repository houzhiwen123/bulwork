// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";

interface IOwnableProbe {
    function owner() external view returns (address);
    function transferOwnership(address newOwner) external;
    function renounceOwnership() external;
}

interface IOwnable2StepProbe is IOwnableProbe {
    function pendingOwner() external view returns (address);
    function acceptOwnership() external;
}

interface IBondIssuerOwnershipProbe {
    function latestBondID() external view returns (bytes32);
}

interface IBondsManagerOwnershipProbe {
    function tranches(bytes32 bondID) external view returns (address senior, address junior);
}

/// @notice Read-only public-chain evidence collected on a local Base fork.
/// @dev Every mutation is confined to the fork and each contract case restores its snapshot.
contract TargetOwnershipMatrixProbe is Test {
    uint256 private constant PINNED_BLOCK = 54_990_962;

    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant FEE_POLICY = 0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8;
    address private constant BOND_ISSUER = 0xc56CCbF6219B780c879544FEe0404bD3B49fEBB0;
    address private constant BONDS_MANAGER = 0xe8c13955caED9c009fd2b335A10986407958fde3;
    address private constant PERP_SR = 0x4be28E7597A928835245a10E9161E0c44687b70b;
    address private constant PERP_JR = 0x8cd04668292dC32F519972495C179E4f02C0e8AB;
    address private constant USD_VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;

    address private constant RANDOM = address(0xBEEF);
    address private constant NEW_OWNER = address(0xA11CE);

    bytes4 private constant UNAUTHORIZED = bytes4(keccak256("OwnableUnauthorizedAccount(address)"));
    bytes4 private constant INVALID_OWNER = bytes4(keccak256("OwnableInvalidOwner(address)"));
    bytes32 private constant TRANSFER_STARTED = keccak256("OwnershipTransferStarted(address,address)");
    bytes32 private constant TRANSFERRED = keccak256("OwnershipTransferred(address,address)");

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpc, PINNED_BLOCK);
    }

    function testTargetOwnable2StepMatrix() public {
        address[] memory targets = new address[](6);
        targets[0] = CONTROLLER;
        targets[1] = FEE_POLICY;
        targets[2] = BOND_ISSUER;
        targets[3] = BONDS_MANAGER;
        targets[4] = PERP_SR;
        targets[5] = PERP_JR;

        for (uint256 i; i < targets.length; ++i) {
            uint256 snapshot = vm.snapshotState();
            _assertOwnable2Step(targets[i]);
            require(vm.revertToState(snapshot), "two-step snapshot restore failed");
        }
    }

    function testTargetDirectOwnableMatrix() public {
        bytes32 latestBondID = IBondIssuerOwnershipProbe(BOND_ISSUER).latestBondID();
        (address senior,) = IBondsManagerOwnershipProbe(BONDS_MANAGER).tranches(latestBondID);

        address[] memory targets = new address[](2);
        targets[0] = USD_VAULT;
        targets[1] = senior;

        for (uint256 i; i < targets.length; ++i) {
            uint256 snapshot = vm.snapshotState();
            _assertDirectOwnable(targets[i]);
            require(vm.revertToState(snapshot), "direct-ownable snapshot restore failed");
        }
    }

    function _assertOwnable2Step(address target) private {
        IOwnable2StepProbe ownable = IOwnable2StepProbe(target);
        address originalOwner = ownable.owner();
        assertTrue(originalOwner != address(0), "target owner must be set");

        _assertUnauthorized(target, abi.encodeCall(ownable.transferOwnership, (NEW_OWNER)), RANDOM);
        assertEq(ownable.owner(), originalOwner);

        vm.recordLogs();
        _successfulCall(target, originalOwner, abi.encodeCall(ownable.transferOwnership, (address(0))));
        _assertOwnershipEvent(vm.getRecordedLogs(), target, TRANSFER_STARTED, originalOwner, address(0));
        assertEq(ownable.owner(), originalOwner);
        assertEq(ownable.pendingOwner(), address(0));

        vm.recordLogs();
        _successfulCall(target, originalOwner, abi.encodeCall(ownable.transferOwnership, (NEW_OWNER)));
        _assertOwnershipEvent(vm.getRecordedLogs(), target, TRANSFER_STARTED, originalOwner, NEW_OWNER);
        assertEq(ownable.owner(), originalOwner);
        assertEq(ownable.pendingOwner(), NEW_OWNER);

        _assertUnauthorized(target, abi.encodeCall(ownable.acceptOwnership, ()), RANDOM);
        assertEq(ownable.owner(), originalOwner);
        assertEq(ownable.pendingOwner(), NEW_OWNER);

        vm.recordLogs();
        _successfulCall(target, NEW_OWNER, abi.encodeCall(ownable.acceptOwnership, ()));
        _assertOwnershipEvent(vm.getRecordedLogs(), target, TRANSFERRED, originalOwner, NEW_OWNER);
        assertEq(ownable.owner(), NEW_OWNER);
        assertEq(ownable.pendingOwner(), address(0));

        vm.recordLogs();
        _successfulCall(target, NEW_OWNER, abi.encodeCall(ownable.renounceOwnership, ()));
        _assertOwnershipEvent(vm.getRecordedLogs(), target, TRANSFERRED, NEW_OWNER, address(0));
        assertEq(ownable.owner(), address(0));
        assertEq(ownable.pendingOwner(), address(0));
    }

    function _assertDirectOwnable(address target) private {
        IOwnableProbe ownable = IOwnableProbe(target);
        address originalOwner = ownable.owner();
        assertTrue(originalOwner != address(0), "target owner must be set");

        _assertUnauthorized(target, abi.encodeCall(ownable.transferOwnership, (NEW_OWNER)), RANDOM);
        assertEq(ownable.owner(), originalOwner);

        vm.prank(originalOwner);
        (bool zeroOk, bytes memory zeroResult) = target.call(abi.encodeCall(ownable.transferOwnership, (address(0))));
        assertFalse(zeroOk);
        assertEq(_selector(zeroResult), INVALID_OWNER);
        assertEq(abi.decode(_tail(zeroResult), (address)), address(0));
        assertEq(ownable.owner(), originalOwner);

        vm.recordLogs();
        _successfulCall(target, originalOwner, abi.encodeCall(ownable.transferOwnership, (NEW_OWNER)));
        _assertOwnershipEvent(vm.getRecordedLogs(), target, TRANSFERRED, originalOwner, NEW_OWNER);
        assertEq(ownable.owner(), NEW_OWNER);

        vm.recordLogs();
        _successfulCall(target, NEW_OWNER, abi.encodeCall(ownable.renounceOwnership, ()));
        _assertOwnershipEvent(vm.getRecordedLogs(), target, TRANSFERRED, NEW_OWNER, address(0));
        assertEq(ownable.owner(), address(0));
    }

    function _assertUnauthorized(address target, bytes memory callData, address caller) private {
        vm.prank(caller);
        (bool ok, bytes memory result) = target.call(callData);
        assertFalse(ok);
        assertEq(_selector(result), UNAUTHORIZED);
        assertEq(abi.decode(_tail(result), (address)), caller);
    }

    function _successfulCall(address target, address caller, bytes memory callData) private {
        vm.prank(caller);
        (bool ok, bytes memory result) = target.call(callData);
        assertTrue(ok);
        assertEq(result.length, 0);
    }

    function _assertOwnershipEvent(
        Vm.Log[] memory entries,
        address emitter,
        bytes32 topic0,
        address previousOwner,
        address newOwner
    ) private pure {
        for (uint256 i; i < entries.length; ++i) {
            Vm.Log memory entry = entries[i];
            if (entry.emitter != emitter || entry.topics.length != 3 || entry.topics[0] != topic0) continue;
            assertEq(entry.topics[1], bytes32(uint256(uint160(previousOwner))));
            assertEq(entry.topics[2], bytes32(uint256(uint160(newOwner))));
            assertEq(entry.data.length, 0);
            return;
        }
        revert("ownership event missing");
    }

    function _selector(bytes memory result) private pure returns (bytes4 selector) {
        if (result.length < 4) return bytes4(0);
        assembly {
            selector := mload(add(result, 32))
        }
    }

    function _tail(bytes memory result) private pure returns (bytes memory tail) {
        require(result.length >= 36, "short custom error");
        tail = new bytes(result.length - 4);
        for (uint256 i; i < tail.length; ++i) {
            tail[i] = result[i + 4];
        }
    }
}
