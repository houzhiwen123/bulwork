// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {FeePolicy} from "../../src/policy/FeePolicy.sol";
import {DiffFeePolicy} from "../../test/differential/DiffFeePolicy.sol";

interface ITargetBondIssuerInitProbe {
    function init(address bondsManager, address underlying) external;
    function owner() external view returns (address);
    function bondsManager() external view returns (address);
    function underlying() external view returns (address);
    function srTrancheRatio() external view returns (uint64);
    function maxMaturitySec() external view returns (uint32);
    function minIssueTimeIntervalSec() external view returns (uint32);
    function issueWindowOffsetSec() external view returns (uint32);
}

interface ITargetBondsManagerInitProbe {
    function init(address trancheImpl) external;
    function owner() external view returns (address);
    function trancheImpl() external view returns (address);
    function assetCount() external view returns (uint256);
}

interface ITargetControllerInitProbe {
    function init(address underlying, address perpSr, address perpJr) external;
    function owner() external view returns (address);
    function underlying() external view returns (address);
    function perpSr() external view returns (address);
    function perpJr() external view returns (address);
    function keeper() external view returns (address);
    function targetSystemRatio() external view returns (uint256);
    function targetPerpJrVM() external view returns (uint256);
    function valueCap() external view returns (uint256);
    function minCleanupVal() external view returns (uint256);
    function minMaturitySec() external view returns (uint256);
    function perpJrReservedUnderlyingAmt() external view returns (uint256);
    function perpJrReservedUnderlyingPerc() external view returns (uint256);
    function rebalanceFreqSec() external view returns (uint256);
    function rebalanceWindowOffsetSec() external view returns (uint256);
    function rebalanceWindowLengthSec() external view returns (uint256);
    function userOpsPaused() external view returns (bool);
    function systemOpsPaused() external view returns (bool);
}

interface ITargetFeePolicyInitProbe {
    function init() external;
    function owner() external view returns (address);
    function perpSrAUMFeePerc() external view returns (uint64);
    function perpJrAUMFeePerc() external view returns (uint64);
    function protocolMaxOpFeePerc() external view returns (uint64);
    function protocolFeeCollector() external view returns (address);
}

interface ITargetTrancheInitProbe {
    function init(address manager, bytes32 bondID, address underlying, uint64 maturity, bool isSenior) external;
    function owner() external view returns (address);
    function manager() external view returns (address);
    function bondID() external view returns (bytes32);
    function isSenior() external view returns (bool);
    function decimals() external view returns (uint8);
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
}

interface ITargetLatestBondProbe {
    function latestBondID() external view returns (bytes32);
}

