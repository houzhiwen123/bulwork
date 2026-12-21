// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IBondsManager} from "../src/interfaces/IBondsManager.sol";
import {IPerpToken} from "../src/interfaces/IPerpToken.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract PADManager {
    mapping(bytes32 bondID => address senior) public senior;
    mapping(bytes32 bondID => address junior) public junior;

    function createPair(bytes32 bondID) external returns (PADTranche senior_, PADTranche junior_) {
        senior_ = new PADTranche(address(this), bondID, true);
        junior_ = new PADTranche(address(this), bondID, false);
        senior[bondID] = address(senior_);
        junior[bondID] = address(junior_);
    }

    function tranches(bytes32 bondID) external view returns (address, address) {
        return (senior[bondID], junior[bondID]);
    }
}

contract PADTranche is ERC20 {
    address public immutable manager;
    bytes32 public immutable bondID;
    bool public immutable isSenior;

    constructor(address manager_, bytes32 bondID_, bool isSenior_) ERC20("PAD tranche", "PAD-T") {
        manager = manager_;
        bondID = bondID_;
        isSenior = isSenior_;
    }

    function data() external view returns (IBondsManager.TrancheData memory result) {
        PADManager bondManager = PADManager(manager);
        result.trancheSupply = totalSupply();
        result.trancheClaim = totalSupply();
        result.totalClaim = totalSupply() * 2;
        result.isMature = false;
        result.bondID = bondID;
        result.isSenior = isSenior;
        result.tranche = address(this);
        result.counterpart = isSenior ? bondManager.junior(bondID) : bondManager.senior(bondID);
        result.manager = manager;
    }
}

contract PerpAssetFailureDivergenceTest is Test {
    address private constant RANDOM = address(0xCAFE);
    address private constant RECIPIENT = address(0xBEEF);

    MockERC20 private underlying;
    PADManager private manager;
    PerpToken private seniorPerp;
    PerpToken private juniorPerp;

    function setUp() public {
        underlying = new MockERC20("Wrapped BTC", "WBTC", 8);
        manager = new PADManager();
        seniorPerp = new PerpToken(
            "Senior Perp", "SR-P", address(underlying), address(manager), address(this), false, address(this)
        );
        juniorPerp = new PerpToken(
            "Junior Perp", "JR-P", address(underlying), address(manager), address(this), true, address(this)
        );
    }

    function testAuthorizationPriorityMatchesTarget() public {
        vm.prank(RANDOM);
        vm.expectRevert(PerpToken.UnauthorizedCall.selector);
        seniorPerp.registerTranche(address(0));
    }

    function testTargetDivergence_RegisterTrancheRejectsPoisonAssetsLocally() public {
        vm.expectRevert(PerpToken.InvalidTranche.selector);
        seniorPerp.registerTranche(address(0));
        _assertEmptyRevert(address(seniorPerp), abi.encodeCall(PerpToken.registerTranche, (address(underlying))));
        vm.expectRevert(PerpToken.InvalidTranche.selector);
        seniorPerp.registerTranche(RANDOM);

        assertEq(seniorPerp.trancheTokens().length, 0);
    }

    function testTargetDivergence_TransferDoesNotAutoRegisterUnderlyingLocally() public {
        PerpBalancer.TokenAmount[] memory trancheAmts = new PerpBalancer.TokenAmount[](1);
        trancheAmts[0] = PerpBalancer.TokenAmount(address(underlying), 0);

        _assertEmptyRevert(
            address(juniorPerp),
            abi.encodeCall(PerpToken.transferReservesTo, (RECIPIENT, PerpBalancer.ReserveAmounts(0, trancheAmts)))
        );

        assertEq(juniorPerp.trancheTokens().length, 0);
    }

    function testTargetDivergence_UnregisteredPositiveOutflowIsRejectedLocally() public {
        (PADTranche senior,) = manager.createPair(bytes32(uint256(1)));
        PerpBalancer.TokenAmount[] memory trancheAmts = new PerpBalancer.TokenAmount[](1);
        trancheAmts[0] = PerpBalancer.TokenAmount(address(senior), 1);

        vm.expectRevert(PerpToken.UnregisteredTranche.selector);
        seniorPerp.transferReservesTo(RECIPIENT, PerpBalancer.ReserveAmounts(0, trancheAmts));

        assertEq(seniorPerp.trancheTokens().length, 0);
    }

    function testTargetDivergence_HandleRejectsForeignManagerBeforeRegistration() public {
        PADManager foreignManager = new PADManager();
        (PADTranche foreignSenior,) = foreignManager.createPair(bytes32(uint256(2)));
        PerpBalancer.TokenAmount[] memory trancheAmts = new PerpBalancer.TokenAmount[](1);
        trancheAmts[0] = PerpBalancer.TokenAmount(address(foreignSenior), 0);

        vm.expectRevert(PerpToken.InvalidTranche.selector);
        seniorPerp.handleTransferReservesIn(PerpBalancer.ReserveAmounts(0, trancheAmts));

        assertEq(seniorPerp.trancheTokens().length, 0);
    }

    function testTargetDivergence_InvalidBondCannotPoisonRecoverLocally() public {
        PADTranche invalidBond = new PADTranche(address(manager), bytes32(uint256(3)), true);

        vm.expectRevert(PerpToken.InvalidTranche.selector);
        seniorPerp.registerTranche(address(invalidBond));

        assertFalse(seniorPerp.recover());
        assertEq(seniorPerp.trancheTokens().length, 0);
    }

    function testTargetDivergence_JuniorRolloverManagerIsPinnedLocally() public {
        (PADTranche senior,) = manager.createPair(bytes32(uint256(4)));
        IPerpToken.BondDeposit[] memory deposits = new IPerpToken.BondDeposit[](1);
        deposits[0] = IPerpToken.BondDeposit(senior.bondID(), 0);

        vm.expectRevert(PerpToken.InvalidBondsManager.selector);
        juniorPerp.bondDepositsForRollover(address(0x1234), deposits);
    }

    function _assertEmptyRevert(address target, bytes memory callData) private {
        (bool success, bytes memory returndata) = target.call(callData);
        assertFalse(success);
        assertEq(returndata.length, 0);
    }
}
