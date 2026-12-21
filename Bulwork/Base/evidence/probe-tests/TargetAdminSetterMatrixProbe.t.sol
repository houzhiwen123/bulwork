// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {FeePolicy} from "../../src/policy/FeePolicy.sol";
import {DiffFeePolicy} from "../../test/differential/DiffFeePolicy.sol";

interface IBondIssuerAdminProbe {
    function owner() external view returns (address);
    function srTrancheRatio() external view returns (uint64);
    function maxMaturitySec() external view returns (uint32);
    function minIssueTimeIntervalSec() external view returns (uint32);
    function issueWindowOffsetSec() external view returns (uint32);
    function updateBondConfig(uint64 ratio, uint32 maturity) external;
    function updateIssuanceTimingConfig(uint32 interval, uint32 offset) external;
}

interface IBondsManagerAdminProbe {
    function owner() external view returns (address);
    function assetCount() external view returns (uint256);
    function assetAt(uint256 index) external view returns (address);
    function oracles(address asset) external view returns (address);
    function addAsset(address asset) external;
    function removeAsset(address asset) external;
    function updateOracle(address asset, address oracle) external;
    function addIssuer(address issuer) external;
    function removeIssuer(address issuer) external;
}

interface IUsdVaultSwapperProbe {
    function owner() external view returns (address);
    function isSwapper(address account) external view returns (bool);
    function updateSwapper(address account, bool authorized) external;
}

