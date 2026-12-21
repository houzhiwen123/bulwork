// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test, Vm, console2} from "forge-std/Test.sol";

struct UATokenAmount {
    address token;
    uint256 amount;
}

struct UAReserveAmounts {
    uint256 underlyingAmt;
    UATokenAmount[] trancheAmts;
}

struct UAReserveTokens {
    uint256 underlyingBal;
    UATokenAmount[] trancheTokens;
}

struct UABondDeposit {
    bytes32 bondID;
    uint256 underlyingAmt;
}

struct UAExpected {
    bool success;
    bytes4 selector;
    uint256 returndataLength;
    uint256 returnWord;
    uint256 eventCount;
    bool reservesReadableAfter;
    bool reserveChanged;
}

struct UAOutcome {
    bool success;
    bytes4 selector;
    uint256 returndataLength;
    uint256 returnWord;
    uint256 eventCount;
    bool reservesReadableAfter;
    bool reserveChanged;
}

interface IUAController {
    struct BondInfo {
        address manager;
        bytes32 bondID;
        address srTranche;
        address jrTranche;
    }

    function latestBondInfo() external view returns (BondInfo memory);
    function issuer() external view returns (address);
}

interface IUAIssuer {
    function activeBondIDs() external view returns (bytes32[] memory);
}

interface IUAManager {
    function tranches(bytes32 bondID) external view returns (address senior, address junior);
}

interface IUAPerp {
    function reserves() external view returns (UAReserveTokens memory);
}

interface IUAERC20 {
    function balanceOf(address account) external view returns (uint256);
}

struct UATrancheData {
    uint256 trancheSupply;
    uint256 trancheClaim;
    uint256 totalClaim;
    uint256 volatilityMultiplier;
    uint256 underlyingOpenPrice;
    bool isMature;
    uint64 secondsToMaturity;
    uint64 trancheRatio;
    uint64 valueRatio;
    bytes32 bondID;
    bool isSenior;
    address tranche;
    address counterpart;
    address manager;
}

contract UAForeignTranche {
    bytes32 public immutable bondID;
    bool public immutable isSenior;
    address public immutable manager;
    address public immutable counterpart;

    constructor(address manager_, bytes32 bondID_, bool isSenior_) {
        manager = manager_;
        bondID = bondID_;
        isSenior = isSenior_;
        counterpart = address(this);
    }

    function balanceOf(address) external pure returns (uint256) {
        return 0;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return true;
    }

    function data() external view returns (UATrancheData memory result) {
        result.bondID = bondID;
        result.isSenior = isSenior;
        result.tranche = address(this);
        result.counterpart = counterpart;
        result.manager = manager;
    }
}

