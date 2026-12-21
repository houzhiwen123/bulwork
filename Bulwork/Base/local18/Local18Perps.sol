// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPerpToken} from "../src/interfaces/IPerpToken.sol";
import {IBondsManager} from "../src/interfaces/IBondsManager.sol";
import {ITranche} from "../src/interfaces/ITranche.sol";
import {PerpToken} from "../src/perp/PerpToken.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";
import {OnlyLocal18} from "./Local18Admin.sol";

/// @dev Used by both sides of the isolated local deployment. Balance synchronization
/// and registration are distinct operations, including when sending the entire balance.
contract Local18Perp is OnlyLocal18, PerpToken {
    using SafeERC20 for IERC20;
    error UnexpectedAsset();

    constructor(address asset, address manager, bool junior, address admin)
        PerpToken(
            junior ? "Clean-room cbBTC Junior" : "Clean-room cbBTC Senior",
            junior ? "cr-cbBTC-JR" : "cr-cbBTC-SR",
            asset,
            manager,
            address(0),
            junior,
            admin
        )
    {}

    function registerTranche(address token) external override onlyController returns (bool) {
        return _record(token);
    }

    function _record(address token) private returns (bool) {
        if (_trancheIndexPlusOne[token] != 0) return false;
        if (_trancheTokens.length >= this.maxTrancheCount()) revert ReserveOverflow();
        _trancheTokens.push(token);
        _trancheIndexPlusOne[token] = _trancheTokens.length;
        return true;
    }

    function _logAmount(address token) private returns (uint256 balance) {
        balance = IERC20(token).balanceOf(address(this));
        emit ReserveSynced(token, balance);
    }

    function _synchronize(address token) private {
        if (_logAmount(token) == 0) _removeTranche(token);
        else _record(token);
    }

    function transferReservesTo(address to, PerpBalancer.ReserveAmounts calldata amounts)
        external
        override
        onlyController
    {
        if (amounts.underlyingAmt != 0) {
            IERC20(underlying).safeTransfer(to, amounts.underlyingAmt);
            _logAmount(underlying);
        }
        uint8 count = uint8(amounts.trancheAmts.length);
        for (uint256 i; i < count; ++i) {
            PerpBalancer.TokenAmount calldata row = amounts.trancheAmts[i];
            IERC20(row.token).safeTransfer(to, row.amount);
            _synchronize(row.token);
        }
    }

    function _settlePair(address token) private returns (bool) {
        ITranche note = ITranche(token);
        IBondsManager issuerManager = IBondsManager(note.manager());
        bytes32 id = note.bondID();
        (address sr, address jr) = issuerManager.tranches(id);
        if (token != sr && token != jr) revert UnexpectedAsset();
        uint256 senior = IERC20(sr).balanceOf(address(this));
        uint256 junior = IERC20(jr).balanceOf(address(this));
        (uint256 paid, IBondsManager.TokenAmount memory a, IBondsManager.TokenAmount memory b) =
            issuerManager.redeem(id, senior, junior);
        _synchronize(a.token);
        _synchronize(b.token);
        return paid != 0;
    }

    function handleTransferReservesIn(PerpBalancer.ReserveAmounts calldata amounts) external override onlyController {
        bool changed = amounts.underlyingAmt != 0;
        uint8 count = uint8(amounts.trancheAmts.length);
        for (uint256 i; i < count; ++i) {
            if (_settlePair(amounts.trancheAmts[i].token)) changed = true;
        }
        if (changed) _logAmount(underlying);
    }

    function recover() external override onlyController returns (bool changed) {
        address[] memory snapshot = _trancheTokens;
        for (uint256 i; i < snapshot.length; ++i) {
            if (_settlePair(snapshot[i])) changed = true;
        }
        if (changed) _logAmount(underlying);
    }

    function bondDepositsForRollover(address manager, IPerpToken.BondDeposit[] calldata deposits)
        external
        override
        onlyController
    {
        if (!isJunior) {
            assembly ("memory-safe") { revert(0, 0) }
        }
        for (uint256 i; i < deposits.length; ++i) {
            IPerpToken.BondDeposit calldata item = deposits[i];
            (IBondsManager.TokenAmount memory a, IBondsManager.TokenAmount memory b) =
                IBondsManager(manager).deposit(item.bondID, item.underlyingAmt);
            _synchronize(a.token);
            _synchronize(b.token);
        }
        _logAmount(underlying);
    }
}

contract Local18Junior is Local18Perp {
    using SafeERC20 for IERC20;
    constructor(address asset, address manager, address admin) Local18Perp(asset, manager, true, admin) {}

    function primeApproval(address spender) external onlyController {
        IERC20(underlying).forceApprove(spender, type(uint256).max);
    }

    function revokeApproval(address spender) external onlyController {
        IERC20(underlying).forceApprove(spender, 0);
    }
}
