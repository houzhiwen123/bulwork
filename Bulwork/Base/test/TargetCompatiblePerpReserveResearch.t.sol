// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IBondsManager} from "../src/interfaces/IBondsManager.sol";
import {IPerpToken} from "../src/interfaces/IPerpToken.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";
import {TargetCompatiblePerpReserveResearch} from "../research/contracts/TargetCompatiblePerpReserveResearch.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract TCPRManager {
    error UnexpectedAsset();
    error InvalidBond();

    mapping(bytes32 bondID => address senior) public senior;
    mapping(bytes32 bondID => address junior) public junior;

    function createPair(bytes32 bondID) external returns (TCPRTranche senior_, TCPRTranche junior_) {
        senior_ = new TCPRTranche(address(this), bondID, true);
        junior_ = new TCPRTranche(address(this), bondID, false);
        senior[bondID] = address(senior_);
        junior[bondID] = address(junior_);
    }

    function tranches(bytes32 bondID) external view returns (address, address) {
        return (senior[bondID], junior[bondID]);
    }

    function redeem(bytes32 bondID, uint256, uint256)
        external
        view
        returns (uint256, IBondsManager.TokenAmount memory, IBondsManager.TokenAmount memory)
    {
        if (senior[bondID] == address(0)) revert UnexpectedAsset();
        return (0, IBondsManager.TokenAmount(senior[bondID], 0), IBondsManager.TokenAmount(junior[bondID], 0));
    }

    function deposit(bytes32 bondID, uint256)
        external
        view
        returns (IBondsManager.TokenAmount memory, IBondsManager.TokenAmount memory)
    {
        if (senior[bondID] == address(0)) revert InvalidBond();
        return (IBondsManager.TokenAmount(senior[bondID], 0), IBondsManager.TokenAmount(junior[bondID], 0));
    }
}

contract TCPRTranche is ERC20 {
    address public immutable manager;
    bytes32 public immutable bondID;
    bool public immutable isSenior;

    constructor(address manager_, bytes32 bondID_, bool isSenior_) ERC20("Research tranche", "R-T") {
        manager = manager_;
        bondID = bondID_;
        isSenior = isSenior_;
    }

    function data() external view returns (IBondsManager.TrancheData memory result) {
        TCPRManager bondManager = TCPRManager(manager);
        result.trancheSupply = totalSupply();
        result.trancheClaim = totalSupply();
        result.totalClaim = totalSupply() * 2;
        result.bondID = bondID;
        result.isSenior = isSenior;
        result.tranche = address(this);
        result.counterpart = isSenior ? bondManager.junior(bondID) : bondManager.senior(bondID);
        result.manager = manager;
    }
}

contract TCPRReportedTranche is ERC20 {
    address public immutable manager;
    bytes32 public immutable bondID;
    bool public immutable isSenior;
    address public immutable counterpart;

    constructor(address manager_, bytes32 bondID_, bool isSenior_) ERC20("Reported tranche", "REP-T") {
        manager = manager_;
        bondID = bondID_;
        isSenior = isSenior_;
        counterpart = address(this);
    }

    function data() external view returns (IBondsManager.TrancheData memory result) {
        result.bondID = bondID;
        result.isSenior = isSenior;
        result.tranche = address(this);
        result.counterpart = counterpart;
        result.manager = manager;
    }
}