contract PerpUnexpectedAssetTargetProbe is Test {
    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant BONDS_MANAGER = 0xe8c13955caED9c009fd2b335A10986407958fde3;
    address private constant PERP_SR = 0x4be28E7597A928835245a10E9161E0c44687b70b;
    address private constant PERP_JR = 0x8cd04668292dC32F519972495C179E4f02C0e8AB;
    address private constant PERP_SR_IMPLEMENTATION = 0x96fC14b136300f9136C0d589Ed7a787B66571574;
    address private constant PERP_JR_IMPLEMENTATION = 0x8e9ED1138060434E56A5f7965017391C93631529;
    address private constant RANDOM = address(0xCAFE);
    address private constant RECIPIENT = address(0xBEEF);

    bytes4 private constant UNAUTHORIZED_CALL = 0x7bf6a16f;
    bytes4 private constant UNEXPECTED_ASSET = 0x59102332;
    bytes4 private constant SAFE_ERC20_FAILED = 0x5274afe7;
    bytes4 private constant ERC20_INSUFFICIENT_BALANCE = 0xe450d38c;
    bytes4 private constant INVALID_BOND = 0x280a887c;
    bytes4 private constant ERROR_STRING = 0x08c379a0;

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), 54_990_962);
        assertEq(block.chainid, 8453);
        assertEq(PERP_SR.codehash, 0x8e01b75f6fea2f350c20251d68f1da319eb892dc96fcacdcc9c7700af40e82a0);
        assertEq(PERP_JR.codehash, 0x3c1c15d9fd1529b7c8045877a581eb564b0797bb1d2e21453c140b0338f023b0);
        assertEq(
            PERP_SR_IMPLEMENTATION.codehash,
            0x1d57fb7d55c334bb60b1a6cf666790a5e3e95d24ea6044a1a70a5e5762ce1a53
        );
        assertEq(
            PERP_JR_IMPLEMENTATION.codehash,
            0xa34e6fcb0bf4e6b4ad9978a870df69fd9adb607f572e2cfad291c12c093d0ebb
        );
    }

    function testObserveRegisterTrancheInvalidAssetMatrix() public {
        address[2] memory perps = [PERP_SR, PERP_JR];
        for (uint256 i; i < perps.length; ++i) {
            _observeFailure(
                _label(i, "register_random_caller_zero"),
                perps[i],
                RANDOM,
                abi.encodeWithSignature("registerTranche(address)", address(0))
            );
            _observeFailure(
                _label(i, "register_zero"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", address(0))
            );
            _observeFailure(
                _label(i, "register_cbBTC"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", CBBTC)
            );
            _observeFailure(
                _label(i, "register_perp"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", i == 0 ? PERP_JR : PERP_SR)
            );
            _observeFailure(
                _label(i, "register_eoa"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", RANDOM)
            );

            address canonicalUnregistered = _canonicalUnregistered(perps[i]);
            _observe(
                _label(i, "register_canonical_unregistered"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", canonicalUnregistered)
            );
        }
    }

    function testObserveTransferReservesInvalidAssetMatrix() public {
        address[2] memory perps = [PERP_SR, PERP_JR];
        for (uint256 i; i < perps.length; ++i) {
            _observeFailure(_label(i, "transfer_random_caller"), perps[i], RANDOM, _transferCall(address(0), 0, 0));
            _observeFailure(
                _label(i, "transfer_zero_asset_zero_amount"), perps[i], CONTROLLER, _transferCall(address(0), 0, 0)
            );
            _observeFailure(
                _label(i, "transfer_cbBTC_as_tranche_zero_amount"), perps[i], CONTROLLER, _transferCall(CBBTC, 0, 0)
            );
            _observeFailure(
                _label(i, "transfer_eoa_positive_amount"), perps[i], CONTROLLER, _transferCall(RANDOM, 1, 0)
            );
            _observeFailure(
                _label(i, "transfer_canonical_unregistered_zero_amount"),
                perps[i],
                CONTROLLER,
                _transferCall(_canonicalUnregistered(perps[i]), 0, 0)
            );
            _observeFailure(
                _label(i, "transfer_canonical_unregistered_positive_amount"),
                perps[i],
                CONTROLLER,
                _transferCall(_canonicalUnregistered(perps[i]), 1, 0)
            );
            _observeFailure(
                _label(i, "transfer_cbBTC_as_tranche_positive_amount"), perps[i], CONTROLLER, _transferCall(CBBTC, 1, 0)
            );
        }

        _observeFailure(
            "jr_transfer_underlying_then_invalid_tranche", PERP_JR, CONTROLLER, _transferCall(address(0), 0, 1)
        );
    }

    function testObserveHandleTransferInInvalidAssetMatrix() public {
        address[2] memory perps = [PERP_SR, PERP_JR];
        for (uint256 i; i < perps.length; ++i) {
            _observeFailure(_label(i, "handle_in_random_caller"), perps[i], RANDOM, _handleInCall(address(0), 0, 0));
            _observeFailure(
                _label(i, "handle_in_zero_asset_zero_amount"), perps[i], CONTROLLER, _handleInCall(address(0), 0, 0)
            );
            _observeFailure(_label(i, "handle_in_cbBTC_as_tranche"), perps[i], CONTROLLER, _handleInCall(CBBTC, 1, 0));
            _observeFailure(_label(i, "handle_in_eoa"), perps[i], CONTROLLER, _handleInCall(RANDOM, 1, 0));
            _observe(
                _label(i, "handle_in_canonical_unregistered_zero_amount"),
                perps[i],
                CONTROLLER,
                _handleInCall(_canonicalUnregistered(perps[i]), 0, 0)
            );
        }
    }

    function testObserveJuniorBondDepositInvalidAssetMatrix() public {
        IUAController.BondInfo memory latest = IUAController(CONTROLLER).latestBondInfo();
        UABondDeposit[] memory empty = new UABondDeposit[](0);
        UABondDeposit[] memory one = new UABondDeposit[](1);

        _observe(
            "jr_deposit_empty_wrong_manager",
            PERP_JR,
            CONTROLLER,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", address(0x1234), empty)
        );

        one[0] = UABondDeposit(latest.bondID, 0);
        _observeFailure(
            "jr_deposit_random_caller_wrong_manager",
            PERP_JR,
            RANDOM,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", address(0x1234), one)
        );
        _observeFailure(
            "jr_deposit_latest_wrong_manager",
            PERP_JR,
            CONTROLLER,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", address(0x1234), one)
        );

        one[0] = UABondDeposit(bytes32(0), 0);
        _observeFailure(
            "jr_deposit_zero_bond_valid_manager",
            PERP_JR,
            CONTROLLER,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", BONDS_MANAGER, one)
        );
    }

    function testObserveRecoverReachableAndPermissionBoundaries() public {
        _observeFailure("sr_recover_random", PERP_SR, RANDOM, abi.encodeWithSignature("recover()"));
        _observeFailure("jr_recover_random", PERP_JR, RANDOM, abi.encodeWithSignature("recover()"));
        _observe("sr_recover_controller", PERP_SR, CONTROLLER, abi.encodeWithSignature("recover()"));
        _observe("jr_recover_controller", PERP_JR, CONTROLLER, abi.encodeWithSignature("recover()"));
    }

    function testObserveSyntheticForeignTrancheFailureSurface() public {
        UAForeignTranche foreignManager = new UAForeignTranche(address(0xD00D), bytes32(uint256(123)), true);
        UAForeignTranche invalidBond = new UAForeignTranche(BONDS_MANAGER, bytes32(uint256(456)), true);
        address[2] memory perps = [PERP_SR, PERP_JR];

        for (uint256 i; i < perps.length; ++i) {
            _observeFailure(
                _label(i, "handle_in_foreign_manager"),
                perps[i],
                CONTROLLER,
                _handleInCall(address(foreignManager), 0, 0)
            );
            _observeFailure(
                _label(i, "handle_in_invalid_bond"), perps[i], CONTROLLER, _handleInCall(address(invalidBond), 0, 0)
            );

            uint256 snapshot = vm.snapshotState();
            vm.prank(CONTROLLER);
            (bool registered, bytes memory registerReturndata) =
                perps[i].call(abi.encodeWithSignature("registerTranche(address)", address(foreignManager)));
            assertTrue(registered);
            assertEq(abi.decode(registerReturndata, (bool)), true);
            _observe(
                _label(i, "recover_after_foreign_registration"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("recover()")
            );
            require(vm.revertToState(snapshot), "foreign register snapshot restore failed");

            snapshot = vm.snapshotState();
            vm.prank(CONTROLLER);
            (registered, registerReturndata) =
                perps[i].call(abi.encodeWithSignature("registerTranche(address)", address(invalidBond)));
            assertTrue(registered);
            assertEq(abi.decode(registerReturndata, (bool)), true);
            _observe(
                _label(i, "recover_after_invalid_bond_registration"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("recover()")
            );
            require(vm.revertToState(snapshot), "invalid bond register snapshot restore failed");
        }
    }

    function testExactRegisterTrancheFailureSurface() public {
        address[2] memory perps = [PERP_SR, PERP_JR];
        for (uint256 i; i < perps.length; ++i) {
            _expect(
                _label(i, "exact_register_auth"),
                perps[i],
                RANDOM,
                abi.encodeWithSignature("registerTranche(address)", address(0)),
                UAExpected(false, UNAUTHORIZED_CALL, 4, 0, 0, true, false)
            );
            _expect(
                _label(i, "exact_register_zero"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", address(0)),
                UAExpected(true, bytes4(0), 32, 1, 0, false, true)
            );
            _expect(
                _label(i, "exact_register_underlying"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", CBBTC),
                UAExpected(true, bytes4(0), 32, 1, 0, true, true)
            );
            _expect(
                _label(i, "exact_register_eoa"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", RANDOM),
                UAExpected(true, bytes4(0), 32, 1, 0, false, true)
            );
            _expect(
                _label(i, "exact_register_canonical"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("registerTranche(address)", _canonicalUnregistered(perps[i])),
                UAExpected(true, bytes4(0), 32, 1, 0, true, true)
            );
        }
    }

    function testExactTransferReservesFailureSurface() public {
        address canonicalSr = _canonicalUnregistered(PERP_SR);
        address canonicalJr = _canonicalUnregistered(PERP_JR);

        _expect(
            "exact_transfer_auth",
            PERP_SR,
            RANDOM,
            _transferCall(address(0), 0, 0),
            UAExpected(false, UNAUTHORIZED_CALL, 4, 0, 0, true, false)
        );
        _expect(
            "exact_transfer_zero",
            PERP_SR,
            CONTROLLER,
            _transferCall(address(0), 0, 0),
            UAExpected(false, SAFE_ERC20_FAILED, 36, 0, 0, true, false)
        );
        _expect(
            "exact_transfer_eoa",
            PERP_SR,
            CONTROLLER,
            _transferCall(RANDOM, 1, 0),
            UAExpected(false, SAFE_ERC20_FAILED, 36, 0, 0, true, false)
        );
        _expect(
            "exact_transfer_sr_underlying_alias_zero",
            PERP_SR,
            CONTROLLER,
            _transferCall(CBBTC, 0, 0),
            UAExpected(true, bytes4(0), 0, 0, 2, true, false)
        );
        _expect(
            "exact_transfer_jr_underlying_alias_zero",
            PERP_JR,
            CONTROLLER,
            _transferCall(CBBTC, 0, 0),
            UAExpected(true, bytes4(0), 0, 0, 2, true, true)
        );
        _expect(
            "exact_transfer_sr_canonical_zero",
            PERP_SR,
            CONTROLLER,
            _transferCall(canonicalSr, 0, 0),
            UAExpected(true, bytes4(0), 0, 0, 2, true, false)
        );
        _expect(
            "exact_transfer_jr_canonical_zero",
            PERP_JR,
            CONTROLLER,
            _transferCall(canonicalJr, 0, 0),
            UAExpected(true, bytes4(0), 0, 0, 2, true, false)
        );
        _expect(
            "exact_transfer_unfunded_canonical",
            PERP_SR,
            CONTROLLER,
            _transferCall(canonicalSr, 1, 0),
            UAExpected(false, ERC20_INSUFFICIENT_BALANCE, 100, 0, 0, true, false)
        );
        _expect(
            "exact_transfer_sr_underlying_alias_positive",
            PERP_SR,
            CONTROLLER,
            _transferCall(CBBTC, 1, 0),
            UAExpected(false, ERROR_STRING, 132, 0, 0, true, false)
        );
        _expect(
            "exact_transfer_jr_underlying_alias_positive",
            PERP_JR,
            CONTROLLER,
            _transferCall(CBBTC, 1, 0),
            UAExpected(true, bytes4(0), 0, 0, 2, true, true)
        );
        _expect(
            "exact_transfer_underlying_then_invalid",
            PERP_JR,
            CONTROLLER,
            _transferCall(address(0), 0, 1),
            UAExpected(false, SAFE_ERC20_FAILED, 36, 0, 2, true, false)
        );
    }

    function testExactHandleAndRecoverFailureSurface() public {
        UAForeignTranche foreignManager = new UAForeignTranche(address(0xD00D), bytes32(uint256(123)), true);
        UAForeignTranche invalidBond = new UAForeignTranche(BONDS_MANAGER, bytes32(uint256(456)), true);
        address[2] memory perps = [PERP_SR, PERP_JR];

        for (uint256 i; i < perps.length; ++i) {
            _expect(
                _label(i, "exact_handle_auth"),
                perps[i],
                RANDOM,
                _handleInCall(address(0), 0, 0),
                UAExpected(false, UNAUTHORIZED_CALL, 4, 0, 0, true, false)
            );
            _expect(
                _label(i, "exact_handle_zero"),
                perps[i],
                CONTROLLER,
                _handleInCall(address(0), 0, 0),
                UAExpected(false, bytes4(0), 0, 0, 0, true, false)
            );
            _expect(
                _label(i, "exact_handle_foreign_manager"),
                perps[i],
                CONTROLLER,
                _handleInCall(address(foreignManager), 0, 0),
                UAExpected(false, bytes4(0), 0, 0, 0, true, false)
            );
            _expect(
                _label(i, "exact_handle_invalid_bond"),
                perps[i],
                CONTROLLER,
                _handleInCall(address(invalidBond), 0, 0),
                UAExpected(false, UNEXPECTED_ASSET, 4, 0, 0, true, false)
            );
            _expect(
                _label(i, "exact_handle_canonical_zero"),
                perps[i],
                CONTROLLER,
                _handleInCall(_canonicalUnregistered(perps[i]), 0, 0),
                UAExpected(true, bytes4(0), 0, 0, 2, true, false)
            );
            _expect(
                _label(i, "exact_recover_auth"),
                perps[i],
                RANDOM,
                abi.encodeWithSignature("recover()"),
                UAExpected(false, UNAUTHORIZED_CALL, 4, 0, 0, true, false)
            );
            _expect(
                _label(i, "exact_recover_natural"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("recover()"),
                UAExpected(true, bytes4(0), 32, 0, 6, true, false)
            );

            uint256 snapshot = vm.snapshotState();
            vm.prank(CONTROLLER);
            assertTrue(
                abi.decode(
                    _successfulCall(
                        perps[i], abi.encodeWithSignature("registerTranche(address)", address(foreignManager))
                    ),
                    (bool)
                )
            );
            _expect(
                _label(i, "exact_recover_foreign_manager"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("recover()"),
                UAExpected(false, bytes4(0), 0, 0, 6, true, false)
            );
            require(vm.revertToState(snapshot), "foreign-manager exact snapshot restore failed");

            snapshot = vm.snapshotState();
            vm.prank(CONTROLLER);
            assertTrue(
                abi.decode(
                    _successfulCall(
                        perps[i], abi.encodeWithSignature("registerTranche(address)", address(invalidBond))
                    ),
                    (bool)
                )
            );
            _expect(
                _label(i, "exact_recover_invalid_bond"),
                perps[i],
                CONTROLLER,
                abi.encodeWithSignature("recover()"),
                UAExpected(false, UNEXPECTED_ASSET, 4, 0, 6, true, false)
            );
            require(vm.revertToState(snapshot), "invalid-bond exact snapshot restore failed");
        }
    }

    function testExactJuniorBondDepositFailureSurface() public {
        IUAController.BondInfo memory latest = IUAController(CONTROLLER).latestBondInfo();
        UABondDeposit[] memory empty = new UABondDeposit[](0);
        UABondDeposit[] memory one = new UABondDeposit[](1);

        _expect(
            "exact_jr_deposit_empty_wrong_manager",
            PERP_JR,
            CONTROLLER,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", address(0x1234), empty),
            UAExpected(true, bytes4(0), 0, 0, 1, true, false)
        );
        one[0] = UABondDeposit(latest.bondID, 0);
        _expect(
            "exact_jr_deposit_auth",
            PERP_JR,
            RANDOM,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", address(0x1234), one),
            UAExpected(false, UNAUTHORIZED_CALL, 4, 0, 0, true, false)
        );
        _expect(
            "exact_jr_deposit_wrong_manager",
            PERP_JR,
            CONTROLLER,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", address(0x1234), one),
            UAExpected(false, bytes4(0), 0, 0, 0, true, false)
        );
        one[0] = UABondDeposit(bytes32(0), 0);
        _expect(
            "exact_jr_deposit_invalid_bond",
            PERP_JR,
            CONTROLLER,
            abi.encodeWithSignature("bondDepositsForRollover(address,(bytes32,uint256)[])", BONDS_MANAGER, one),
            UAExpected(false, INVALID_BOND, 4, 0, 0, true, false)
        );
    }

    function testExactJrUnderlyingAliasIsAutoRegisteredByTransfer() public {
        UAReserveTokens memory beforeState = IUAPerp(PERP_JR).reserves();
        vm.prank(CONTROLLER);
        (bool success,) = PERP_JR.call(_transferCall(CBBTC, 0, 0));
        assertTrue(success);
        UAReserveTokens memory afterState = IUAPerp(PERP_JR).reserves();

        assertEq(afterState.underlyingBal, beforeState.underlyingBal);
        assertEq(afterState.trancheTokens.length, beforeState.trancheTokens.length + 1);
        for (uint256 i; i < beforeState.trancheTokens.length; ++i) {
            assertEq(afterState.trancheTokens[i].token, beforeState.trancheTokens[i].token);
            assertEq(afterState.trancheTokens[i].amount, beforeState.trancheTokens[i].amount);
        }
        UATokenAmount memory appended = afterState.trancheTokens[afterState.trancheTokens.length - 1];
        assertEq(appended.token, CBBTC);
        assertEq(appended.amount, beforeState.underlyingBal);
    }

    function _expect(
        string memory label,
        address perp,
        address caller,
        bytes memory callData,
        UAExpected memory expected
    ) private {
        UAOutcome memory outcome = _capture(label, perp, caller, callData);
        assertEq(outcome.success, expected.success, string.concat(label, ": success"));
        assertEq(outcome.selector, expected.selector, string.concat(label, ": selector"));
        assertEq(outcome.returndataLength, expected.returndataLength, string.concat(label, ": returndata length"));
        if (expected.returndataLength == 32) {
            assertEq(outcome.returnWord, expected.returnWord, string.concat(label, ": return word"));
        }
        assertEq(outcome.eventCount, expected.eventCount, string.concat(label, ": event count"));
        assertEq(
            outcome.reservesReadableAfter, expected.reservesReadableAfter, string.concat(label, ": reserves readable")
        );
        assertEq(outcome.reserveChanged, expected.reserveChanged, string.concat(label, ": reserve change"));
    }

    function _capture(string memory label, address perp, address caller, bytes memory callData)
        private
        returns (UAOutcome memory outcome)
    {
        uint256 snapshot = vm.snapshotState();
        (bool reservesReadableBefore, bytes32 reservesBefore) = _reserveFingerprintTry(perp);
        assertTrue(reservesReadableBefore);
        uint256 perpUnderlyingBefore = IUAERC20(CBBTC).balanceOf(perp);
        uint256 recipientUnderlyingBefore = IUAERC20(CBBTC).balanceOf(RECIPIENT);
        vm.recordLogs();
        vm.prank(caller);
        (bool success, bytes memory returndata) = perp.call(callData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool reservesReadableAfter, bytes32 reservesAfter) = _reserveFingerprintTry(perp);
        uint256 perpUnderlyingAfter = IUAERC20(CBBTC).balanceOf(perp);
        uint256 recipientUnderlyingAfter = IUAERC20(CBBTC).balanceOf(RECIPIENT);

        outcome = UAOutcome({
            success: success,
            selector: _selector(returndata),
            returndataLength: returndata.length,
            returnWord: _returnWord(returndata),
            eventCount: logs.length,
            reservesReadableAfter: reservesReadableAfter,
            reserveChanged: !reservesReadableAfter || reservesAfter != reservesBefore
        });
        console2.log(
            string.concat(
                "EXACT:{\"case\":\"",
                label,
                "\",\"success\":",
                vm.toString(success),
                ",\"selector\":\"",
                vm.toString(outcome.selector),
                "\",\"returndataLength\":",
                vm.toString(outcome.returndataLength),
                ",\"eventCount\":",
                vm.toString(outcome.eventCount),
                ",\"reservesReadableAfter\":",
                vm.toString(reservesReadableAfter),
                ",\"reserveChanged\":",
                vm.toString(outcome.reserveChanged),
                "}"
            )
        );
        if (!success) {
            assertTrue(reservesReadableAfter);
            assertEq(reservesAfter, reservesBefore);
            assertEq(perpUnderlyingAfter, perpUnderlyingBefore);
            assertEq(recipientUnderlyingAfter, recipientUnderlyingBefore);
        }
        require(vm.revertToState(snapshot), "exact snapshot restore failed");
    }

    function _successfulCall(address target, bytes memory callData) private returns (bytes memory returndata) {
        bool success;
        (success, returndata) = target.call(callData);
        assertTrue(success);
    }

    function _observeFailure(string memory label, address perp, address caller, bytes memory callData) private {
        uint256 snapshot = vm.snapshotState();
        (bool reservesReadableBefore, bytes32 reservesBefore) = _reserveFingerprintTry(perp);
        assertTrue(reservesReadableBefore);
        uint256 perpUnderlyingBefore = IUAERC20(CBBTC).balanceOf(perp);
        uint256 recipientUnderlyingBefore = IUAERC20(CBBTC).balanceOf(RECIPIENT);
        vm.recordLogs();
        vm.prank(caller);
        (bool success, bytes memory returndata) = perp.call(callData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool reservesReadableAfter, bytes32 reservesAfter) = _reserveFingerprintTry(perp);
        uint256 perpUnderlyingAfter = IUAERC20(CBBTC).balanceOf(perp);
        uint256 recipientUnderlyingAfter = IUAERC20(CBBTC).balanceOf(RECIPIENT);

        console2.log(
            string.concat(
                "OBS:{\"case\":\"",
                label,
                "\",\"success\":",
                vm.toString(success),
                ",\"selector\":\"",
                vm.toString(_selector(returndata)),
                "\",\"returndataLength\":",
                vm.toString(returndata.length),
                ",\"returnWord\":",
                vm.toString(_returnWord(returndata)),
                ",\"eventCount\":",
                vm.toString(logs.length),
                ",\"reservesReadableAfter\":",
                vm.toString(reservesReadableAfter),
                ",\"reserveChanged\":",
                vm.toString(!reservesReadableAfter || reservesAfter != reservesBefore),
                "}"
            )
        );
        if (!success) {
            assertTrue(reservesReadableAfter);
            assertEq(reservesAfter, reservesBefore);
            assertEq(perpUnderlyingAfter, perpUnderlyingBefore);
            assertEq(recipientUnderlyingAfter, recipientUnderlyingBefore);
        }
        require(vm.revertToState(snapshot), "failure snapshot restore failed");
    }

    function _observe(string memory label, address perp, address caller, bytes memory callData) private {
        uint256 snapshot = vm.snapshotState();
        bytes32 reservesBefore = _reserveFingerprint(perp);
        vm.recordLogs();
        vm.prank(caller);
        (bool success, bytes memory returndata) = perp.call(callData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 reservesAfter = _reserveFingerprint(perp);
        console2.log(
            string.concat(
                "OBS:{\"case\":\"",
                label,
                "\",\"success\":",
                vm.toString(success),
                ",\"selector\":\"",
                vm.toString(_selector(returndata)),
                "\",\"returndataLength\":",
                vm.toString(returndata.length),
                ",\"returnWord\":",
                vm.toString(_returnWord(returndata)),
                ",\"eventCount\":",
                vm.toString(logs.length),
                ",\"reserveChanged\":",
                vm.toString(reservesAfter != reservesBefore),
                "}"
            )
        );
        require(vm.revertToState(snapshot), "observation snapshot restore failed");
    }

    function _transferCall(address token, uint256 amount, uint256 underlyingAmount)
        private
        pure
        returns (bytes memory)
    {
        UATokenAmount[] memory tokens = new UATokenAmount[](1);
        tokens[0] = UATokenAmount(token, amount);
        return abi.encodeWithSignature(
            "transferReservesTo(address,(uint256,(address,uint256)[]))",
            RECIPIENT,
            UAReserveAmounts(underlyingAmount, tokens)
        );
    }

    function _handleInCall(address token, uint256 amount, uint256 underlyingAmount)
        private
        pure
        returns (bytes memory)
    {
        UATokenAmount[] memory tokens = new UATokenAmount[](1);
        tokens[0] = UATokenAmount(token, amount);
        return abi.encodeWithSignature(
            "handleTransferReservesIn((uint256,(address,uint256)[]))", UAReserveAmounts(underlyingAmount, tokens)
        );
    }

    function _canonicalUnregistered(address perp) private view returns (address token) {
        bytes32[] memory bondIDs = IUAIssuer(IUAController(CONTROLLER).issuer()).activeBondIDs();
        UAReserveTokens memory reserve = IUAPerp(perp).reserves();
        for (uint256 i; i < bondIDs.length; ++i) {
            (address senior, address junior) = IUAManager(BONDS_MANAGER).tranches(bondIDs[i]);
            if (!_contains(reserve, senior)) return senior;
            if (!_contains(reserve, junior)) return junior;
        }
        revert("no canonical unregistered target tranche");
    }

    function _contains(UAReserveTokens memory reserve, address token) private pure returns (bool) {
        for (uint256 i; i < reserve.trancheTokens.length; ++i) {
            if (reserve.trancheTokens[i].token == token) return true;
        }
        return false;
    }

    function _reserveFingerprint(address perp) private view returns (bytes32) {
        return keccak256(abi.encode(IUAPerp(perp).reserves()));
    }

    function _reserveFingerprintTry(address perp) private view returns (bool success, bytes32 fingerprint) {
        bytes memory returndata;
        (success, returndata) = perp.staticcall(abi.encodeWithSignature("reserves()"));
        if (success) fingerprint = keccak256(returndata);
    }

    function _label(uint256 index, string memory suffix) private pure returns (string memory) {
        return string.concat(index == 0 ? "sr_" : "jr_", suffix);
    }

    function _selector(bytes memory data) private pure returns (bytes4 selector) {
        if (data.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            selector := mload(add(data, 0x20))
        }
    }

    function _returnWord(bytes memory data) private pure returns (uint256 value) {
        if (data.length < 32) return 0;
        assembly ("memory-safe") {
            value := mload(add(data, 0x20))
        }
    }
}