contract TargetAdminSetterMatrixProbe is Test {
    uint256 private constant PINNED_BLOCK = 54_990_962;
    uint256 private constant WAD = 1e18;

    address private constant FEE_POLICY = 0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8;
    address private constant BOND_ISSUER = 0xc56CCbF6219B780c879544FEe0404bD3B49fEBB0;
    address private constant BONDS_MANAGER = 0xe8c13955caED9c009fd2b335A10986407958fde3;
    address private constant USD_VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;

    address private constant RANDOM = address(0xBEEF);
    address private constant NEW_ASSET = address(0xA551);
    address private constant NEW_ISSUER = address(0x155E);
    address private constant NEW_ORACLE = address(0x0A11CE);
    address private constant NEW_SWAPPER = address(0x5A7A);

    bytes4 private constant UNAUTHORIZED = bytes4(keccak256("OwnableUnauthorizedAccount(address)"));
    bytes4 private constant INVALID_PARAM = bytes4(keccak256("InvalidParamDefn()"));
    bytes4 private constant INVALID_PERC = bytes4(keccak256("InvalidPerc()"));
    bytes4 private constant INVALID_RANGE = bytes4(keccak256("InvalidRange()"));
    bytes4 private constant DUPLICATE_ASSET = bytes4(keccak256("DuplicateAsset()"));
    bytes4 private constant DUPLICATE_ISSUER = bytes4(keccak256("DuplicateIssuer()"));
    bytes4 private constant UNEXPECTED_ASSET = bytes4(keccak256("UnexpectedAsset()"));
    bytes4 private constant UNKNOWN_ISSUER = bytes4(keccak256("UnknownIssuer()"));

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpc, PINNED_BLOCK);
    }

    function testTargetBondIssuerSetterMatrix() public {
        IBondIssuerAdminProbe issuer = IBondIssuerAdminProbe(BOND_ISSUER);
        address owner = issuer.owner();

        _expectAccountError(
            BOND_ISSUER, RANDOM, abi.encodeCall(issuer.updateBondConfig, (uint64(WAD), uint32(1))), UNAUTHORIZED, RANDOM
        );
        _expectAccountError(
            BOND_ISSUER,
            RANDOM,
            abi.encodeCall(issuer.updateIssuanceTimingConfig, (uint32(2), uint32(1))),
            UNAUTHORIZED,
            RANDOM
        );

        _successfulCall(BOND_ISSUER, owner, abi.encodeCall(issuer.updateBondConfig, (uint64(WAD - 1), uint32(1))));
        assertEq(issuer.srTrancheRatio(), WAD - 1);
        assertEq(issuer.maxMaturitySec(), 1);

        _expectSelector(
            BOND_ISSUER, owner, abi.encodeCall(issuer.updateBondConfig, (uint64(WAD), uint32(1))), INVALID_PERC
        );
        _successfulCall(BOND_ISSUER, owner, abi.encodeCall(issuer.updateBondConfig, (uint64(WAD - 1), uint32(0))));
        assertEq(issuer.srTrancheRatio(), WAD - 1);
        assertEq(issuer.maxMaturitySec(), 0);

        _successfulCall(BOND_ISSUER, owner, abi.encodeCall(issuer.updateIssuanceTimingConfig, (uint32(2), uint32(1))));
        assertEq(issuer.minIssueTimeIntervalSec(), 2);
        assertEq(issuer.issueWindowOffsetSec(), 1);

        _expectSelector(
            BOND_ISSUER, owner, abi.encodeCall(issuer.updateIssuanceTimingConfig, (uint32(0), uint32(0))), INVALID_PARAM
        );
        _successfulCall(
            BOND_ISSUER, owner, abi.encodeCall(issuer.updateIssuanceTimingConfig, (uint32(2), uint32(2)))
        );
        assertEq(issuer.minIssueTimeIntervalSec(), 2);
        assertEq(issuer.issueWindowOffsetSec(), 2);
        _expectSelector(
            BOND_ISSUER, owner, abi.encodeCall(issuer.updateIssuanceTimingConfig, (uint32(2), uint32(3))), INVALID_PARAM
        );
        assertEq(issuer.minIssueTimeIntervalSec(), 2);
        assertEq(issuer.issueWindowOffsetSec(), 2);
    }

    function testTargetBondsManagerSetterMatrix() public {
        IBondsManagerAdminProbe manager = IBondsManagerAdminProbe(BONDS_MANAGER);
        address owner = manager.owner();
        uint256 originalCount = manager.assetCount();

        _expectAccountError(BONDS_MANAGER, RANDOM, abi.encodeCall(manager.addAsset, (NEW_ASSET)), UNAUTHORIZED, RANDOM);
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.addAsset, (NEW_ASSET)));
        assertEq(manager.assetCount(), originalCount + 1);
        assertEq(manager.assetAt(originalCount), NEW_ASSET);

        _expectSelector(BONDS_MANAGER, owner, abi.encodeCall(manager.addAsset, (NEW_ASSET)), DUPLICATE_ASSET);
        uint256 snapshot = vm.snapshotState();
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.addAsset, (address(0))));
        assertEq(manager.assetCount(), originalCount + 2);
        assertEq(manager.assetAt(originalCount + 1), address(0));
        require(vm.revertToState(snapshot), "zero asset restore failed");

        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.updateOracle, (address(0xDEAD), NEW_ORACLE)));
        assertEq(manager.oracles(address(0xDEAD)), NEW_ORACLE);
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.updateOracle, (NEW_ASSET, address(0))));
        assertEq(manager.oracles(NEW_ASSET), address(0));
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.updateOracle, (NEW_ASSET, NEW_ORACLE)));
        assertEq(manager.oracles(NEW_ASSET), NEW_ORACLE);

        _expectSelector(BONDS_MANAGER, owner, abi.encodeCall(manager.removeAsset, (address(0xDEAD))), UNEXPECTED_ASSET);
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.removeAsset, (NEW_ASSET)));
        assertEq(manager.assetCount(), originalCount);
        assertEq(manager.oracles(NEW_ASSET), NEW_ORACLE);

        _expectAccountError(
            BONDS_MANAGER, RANDOM, abi.encodeCall(manager.addIssuer, (NEW_ISSUER)), UNAUTHORIZED, RANDOM
        );
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.addIssuer, (NEW_ISSUER)));
        _expectSelector(BONDS_MANAGER, owner, abi.encodeCall(manager.addIssuer, (NEW_ISSUER)), DUPLICATE_ISSUER);
        snapshot = vm.snapshotState();
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.addIssuer, (address(0))));
        require(vm.revertToState(snapshot), "zero issuer restore failed");
        _expectSelector(BONDS_MANAGER, owner, abi.encodeCall(manager.removeIssuer, (address(0xDEAD))), UNKNOWN_ISSUER);
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.removeIssuer, (NEW_ISSUER)));
        _successfulCall(BONDS_MANAGER, owner, abi.encodeCall(manager.addIssuer, (NEW_ISSUER)));
    }

    function testTargetFeePolicySetterMatrixAndPermissiveCurveEdges() public {
        FeePolicy policy = FeePolicy(FEE_POLICY);
        address owner = policy.owner();
        FeePolicy.Fees memory flat = _flatFees(11, 22);

        _expectAccountError(
            FEE_POLICY, RANDOM, abi.encodeCall(policy.updateFeeParams, (flat, flat)), UNAUTHORIZED, RANDOM
        );
        _successfulCall(FEE_POLICY, owner, abi.encodeCall(policy.updateFeeParams, (flat, flat)));
        FeePolicy.Fees memory observed = DiffFeePolicy.readFees(policy, true);
        assertEq(observed.basePerc, 11);
        assertEq(observed.flashBasePerc, 22);

        FeePolicy.Fees memory invalidOrder = _flatFees(0, 0);
        invalidOrder.subDRUp.p1.x = 2;
        invalidOrder.subDRUp.p2.x = 1;
        _expectSelector(FEE_POLICY, owner, abi.encodeCall(policy.updateFeeParams, (invalidOrder, flat)), INVALID_PARAM);

        FeePolicy.Fees memory overCurveImpact = _flatFees(0, 0);
        overCurveImpact.subDRUp.p1.y = WAD + 1;
        _successfulCall(FEE_POLICY, owner, abi.encodeCall(policy.updateFeeParams, (overCurveImpact, flat)));

        FeePolicy.Fees memory overBaseFee = _flatFees(uint64(WAD), 0);
        overBaseFee.basePerc = uint64(WAD + 1);
        _expectSelector(FEE_POLICY, owner, abi.encodeCall(policy.updateFeeParams, (overBaseFee, flat)), INVALID_PERC);

        FeePolicy.Fees memory risingLeft = _flatFees(0, 0);
        risingLeft.subDRUp.p1.y = 0;
        risingLeft.subDRUp.p2.y = 1;
        _successfulCall(FEE_POLICY, owner, abi.encodeCall(policy.updateFeeParams, (risingLeft, flat)));

        FeePolicy.Fees memory fallingRight = _flatFees(0, 0);
        fallingRight.subDRUp.p3.y = 1;
        fallingRight.subDRUp.p4.y = 0;
        _expectSelector(FEE_POLICY, owner, abi.encodeCall(policy.updateFeeParams, (fallingRight, flat)), INVALID_PARAM);

        _successfulCall(FEE_POLICY, owner, abi.encodeCall(policy.updateAumFeePerc, (uint64(WAD - 1), uint64(WAD - 1))));
        assertEq(policy.perpSrAUMFeePerc(), WAD - 1);
        assertEq(policy.perpJrAUMFeePerc(), WAD - 1);
        _expectSelector(
            FEE_POLICY, owner, abi.encodeCall(policy.updateAumFeePerc, (uint64(WAD), uint64(0))), INVALID_PERC
        );

        _successfulCall(FEE_POLICY, owner, abi.encodeCall(policy.updateProtocolFeeConfig, (uint64(WAD), address(0))));
        assertEq(policy.protocolMaxOpFeePerc(), WAD);
        assertEq(policy.protocolFeeCollector(), address(0));
        _expectSelector(
            FEE_POLICY,
            owner,
            abi.encodeCall(policy.updateProtocolFeeConfig, (uint64(WAD + 1), NEW_ORACLE)),
            INVALID_PERC
        );

        FeePolicy.Debasement memory valid = FeePolicy.Debasement(1, FeePolicy.Range(0, WAD));
        _successfulCall(FEE_POLICY, owner, abi.encodeCall(policy.updateRebalanceParams, (valid, valid)));
        FeePolicy.Debasement memory observedDebasement = DiffFeePolicy.readDebasement(policy, true);
        assertEq(observedDebasement.lag, 1);
        assertEq(observedDebasement.tvlPercLimits.lower, 0);
        assertEq(observedDebasement.tvlPercLimits.upper, WAD);

        FeePolicy.Debasement memory zeroLag = FeePolicy.Debasement(0, FeePolicy.Range(0, WAD));
        _expectSelector(
            FEE_POLICY, owner, abi.encodeCall(policy.updateRebalanceParams, (zeroLag, valid)), INVALID_PARAM
        );
        FeePolicy.Debasement memory reversed = FeePolicy.Debasement(1, FeePolicy.Range(2, 1));
        _expectSelector(
            FEE_POLICY, owner, abi.encodeCall(policy.updateRebalanceParams, (reversed, valid)), INVALID_RANGE
        );
        FeePolicy.Debasement memory over = FeePolicy.Debasement(1, FeePolicy.Range(0, WAD + 1));
        _expectSelector(FEE_POLICY, owner, abi.encodeCall(policy.updateRebalanceParams, (over, valid)), INVALID_PERC);
    }

    function testTargetUsdVaultUpdateSwapperMatrix() public {
        IUsdVaultSwapperProbe vault = IUsdVaultSwapperProbe(USD_VAULT);
        address owner = vault.owner();

        _expectAccountError(
            USD_VAULT, RANDOM, abi.encodeCall(vault.updateSwapper, (NEW_SWAPPER, true)), UNAUTHORIZED, RANDOM
        );
        _successfulCall(USD_VAULT, owner, abi.encodeCall(vault.updateSwapper, (NEW_SWAPPER, true)));
        assertTrue(vault.isSwapper(NEW_SWAPPER));
        _successfulCall(USD_VAULT, owner, abi.encodeCall(vault.updateSwapper, (NEW_SWAPPER, false)));
        assertFalse(vault.isSwapper(NEW_SWAPPER));
        _successfulCall(USD_VAULT, owner, abi.encodeCall(vault.updateSwapper, (address(0), true)));
        assertTrue(vault.isSwapper(address(0)));
        _successfulCall(USD_VAULT, owner, abi.encodeCall(vault.updateSwapper, (address(0), false)));
        assertFalse(vault.isSwapper(address(0)));
    }

    function _flatFees(uint64 basePerc, uint64 flashBasePerc) private pure returns (FeePolicy.Fees memory fees) {
        FeePolicy.Curve memory curve =
            FeePolicy.Curve(FeePolicy.Point(0, 0), FeePolicy.Point(1, 0), FeePolicy.Point(2, 0), FeePolicy.Point(3, 0));
        fees = FeePolicy.Fees(curve, curve, curve, curve, basePerc, flashBasePerc);
    }

    function _successfulCall(address target, address caller, bytes memory callData) private {
        vm.prank(caller);
        (bool ok, bytes memory result) = target.call(callData);
        assertTrue(ok);
        assertEq(result.length, 0);
    }

    function _expectSelector(address target, address caller, bytes memory callData, bytes4 expected) private {
        vm.prank(caller);
        (bool ok, bytes memory result) = target.call(callData);
        assertFalse(ok);
        assertEq(_selector(result), expected);
    }

    function _expectAccountError(
        address target,
        address caller,
        bytes memory callData,
        bytes4 expected,
        address expectedAccount
    ) private {
        vm.prank(caller);
        (bool ok, bytes memory result) = target.call(callData);
        assertFalse(ok);
        assertEq(_selector(result), expected);
        assertEq(abi.decode(_tail(result), (address)), expectedAccount);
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
