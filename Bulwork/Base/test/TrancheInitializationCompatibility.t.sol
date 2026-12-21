// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {Tranche} from "../src/bond/Tranche.sol";

contract TrancheMetadataMock {
    string private _name;
    string private _symbol;
    uint8 private _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) {
        _name = name_;
        _symbol = symbol_;
        _decimals = decimals_;
    }

    function name() external view returns (string memory) {
        return _name;
    }

    function symbol() external view returns (string memory) {
        return _symbol;
    }

    function decimals() external view returns (uint8) {
        return _decimals;
    }
}

contract TrancheManagerDataMock {
    address private immutable _underlying;

    constructor(address underlying_) {
        _underlying = underlying_;
    }

    function data(bytes32)
        external
        view
        returns (address, uint64, bool, uint64, address, address, uint256, uint256, uint256, uint256)
    {
        return (_underlying, 0, false, 0, address(0), address(0), 0, 0, 0, 0);
    }
}

contract TrancheInitializationCompatibilityTest is Test {
    Tranche private implementation;
    TrancheMetadataMock private namingToken;
    TrancheMetadataMock private reserveToken;
    TrancheManagerDataMock private manager;
    bytes32 private constant BOND_ID = bytes32(uint256(0x1234));

    function setUp() public {
        implementation = new Tranche();
        namingToken = new TrancheMetadataMock("Naming Asset", "NAME", 6);
        reserveToken = new TrancheMetadataMock("Reserve Asset", "RSV", 9);
        manager = new TrancheManagerDataMock(address(reserveToken));
    }

    function testNameSymbolAndDynamicDecimalsMatchTarget() public {
        Tranche tranche = _deploy(address(manager), address(namingToken), 456, false);

        assertEq(tranche.name(), "Naming Asset Junior 456 0x1234");
        assertEq(tranche.symbol(), "NAME-JR-0x1234");
        assertEq(tranche.decimals(), 9);
        assertEq(tranche.owner(), address(manager));
        assertEq(tranche.manager(), address(manager));
        assertEq(tranche.bondID(), BOND_ID);
        assertFalse(tranche.isSenior());
    }

    function testReplayAndZeroInputSelectorsMatchTarget() public {
        Tranche tranche = _deploy(address(manager), address(namingToken), 456, true);

        vm.expectRevert(bytes4(keccak256("InvalidInitialization()")));
        tranche.init(address(manager), BOND_ID, address(namingToken), 456, true);

        _expectDeployRevert(
            abi.encodeCall(Tranche.init, (address(0), BOND_ID, address(namingToken), 456, true)),
            bytes4(keccak256("OwnableInvalidOwner(address)"))
        );

        _expectDeployRevert(
            abi.encodeCall(Tranche.init, (address(manager), BOND_ID, address(0), 456, true)), bytes4(0xd6bda275)
        );
    }

    function _deploy(address manager_, address underlying_, uint64 maturity_, bool isSenior_)
        private
        returns (Tranche)
    {
        return Tranche(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(Tranche.init, (manager_, BOND_ID, underlying_, maturity_, isSenior_))
                )
            )
        );
    }

    function _expectDeployRevert(bytes memory initData, bytes4 expected) private {
        try new ERC1967Proxy(address(implementation), initData) returns (ERC1967Proxy proxy) {
            assertEq(address(proxy), address(0), "expected deployment revert");
        } catch (bytes memory reason) {
            bytes4 actual;
            if (reason.length >= 4) {
                assembly {
                    actual := mload(add(reason, 32))
                }
            }
            assertEq(actual, expected);
        }
    }
}
