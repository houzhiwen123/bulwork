// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

struct Range {
    uint256 lower;
    uint256 upper;
}

struct DRSlippage {
    Range subDR;
    Range vmDR;
}

struct FeePerc {
    uint256 totalFeePerc;
    uint256 protocolFeePerc;
}

struct TokenAmount {
    address token;
    uint256 amount;
}

struct ReserveAmounts {
    uint256 underlyingAmt;
    TokenAmount[] trancheAmts;
}

struct BondInfo {
    address manager;
    bytes32 bondID;
    address srTranche;
    address jrTranche;
}

interface IRouterController {
    function underlying() external view returns (address);
    function perpSr() external view returns (address);
    function perpJr() external view returns (address);
    function systemDeviations() external view returns (uint256 subDR, uint256 vmDR);
    function latestBondInfo() external view returns (BondInfo memory);
    function upkeep() external;

    function flashMint2(uint256, uint256, uint256, uint256)
        external
        returns (uint256, uint256, FeePerc memory, FeePerc memory);
    function flashRedeem2(uint256, uint256, uint256) external returns (uint256, FeePerc memory, FeePerc memory);
    function mint2(TokenAmount calldata, TokenAmount calldata, uint256, uint256)
        external
        returns (uint256, uint256, FeePerc memory, FeePerc memory);
    function redeem2(uint256, uint256, uint256)
        external
        returns (ReserveAmounts memory, ReserveAmounts memory, FeePerc memory, FeePerc memory);
}

interface IRouterBondsManager {
    function deposit(bytes32 bondID, uint256 underlyingAmt)
        external
        returns (TokenAmount memory srTrAmt, TokenAmount memory jrTrAmt);
    function redeem(bytes32 bondID, uint256 srAmtAvail, uint256 jrAmtAvail)
        external
        returns (uint256 underlyingAmtReturned, TokenAmount memory srTrAmt, TokenAmount memory jrTrAmt);
    function tranches(bytes32 bondID) external view returns (address srTranche, address jrTranche);
}

interface IRouterTranche {
    function manager() external view returns (address);
    function bondID() external view returns (bytes32);
}

