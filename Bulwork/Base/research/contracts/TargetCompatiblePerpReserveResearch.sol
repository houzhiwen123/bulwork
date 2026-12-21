// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IBondsManager} from "../../src/interfaces/IBondsManager.sol";
import {IPerpToken} from "../../src/interfaces/IPerpToken.sol";
import {ITranche} from "../../src/interfaces/ITranche.sol";
import {PerpBalancer} from "../../src/policy/PerpBalancer.sol";

/// @notice Research-only reproduction of the target Perp reserve-management surface.
/// @dev This intentionally permits target-observed poisoned reserve rows and untrusted managers.
///      It MUST NOT be used by product deployment scripts or replace src/perp/PerpToken.sol.
contract TargetCompatiblePerpReserveResearch is ERC20 {
    using SafeERC20 for IERC20;

    error UnauthorizedCall();
    error ReserveOverflow();

    event ReserveSynced(address token, uint256 balance);

    uint256 private constant MAX_TRANCHES = 50;

    string public constant DEPLOYMENT_CLASS = "RESEARCH_ONLY_TARGET_COMPATIBILITY";

    address public immutable underlying;
    address public immutable bondsManager;
    address public immutable controller;
    bool public immutable isJunior;

    address[] private _trancheTokens;
    mapping(address => uint256) private _trancheIndexPlusOne;

    modifier onlyController() {
        if (msg.sender != controller) revert UnauthorizedCall();
        _;
    }

    constructor(
        string memory name_,
        string memory symbol_,
        address underlying_,
        address bondsManager_,
        address controller_,
        bool isJunior_
    ) ERC20(name_, symbol_) {
        underlying = underlying_;
        bondsManager = bondsManager_;
        controller = controller_;
        isJunior = isJunior_;
    }

    function decimals() public pure override returns (uint8) {
        return 8;
    }

    function maxTrancheCount() external pure returns (uint8) {
        return uint8(MAX_TRANCHES);
    }

    function trancheTokens() external view returns (address[] memory) {
        return _trancheTokens;
    }

    function registerTranche(address tranche) external onlyController returns (bool registered) {
        registered = _registerRaw(tranche);
    }

    function transferReservesTo(address to, PerpBalancer.ReserveAmounts calldata amounts) external onlyController {
        if (amounts.underlyingAmt != 0) {
            IERC20(underlying).safeTransfer(to, amounts.underlyingAmt);
            emit ReserveSynced(underlying, IERC20(underlying).balanceOf(address(this)));
        }

        for (uint256 i; i < amounts.trancheAmts.length; ++i) {
            PerpBalancer.TokenAmount calldata item = amounts.trancheAmts[i];
            _registerRaw(item.token);
            IERC20(item.token).safeTransfer(to, item.amount);
            uint256 balance = IERC20(item.token).balanceOf(address(this));
            emit ReserveSynced(item.token, balance);
            if (balance == 0) _removeTranche(item.token);
        }
    }

    function handleTransferReservesIn(PerpBalancer.ReserveAmounts calldata amounts) external onlyController {
        bool recovered;
        for (uint256 i; i < amounts.trancheAmts.length; ++i) {
            address tranche = amounts.trancheAmts[i].token;
            _registerRaw(tranche);
            if (_recoverReportedPair(tranche, true, false)) recovered = true;
        }
        if (amounts.underlyingAmt != 0 || recovered) {
            emit ReserveSynced(underlying, IERC20(underlying).balanceOf(address(this)));
        }
    }

    function recover() external onlyController returns (bool recovered) {
        address[] memory tokens = _trancheTokens;
        for (uint256 i; i < tokens.length; ++i) {
            if (_recoverReportedPair(tokens[i], true, false)) recovered = true;
        }
        if (recovered) emit ReserveSynced(underlying, IERC20(underlying).balanceOf(address(this)));
    }

    function bondDepositsForRollover(address manager, IPerpToken.BondDeposit[] calldata deposits)
        external
        onlyController
    {
        if (!isJunior) {
            assembly ("memory-safe") {
                revert(0, 0)
            }
        }

        for (uint256 i; i < deposits.length; ++i) {
            IPerpToken.BondDeposit calldata item = deposits[i];
            (IBondsManager.TokenAmount memory senior, IBondsManager.TokenAmount memory junior) =
                IBondsManager(manager).deposit(item.bondID, item.underlyingAmt);
            if (senior.amount != 0) _registerRaw(senior.token);
            if (junior.amount != 0) _registerRaw(junior.token);
            emit ReserveSynced(senior.token, IERC20(senior.token).balanceOf(address(this)));
            emit ReserveSynced(junior.token, IERC20(junior.token).balanceOf(address(this)));
        }

        emit ReserveSynced(underlying, IERC20(underlying).balanceOf(address(this)));
    }

    function reserves() external view returns (IPerpToken.ReserveTokens memory result) {
        result.underlyingBal = IERC20(underlying).balanceOf(address(this));
        result.trancheTokens = new PerpBalancer.TokenAmount[](_trancheTokens.length);
        for (uint256 i; i < _trancheTokens.length; ++i) {
            address token = _trancheTokens[i];
            result.trancheTokens[i] = PerpBalancer.TokenAmount(token, IERC20(token).balanceOf(address(this)));
        }
    }

    function _registerRaw(address tranche) private returns (bool registered) {
        if (_trancheIndexPlusOne[tranche] != 0) return false;
        if (_trancheTokens.length >= MAX_TRANCHES) revert ReserveOverflow();
        _trancheTokens.push(tranche);
        _trancheIndexPlusOne[tranche] = _trancheTokens.length;
        return true;
    }

    function _recoverReportedPair(address tranche, bool emitPairBalances, bool emitUnderlyingBalance)
        private
        returns (bool recovered)
    {
        IBondsManager.TrancheData memory data = ITranche(tranche).data();
        address senior = data.isSenior ? tranche : data.counterpart;
        address junior = data.isSenior ? data.counterpart : tranche;

        uint256 seniorBalance = IERC20(senior).balanceOf(address(this));
        uint256 juniorBalance = IERC20(junior).balanceOf(address(this));
        (uint256 underlyingReturned,,) = IBondsManager(data.manager).redeem(data.bondID, seniorBalance, juniorBalance);

        seniorBalance = IERC20(senior).balanceOf(address(this));
        juniorBalance = IERC20(junior).balanceOf(address(this));
        if (emitPairBalances) {
            emit ReserveSynced(senior, seniorBalance);
            emit ReserveSynced(junior, juniorBalance);
        }
        if (underlyingReturned != 0) {
            if (emitUnderlyingBalance) emit ReserveSynced(underlying, IERC20(underlying).balanceOf(address(this)));
            recovered = true;
        }
        if (seniorBalance == 0) _removeTranche(senior);
        if (juniorBalance == 0) _removeTranche(junior);
    }

    function _removeTranche(address tranche) private {
        uint256 indexPlusOne = _trancheIndexPlusOne[tranche];
        if (indexPlusOne == 0) return;

        uint256 index = indexPlusOne - 1;
        uint256 lastIndex = _trancheTokens.length - 1;
        if (index != lastIndex) {
            address last = _trancheTokens[lastIndex];
            _trancheTokens[index] = last;
            _trancheIndexPlusOne[last] = indexPlusOne;
        }
        _trancheTokens.pop();
        delete _trancheIndexPlusOne[tranche];
    }
}