contract TargetInitMetadataMock {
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

contract TargetInitManagerMock {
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

contract TargetInitializerMatrixProbe is Test {
    uint256 private constant PINNED_BLOCK = 54_990_962;

    address private constant BOND_ISSUER_IMPL = 0xE024Bd4967185456df3dE7D2365919B5fb89763B;
    address private constant BONDS_MANAGER_IMPL = 0x427758ed7ba97d3602125f957CD9e6716fddAaC2;
    address private constant CONTROLLER_IMPL = 0x16e324BAe2098317477129a5E71f770bFf51f02a;
    address private constant FEE_POLICY_IMPL = 0x9CEfc3cF756C6b2a7568B0539c956f1DD5691900;
    address private constant TRANCHE_IMPL = 0xA901011D8BC1068468877788DF33CF676aF5f1B0;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant LIVE_BOND_ISSUER = 0xc56CCbF6219B780c879544FEe0404bD3B49fEBB0;
    address private constant LIVE_BONDS_MANAGER = 0xe8c13955caED9c009fd2b335A10986407958fde3;

    address private constant MANAGER = address(0xB0A0);
    address private constant SR = address(0x5A);
    address private constant JR = address(0x6A);
    bytes32 private constant BOND_ID = keccak256("target initializer matrix");

    bytes4 private constant INVALID_INITIALIZATION = bytes4(keccak256("InvalidInitialization()"));

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpc, PINNED_BLOCK);
    }

    function testTargetBondIssuerInitDefaultsReplayAndZeroMatrix() public {
        ITargetBondIssuerInitProbe issuer = ITargetBondIssuerInitProbe(
            _deploy(BOND_ISSUER_IMPL, abi.encodeCall(ITargetBondIssuerInitProbe.init, (MANAGER, CBBTC)))
        );
        assertEq(issuer.owner(), address(this));
        assertEq(issuer.bondsManager(), MANAGER);
        assertEq(issuer.underlying(), CBBTC);
        emit log_named_uint("bond issuer sr ratio", issuer.srTrancheRatio());
        emit log_named_uint("bond issuer maturity", issuer.maxMaturitySec());
        emit log_named_uint("bond issuer interval", issuer.minIssueTimeIntervalSec());
        emit log_named_uint("bond issuer offset", issuer.issueWindowOffsetSec());
        assertEq(issuer.srTrancheRatio(), 0);
        assertEq(issuer.maxMaturitySec(), 0);
        assertEq(issuer.minIssueTimeIntervalSec(), 604_800);
        assertEq(issuer.issueWindowOffsetSec(), 0);
        _expectReplay(address(issuer), abi.encodeCall(issuer.init, (MANAGER, CBBTC)));

        _expectDeploySuccess(BOND_ISSUER_IMPL, abi.encodeCall(issuer.init, (address(0), CBBTC)));
        _expectDeploySuccess(BOND_ISSUER_IMPL, abi.encodeCall(issuer.init, (MANAGER, address(0))));
    }

    function testTargetBondsManagerInitDefaultsReplayAndZeroMatrix() public {
        ITargetBondsManagerInitProbe manager = ITargetBondsManagerInitProbe(
            _deploy(BONDS_MANAGER_IMPL, abi.encodeCall(ITargetBondsManagerInitProbe.init, (TRANCHE_IMPL)))
        );
        assertEq(manager.owner(), address(this));
        assertEq(manager.trancheImpl(), TRANCHE_IMPL);
        assertEq(manager.assetCount(), 0);
        _expectReplay(address(manager), abi.encodeCall(manager.init, (TRANCHE_IMPL)));

        _expectDeploySuccess(BONDS_MANAGER_IMPL, abi.encodeCall(ITargetBondsManagerInitProbe.init, (address(0))));
    }

    function testTargetControllerInitDefaultsReplayAndZeroMatrix() public {
        ITargetControllerInitProbe controller = ITargetControllerInitProbe(
            _deploy(CONTROLLER_IMPL, abi.encodeCall(ITargetControllerInitProbe.init, (CBBTC, SR, JR)))
        );
        assertEq(controller.owner(), address(this));
        assertEq(controller.underlying(), CBBTC);
        assertEq(controller.perpSr(), SR);
        assertEq(controller.perpJr(), JR);
        assertEq(controller.keeper(), address(this));
        emit log_named_uint("controller target system ratio", controller.targetSystemRatio());
        emit log_named_uint("controller target JR VM", controller.targetPerpJrVM());
        emit log_named_uint("controller value cap", controller.valueCap());
        emit log_named_uint("controller cleanup", controller.minCleanupVal());
        emit log_named_uint("controller maturity", controller.minMaturitySec());
        emit log_named_uint("controller reserved amount", controller.perpJrReservedUnderlyingAmt());
        emit log_named_uint("controller reserved percent", controller.perpJrReservedUnderlyingPerc());
        emit log_named_uint("controller rebalance frequency", controller.rebalanceFreqSec());
        emit log_named_uint("controller rebalance offset", controller.rebalanceWindowOffsetSec());
        emit log_named_uint("controller rebalance length", controller.rebalanceWindowLengthSec());
        emit log_named_uint("controller user paused", controller.userOpsPaused() ? 1 : 0);
        emit log_named_uint("controller system paused", controller.systemOpsPaused() ? 1 : 0);
        assertEq(controller.targetSystemRatio(), 3e18);
        assertEq(controller.targetPerpJrVM(), 1_330_000_000_000_000_000);
        assertEq(controller.valueCap(), type(uint256).max);
        assertEq(controller.minCleanupVal(), 0);
        assertEq(controller.minMaturitySec(), 1);
        assertEq(controller.perpJrReservedUnderlyingAmt(), 0);
        assertEq(controller.perpJrReservedUnderlyingPerc(), 0);
        assertEq(controller.rebalanceFreqSec(), 86_400);
        assertEq(controller.rebalanceWindowOffsetSec(), 0);
        assertEq(controller.rebalanceWindowLengthSec(), 0);
        assertFalse(controller.userOpsPaused());
        assertFalse(controller.systemOpsPaused());
        _expectReplay(address(controller), abi.encodeCall(controller.init, (CBBTC, SR, JR)));

        _expectDeploySuccess(CONTROLLER_IMPL, abi.encodeCall(controller.init, (address(0), SR, JR)));
        _expectDeploySuccess(CONTROLLER_IMPL, abi.encodeCall(controller.init, (CBBTC, address(0), JR)));
        _expectDeploySuccess(CONTROLLER_IMPL, abi.encodeCall(controller.init, (CBBTC, SR, address(0))));
    }

    function testTargetFeePolicyInitDefaultsAndReplay() public {
        ITargetFeePolicyInitProbe policy =
            ITargetFeePolicyInitProbe(_deploy(FEE_POLICY_IMPL, abi.encodeCall(ITargetFeePolicyInitProbe.init, ())));
        assertEq(policy.owner(), address(this));
        FeePolicy.Fees memory srFees = DiffFeePolicy.readFees(FeePolicy(address(policy)), true);
        FeePolicy.Fees memory jrFees = DiffFeePolicy.readFees(FeePolicy(address(policy)), false);
        FeePolicy.Debasement memory srDebasement = DiffFeePolicy.readDebasement(FeePolicy(address(policy)), true);
        FeePolicy.Debasement memory jrDebasement = DiffFeePolicy.readDebasement(FeePolicy(address(policy)), false);
        emit log_named_bytes32("fee SR defaults hash", keccak256(abi.encode(srFees)));
        emit log_named_bytes32("fee JR defaults hash", keccak256(abi.encode(jrFees)));
        emit log_named_uint("fee SR base", srFees.basePerc);
        emit log_named_uint("fee SR flash base", srFees.flashBasePerc);
        emit log_named_uint("fee JR base", jrFees.basePerc);
        emit log_named_uint("fee JR flash base", jrFees.flashBasePerc);
        emit log_named_uint("fee SR debasement lag", srDebasement.lag);
        emit log_named_uint("fee SR debasement lower", srDebasement.tvlPercLimits.lower);
        emit log_named_uint("fee SR debasement upper", srDebasement.tvlPercLimits.upper);
        emit log_named_uint("fee JR debasement lag", jrDebasement.lag);
        emit log_named_uint("fee JR debasement lower", jrDebasement.tvlPercLimits.lower);
        emit log_named_uint("fee JR debasement upper", jrDebasement.tvlPercLimits.upper);
        assertEq(keccak256(abi.encode(srFees)), 0x5198658fe0b1ecae333a30d2696faa46b2b177d796c33f75f3f4748b996199b9);
        assertEq(keccak256(abi.encode(jrFees)), 0x5198658fe0b1ecae333a30d2696faa46b2b177d796c33f75f3f4748b996199b9);
        assertEq(srFees.basePerc, 0);
        assertEq(srFees.flashBasePerc, 5e15);
        assertEq(jrFees.basePerc, 0);
        assertEq(jrFees.flashBasePerc, 5e15);
        assertEq(srDebasement.lag, 30);
        assertEq(srDebasement.tvlPercLimits.lower, 5e15);
        assertEq(srDebasement.tvlPercLimits.upper, 25e15);
        assertEq(jrDebasement.lag, 30);
        assertEq(jrDebasement.tvlPercLimits.lower, 5e15);
        assertEq(jrDebasement.tvlPercLimits.upper, 25e15);
        emit log_named_uint("fee SR AUM", policy.perpSrAUMFeePerc());
        emit log_named_uint("fee JR AUM", policy.perpJrAUMFeePerc());
        emit log_named_uint("fee protocol max", policy.protocolMaxOpFeePerc());
        emit log_named_address("fee collector", policy.protocolFeeCollector());
        assertEq(policy.perpSrAUMFeePerc(), 0);
        assertEq(policy.perpJrAUMFeePerc(), 0);
        assertEq(policy.protocolMaxOpFeePerc(), 0);
        assertEq(policy.protocolFeeCollector(), address(this));
        _expectReplay(address(policy), abi.encodeCall(policy.init, ()));
    }

    function testTargetTrancheInitDefaultsReplayAndZeroMatrix() public {
        bytes32 liveBondID = ITargetLatestBondProbe(LIVE_BOND_ISSUER).latestBondID();
        ITargetTrancheInitProbe tranche = ITargetTrancheInitProbe(
            _deploy(
                TRANCHE_IMPL,
                abi.encodeCall(
                    ITargetTrancheInitProbe.init, (LIVE_BONDS_MANAGER, liveBondID, CBBTC, uint64(123), true)
                )
            )
        );
        assertEq(tranche.owner(), LIVE_BONDS_MANAGER);
        assertEq(tranche.manager(), LIVE_BONDS_MANAGER);
        assertEq(tranche.bondID(), liveBondID);
        assertTrue(tranche.isSenior());
        assertEq(tranche.decimals(), 8);
        emit log_named_string("tranche name", tranche.name());
        emit log_named_string("tranche symbol", tranche.symbol());
        assertEq(tranche.name(), "Coinbase Wrapped BTC Senior 123 0x7ca8");
        assertEq(tranche.symbol(), "cbBTC-SR-0x7ca8");
        _expectReplay(
            address(tranche),
            abi.encodeCall(tranche.init, (LIVE_BONDS_MANAGER, liveBondID, CBBTC, uint64(123), true))
        );

        _expectDeployRevert(
            TRANCHE_IMPL,
            abi.encodeCall(ITargetTrancheInitProbe.init, (address(0), BOND_ID, CBBTC, uint64(123), true)),
            0x1e4fbdf7
        );
        _expectDeployRevert(
            TRANCHE_IMPL,
            abi.encodeCall(ITargetTrancheInitProbe.init, (MANAGER, BOND_ID, address(0), uint64(123), true)),
            0xd6bda275
        );
    }

    function testTargetTrancheNameSymbolAndDecimalsUseDistinctSources() public {
        TargetInitMetadataMock namingToken = new TargetInitMetadataMock("Naming Asset", "NAME", 6);
        TargetInitMetadataMock reserveToken = new TargetInitMetadataMock("Reserve Asset", "RSV", 9);
        TargetInitManagerMock manager = new TargetInitManagerMock(address(reserveToken));
        bytes32 syntheticBondID = bytes32(uint256(0x1234));

        ITargetTrancheInitProbe tranche = ITargetTrancheInitProbe(
            _deploy(
                TRANCHE_IMPL,
                abi.encodeCall(
                    ITargetTrancheInitProbe.init,
                    (address(manager), syntheticBondID, address(namingToken), uint64(456), false)
                )
            )
        );

        assertEq(tranche.name(), "Naming Asset Junior 456 0x1234");
        assertEq(tranche.symbol(), "NAME-JR-0x1234");
        assertEq(tranche.decimals(), 9, "decimals come from manager bond data, not init metadata token");
    }

    function _deploy(address implementation, bytes memory initData) private returns (address) {
        return address(new ERC1967Proxy(implementation, initData));
    }

    function _expectReplay(address target, bytes memory initData) private {
        (bool ok, bytes memory result) = target.call(initData);
        assertFalse(ok);
        assertEq(_selector(result), INVALID_INITIALIZATION);
    }

    function _expectDeploySuccess(address implementation, bytes memory initData) private {
        ERC1967Proxy proxy = new ERC1967Proxy(implementation, initData);
        assertTrue(address(proxy) != address(0));
    }

    function _expectDeployRevert(address implementation, bytes memory initData, bytes4 expected) private {
        try new ERC1967Proxy(implementation, initData) returns (ERC1967Proxy proxy) {
            assertEq(address(proxy), address(0), "expected deployment revert");
        } catch (bytes memory reason) {
            assertEq(_selector(reason), expected);
        }
    }

    function _selector(bytes memory result) private pure returns (bytes4 selector) {
        if (result.length < 4) return bytes4(0);
        assembly {
            selector := mload(add(result, 32))
        }
    }
}