/// @notice Stateless user-facing composition layer for the Perp Controller and BondsManager.
/// @dev Behavior is derived from pinned target black-box call traces. The Router deliberately
///      performs the post-state DR check after returning assets; a failure still reverts the
///      complete transaction atomically.
contract Router is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error SlippageExceededLimit();
    error UnexpectedAsset();

    address public immutable marketController;

    constructor(address controller_) {
        if (controller_.code.length == 0) revert UnexpectedAsset();
        marketController = controller_;
    }

    modifier forMarket(address controller) {
        if (controller != marketController) revert UnexpectedAsset();
        _;
    }

    function flashMint2(
        address controller,
        uint256 underlyingAmtIntoPerpSr,
        uint256 underlyingAmtIntoPerpJr,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut,
        DRSlippage calldata drSlippage
    )
        external
        forMarket(controller)
        nonReentrant
        returns (uint256 perpSrAmt, uint256 perpJrAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc)
    {
        IRouterController c = IRouterController(controller);
        IERC20 underlyingToken = IERC20(c.underlying());
        uint256 underlyingAmt = underlyingAmtIntoPerpSr + underlyingAmtIntoPerpJr;
        underlyingToken.safeTransferFrom(msg.sender, address(this), underlyingAmt);
        underlyingToken.forceApprove(controller, underlyingAmt);

        (perpSrAmt, perpJrAmt, perpSrFeePerc, perpJrFeePerc) =
            c.flashMint2(underlyingAmtIntoPerpSr, underlyingAmtIntoPerpJr, minPerpSrAmtOut, minPerpJrAmtOut);
        underlyingToken.forceApprove(controller, 0);
        _transferToken(c.perpSr(), msg.sender, perpSrAmt);
        _transferToken(c.perpJr(), msg.sender, perpJrAmt);
        _checkDR(c, drSlippage);
    }

    function flashRedeem2(
        address controller,
        uint256 perpSrAmtIn,
        uint256 perpJrAmtIn,
        uint256 minUnderlyingAmtOut,
        DRSlippage calldata drSlippage
    )
        external
        forMarket(controller)
        nonReentrant
        returns (uint256 underlyingAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc)
    {
        IRouterController c = IRouterController(controller);
        IERC20 underlyingToken = IERC20(c.underlying());
        _pullPerps(c, perpSrAmtIn, perpJrAmtIn);
        (underlyingAmt, perpSrFeePerc, perpJrFeePerc) = c.flashRedeem2(perpSrAmtIn, perpJrAmtIn, minUnderlyingAmtOut);
        if (underlyingAmt != 0) underlyingToken.safeTransfer(msg.sender, underlyingAmt);
        _checkDR(c, drSlippage);
    }

    function mint2(
        address controller,
        TokenAmount calldata srTrAmtIn,
        TokenAmount calldata jrTrAmtIn,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut,
        DRSlippage calldata drSlippage
    )
        external
        forMarket(controller)
        nonReentrant
        returns (uint256 perpSrAmt, uint256 perpJrAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc)
    {
        IERC20 srTranche = IERC20(srTrAmtIn.token);
        IERC20 jrTranche = IERC20(jrTrAmtIn.token);
        srTranche.safeTransferFrom(msg.sender, address(this), srTrAmtIn.amount);
        jrTranche.safeTransferFrom(msg.sender, address(this), jrTrAmtIn.amount);
        srTranche.forceApprove(controller, srTrAmtIn.amount);
        jrTranche.forceApprove(controller, jrTrAmtIn.amount);

        IRouterController c = IRouterController(controller);
        (perpSrAmt, perpJrAmt, perpSrFeePerc, perpJrFeePerc) =
            c.mint2(srTrAmtIn, jrTrAmtIn, minPerpSrAmtOut, minPerpJrAmtOut);
        srTranche.forceApprove(controller, 0);
        jrTranche.forceApprove(controller, 0);
        _transferToken(c.perpSr(), msg.sender, perpSrAmt);
        _transferToken(c.perpJr(), msg.sender, perpJrAmt);
        _checkDR(c, drSlippage);
    }

    function redeem2(
        address controller,
        uint256 perpSrAmtIn,
        uint256 perpJrAmtIn,
        uint256 minValOut,
        DRSlippage calldata drSlippage
    )
        external
        forMarket(controller)
        nonReentrant
        returns (
            ReserveAmounts memory returnedPerpSrReserveAmounts,
            ReserveAmounts memory returnedPerpJrReserveAmounts,
            FeePerc memory perpSrFeePerc,
            FeePerc memory perpJrFeePerc
        )
    {
        IRouterController c = IRouterController(controller);
        _pullPerps(c, perpSrAmtIn, perpJrAmtIn);
        (returnedPerpSrReserveAmounts, returnedPerpJrReserveAmounts, perpSrFeePerc, perpJrFeePerc) =
            c.redeem2(perpSrAmtIn, perpJrAmtIn, minValOut);
        _transferReserveAmounts(c.underlying(), returnedPerpSrReserveAmounts, msg.sender);
        _transferReserveAmounts(c.underlying(), returnedPerpJrReserveAmounts, msg.sender);
        _checkDR(c, drSlippage);
    }

    function redeem3(
        address controller,
        uint256 perpSrAmtIn,
        uint256 perpJrAmtIn,
        uint256 minValOut,
        DRSlippage calldata drSlippage
    )
        external
        forMarket(controller)
        nonReentrant
        returns (uint256 underlyingAmtOut, TokenAmount[] memory returnedTranches)
    {
        IRouterController c = IRouterController(controller);
        IERC20 underlying = IERC20(c.underlying());
        uint256 startingUnderlying = underlying.balanceOf(address(this));
        _pullPerps(c, perpSrAmtIn, perpJrAmtIn);
        (ReserveAmounts memory srAmounts, ReserveAmounts memory jrAmounts,,) =
            c.redeem2(perpSrAmtIn, perpJrAmtIn, minValOut);

        // The trusted Controller reports the amounts delivered by this redemption.
        // Keep the balance which predates those receipts out of every Bond call and refund.
        TokenAmount[] memory floors = new TokenAmount[](srAmounts.trancheAmts.length + jrAmounts.trancheAmts.length);
        uint256 count = _recordFloors(floors, 0, srAmounts.trancheAmts);
        count = _recordFloors(floors, count, jrAmounts.trancheAmts);
        _redeemTrancheRows(srAmounts.trancheAmts, floors, count);
        _redeemTrancheRows(jrAmounts.trancheAmts, floors, count);

        underlyingAmtOut = underlying.balanceOf(address(this)) - startingUnderlying;
        if (underlyingAmtOut != 0) underlying.safeTransfer(msg.sender, underlyingAmtOut);
        returnedTranches = _returnTrancheBalances(floors, count);
        _checkDR(c, drSlippage);
    }

    function trancheAndMint(
        address controller,
        uint256 underlyingAmtIn,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut,
        bool mintPerpSr,
        bool mintPerpJr,
        bool doUpkeep,
        DRSlippage calldata drSlippage
    )
        external
        forMarket(controller)
        nonReentrant
        returns (
            uint256 perpSrAmtOut,
            uint256 perpJrAmtOut,
            TokenAmount memory returnedSrTr,
            TokenAmount memory returnedJrTr
        )
    {
        IRouterController c = IRouterController(controller);
        IERC20 underlyingToken = IERC20(c.underlying());
        underlyingToken.safeTransferFrom(msg.sender, address(this), underlyingAmtIn);
        if (doUpkeep) c.upkeep();

        BondInfo memory bond = c.latestBondInfo();
        underlyingToken.forceApprove(bond.manager, underlyingAmtIn);
        (TokenAmount memory srTrAmt, TokenAmount memory jrTrAmt) =
            IRouterBondsManager(bond.manager).deposit(bond.bondID, underlyingAmtIn);
        underlyingToken.forceApprove(bond.manager, 0);

        TokenAmount memory srMint = TokenAmount(srTrAmt.token, mintPerpSr ? srTrAmt.amount : 0);
        TokenAmount memory jrMint = TokenAmount(jrTrAmt.token, mintPerpJr ? jrTrAmt.amount : 0);
        IERC20(srMint.token).forceApprove(controller, srMint.amount);
        IERC20(jrMint.token).forceApprove(controller, jrMint.amount);
        (perpSrAmtOut, perpJrAmtOut,,) = c.mint2(srMint, jrMint, minPerpSrAmtOut, minPerpJrAmtOut);
        IERC20(srMint.token).forceApprove(controller, 0);
        IERC20(jrMint.token).forceApprove(controller, 0);

        _transferToken(c.perpSr(), msg.sender, perpSrAmtOut);
        _transferToken(c.perpJr(), msg.sender, perpJrAmtOut);
        returnedSrTr = TokenAmount(srTrAmt.token, mintPerpSr ? 0 : srTrAmt.amount);
        returnedJrTr = TokenAmount(jrTrAmt.token, mintPerpJr ? 0 : jrTrAmt.amount);
        _transferToken(returnedSrTr.token, msg.sender, returnedSrTr.amount);
        _transferToken(returnedJrTr.token, msg.sender, returnedJrTr.amount);
        _checkDR(c, drSlippage);
    }

    function _pullPerps(IRouterController c, uint256 perpSrAmtIn, uint256 perpJrAmtIn) private {
        IERC20(c.perpSr()).safeTransferFrom(msg.sender, address(this), perpSrAmtIn);
        IERC20(c.perpJr()).safeTransferFrom(msg.sender, address(this), perpJrAmtIn);
    }

    function _transferReserveAmounts(address underlying, ReserveAmounts memory amounts, address recipient) private {
        if (amounts.underlyingAmt != 0) IERC20(underlying).safeTransfer(recipient, amounts.underlyingAmt);
        for (uint256 i; i < amounts.trancheAmts.length; ++i) {
            _transferToken(amounts.trancheAmts[i].token, recipient, amounts.trancheAmts[i].amount);
        }
    }

    function _indexOf(TokenAmount[] memory floors, uint256 count, address token) private pure returns (uint256) {
        for (uint256 i; i < count; ++i) {
            if (floors[i].token == token) return i;
        }
        return count;
    }

    function _recordFloors(TokenAmount[] memory floors, uint256 count, TokenAmount[] memory rows)
        private
        view
        returns (uint256)
    {
        for (uint256 i; i < rows.length; ++i) {
            address token = rows[i].token;
            uint256 index = _indexOf(floors, count, token);
            if (index == count) {
                floors[count++] = TokenAmount(token, IERC20(token).balanceOf(address(this)));
            }
            floors[index].amount -= rows[i].amount;
        }
        return count;
    }

    function _available(TokenAmount[] memory floors, uint256 count, address token) private view returns (uint256) {
        uint256 index = _indexOf(floors, count, token);
        if (index == count) return 0;
        return IERC20(token).balanceOf(address(this)) - floors[index].amount;
    }

    function _redeemTrancheRows(TokenAmount[] memory rows, TokenAmount[] memory floors, uint256 count) private {
        for (uint256 i; i < rows.length; ++i) {
            IRouterTranche tranche = IRouterTranche(rows[i].token);
            IRouterBondsManager manager = IRouterBondsManager(tranche.manager());
            bytes32 bondID = tranche.bondID();
            (address sr, address jr) = manager.tranches(bondID);
            if (rows[i].token != sr && rows[i].token != jr) revert UnexpectedAsset();
            manager.redeem(bondID, _available(floors, count, sr), _available(floors, count, jr));
        }
    }

    function _returnTrancheBalances(TokenAmount[] memory floors, uint256 count)
        private
        returns (TokenAmount[] memory result)
    {
        result = new TokenAmount[](count);
        uint256 returned;
        for (uint256 i; i < count; ++i) {
            IERC20 token = IERC20(floors[i].token);
            uint256 amount = token.balanceOf(address(this)) - floors[i].amount;
            if (amount != 0) {
                result[returned++] = TokenAmount(address(token), amount);
                token.safeTransfer(msg.sender, amount);
            }
        }
        assembly ("memory-safe") {
            mstore(result, returned)
        }
    }

    function _transferToken(address token, address recipient, uint256 amount) private {
        if (amount != 0) IERC20(token).safeTransfer(recipient, amount);
    }

    function _checkDR(IRouterController controller, DRSlippage calldata drSlippage) private view {
        (uint256 subDR, uint256 vmDR) = controller.systemDeviations();
        if (
            subDR < drSlippage.subDR.lower || subDR > drSlippage.subDR.upper || vmDR < drSlippage.vmDR.lower
                || vmDR > drSlippage.vmDR.upper
        ) revert SlippageExceededLimit();
    }
}