contract TargetCompatiblePerpReserveResearchTest is Test {
    address private constant RANDOM = address(0xCAFE);
    address private constant RECIPIENT = address(0xBEEF);

    MockERC20 private underlying;
    TCPRManager private manager;
    TargetCompatiblePerpReserveResearch private seniorPerp;
    TargetCompatiblePerpReserveResearch private juniorPerp;

    function setUp() public {
        underlying = new MockERC20("Wrapped BTC", "WBTC", 8);
        manager = new TCPRManager();
        seniorPerp = new TargetCompatiblePerpReserveResearch(
            "Research Senior", "R-SR", address(underlying), address(manager), address(this), false
        );
        juniorPerp = new TargetCompatiblePerpReserveResearch(
            "Research Junior", "R-JR", address(underlying), address(manager), address(this), true
        );
    }

    function testAuthorizationPrecedesInvalidAssetUse() public {
        vm.prank(RANDOM);
        vm.expectRevert(TargetCompatiblePerpReserveResearch.UnauthorizedCall.selector);
        seniorPerp.registerTranche(address(0));
    }

    function testRegisterTrancheAcceptsTargetObservedPoisonRows() public {
        assertTrue(seniorPerp.registerTranche(address(0)));
        assertTrue(seniorPerp.registerTranche(RANDOM));
        assertTrue(seniorPerp.registerTranche(address(underlying)));
        assertFalse(seniorPerp.registerTranche(RANDOM));

        address[] memory rows = seniorPerp.trancheTokens();
        assertEq(rows.length, 3);
        assertEq(rows[0], address(0));
        assertEq(rows[1], RANDOM);
        assertEq(rows[2], address(underlying));
        _assertEmptyRevert(address(seniorPerp), abi.encodeCall(seniorPerp.reserves, ()));
    }

    function testTransferAutoRegistersAndCleansZeroBalanceCanonicalRow() public {
        (TCPRTranche senior,) = manager.createPair(bytes32(uint256(1)));
        PerpBalancer.TokenAmount[] memory rows = _one(address(senior), 0);

        vm.recordLogs();
        seniorPerp.transferReservesTo(RECIPIENT, PerpBalancer.ReserveAmounts(0, rows));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 2);
        assertEq(seniorPerp.trancheTokens().length, 0);
    }

    function testTransferUnderlyingAliasRetentionFollowsBalance() public {
        underlying.mint(address(juniorPerp), 10);

        seniorPerp.transferReservesTo(RECIPIENT, PerpBalancer.ReserveAmounts(0, _one(address(underlying), 0)));
        juniorPerp.transferReservesTo(RECIPIENT, PerpBalancer.ReserveAmounts(0, _one(address(underlying), 0)));

        assertEq(seniorPerp.trancheTokens().length, 0);
        IPerpToken.ReserveTokens memory reserve = juniorPerp.reserves();
        assertEq(reserve.trancheTokens.length, 1);
        assertEq(reserve.trancheTokens[0].token, address(underlying));
        assertEq(reserve.trancheTokens[0].amount, 10);
    }

    function testTransferInvalidTokenDelegatesToSafeERC20AndRollsBack() public {
        underlying.mint(address(juniorPerp), 1);
        uint256 perpBefore = underlying.balanceOf(address(juniorPerp));
        uint256 recipientBefore = underlying.balanceOf(RECIPIENT);

        (bool success, bytes memory returndata) = address(juniorPerp)
            .call(
                abi.encodeCall(
                    juniorPerp.transferReservesTo, (RECIPIENT, PerpBalancer.ReserveAmounts(1, _one(address(0), 0)))
                )
            );

        assertFalse(success);
        assertEq(_selector(returndata), bytes4(keccak256("SafeERC20FailedOperation(address)")));
        assertEq(underlying.balanceOf(address(juniorPerp)), perpBefore);
        assertEq(underlying.balanceOf(RECIPIENT), recipientBefore);
        assertEq(juniorPerp.trancheTokens().length, 0);
    }

    function testHandleUsesReportedManagerAndPropagatesTargetFailures() public {
        TCPRReportedTranche foreign = new TCPRReportedTranche(address(0xD00D), bytes32(uint256(2)), true);
        TCPRReportedTranche invalid = new TCPRReportedTranche(address(manager), bytes32(uint256(3)), true);

        _assertEmptyRevert(
            address(seniorPerp),
            abi.encodeCall(
                seniorPerp.handleTransferReservesIn, (PerpBalancer.ReserveAmounts(0, _one(address(foreign), 0)))
            )
        );

        (bool success, bytes memory returndata) = address(seniorPerp)
            .call(
                abi.encodeCall(
                    seniorPerp.handleTransferReservesIn, (PerpBalancer.ReserveAmounts(0, _one(address(invalid), 0)))
                )
            );
        assertFalse(success);
        assertEq(_selector(returndata), TCPRManager.UnexpectedAsset.selector);
        assertEq(seniorPerp.trancheTokens().length, 0);
    }

    function testRecoverPoisonRowsRetainRegistrationAndFailAtomically() public {
        TCPRReportedTranche foreign = new TCPRReportedTranche(address(0xD00D), bytes32(uint256(4)), true);
        assertTrue(seniorPerp.registerTranche(address(foreign)));
        bytes32 beforeFingerprint = keccak256(abi.encode(seniorPerp.trancheTokens()));

        _assertEmptyRevert(address(seniorPerp), abi.encodeCall(seniorPerp.recover, ()));

        assertEq(keccak256(abi.encode(seniorPerp.trancheTokens())), beforeFingerprint);
    }

    function testJuniorRolloverTrustsSuppliedManager() public {
        IPerpToken.BondDeposit[] memory empty = new IPerpToken.BondDeposit[](0);
        vm.recordLogs();
        juniorPerp.bondDepositsForRollover(address(0x1234), empty);
        assertEq(vm.getRecordedLogs().length, 1);

        IPerpToken.BondDeposit[] memory one = new IPerpToken.BondDeposit[](1);
        one[0] = IPerpToken.BondDeposit(bytes32(uint256(5)), 0);
        _assertEmptyRevert(
            address(juniorPerp), abi.encodeCall(juniorPerp.bondDepositsForRollover, (address(0x1234), one))
        );

        (bool success, bytes memory returndata) =
            address(juniorPerp).call(abi.encodeCall(juniorPerp.bondDepositsForRollover, (address(manager), one)));
        assertFalse(success);
        assertEq(_selector(returndata), TCPRManager.InvalidBond.selector);
    }

    function testArtifactCarriesExplicitResearchOnlyMarker() public view {
        assertEq(seniorPerp.DEPLOYMENT_CLASS(), "RESEARCH_ONLY_TARGET_COMPATIBILITY");
    }

    function _one(address token, uint256 amount) private pure returns (PerpBalancer.TokenAmount[] memory rows) {
        rows = new PerpBalancer.TokenAmount[](1);
        rows[0] = PerpBalancer.TokenAmount(token, amount);
    }

    function _assertEmptyRevert(address target, bytes memory callData) private {
        (bool success, bytes memory returndata) = target.call(callData);
        assertFalse(success);
        assertEq(returndata.length, 0);
    }

    function _selector(bytes memory returndata) private pure returns (bytes4 result) {
        if (returndata.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            result := mload(add(returndata, 32))
        }
    }
}
