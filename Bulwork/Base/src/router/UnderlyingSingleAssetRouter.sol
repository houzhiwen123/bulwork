// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IUnderlyingPerpVault} from "../interfaces/IUnderlyingPerpVault.sol";
import {IUnderlyingSingleAssetRouter} from "../interfaces/IUnderlyingSingleAssetRouter.sol";

interface IUnderlyingSingleAssetController {
    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    struct PerpState {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
    }

    struct SystemState {
        PerpState perpSr;
        PerpState perpJr;
    }

    function systemReserveState() external view returns (SystemState memory state);

    function flashMint2(uint256 srUnderlying, uint256 jrUnderlying, uint256 minSrOut, uint256 minJrOut)
        external
        returns (uint256 srOut, uint256 jrOut, FeePerc memory srFee, FeePerc memory jrFee);

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256 minUnderlyingOut)
        external
        returns (uint256 underlyingOut, FeePerc memory srFee, FeePerc memory jrFee);
}

/// @notice Converts a single underlying asset into or out of an UnderlyingPerpVault basket.
/// @dev The deployed target Router is confirmed to select both Junior and Senior behavior from the
///      caller-supplied Vault's `isPerpSrVault` flag.
contract UnderlyingSingleAssetRouter is IUnderlyingSingleAssetRouter, ReentrancyGuard {
    using SafeERC20 for IERC20;

    function depositUnderlying(address vault, uint256 underlyingAmtIn, uint256 minNotesOut, uint256 maxIters)
        external
        nonReentrant
        returns (uint256 notesMinted)
    {
        IUnderlyingPerpVault vault_ = IUnderlyingPerpVault(vault);
        IERC20 underlyingToken = IERC20(vault_.underlying());
        IERC20 perpToken = IERC20(vault_.perp());
        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 perpBefore = perpToken.balanceOf(address(this));

        if (underlyingAmtIn != 0) {
            underlyingToken.safeTransferFrom(msg.sender, address(this), underlyingAmtIn);
        }

        for (uint256 i;; ++i) {
            uint256 notesThisPass = _depositPass(vault_, underlyingToken, perpToken, underlyingBefore);
            notesMinted += notesThisPass;
            if (notesThisPass == 0 || i == maxIters) break;
        }

        if (notesMinted < minNotesOut) revert SlippageTooHigh();
        if (notesMinted != 0) IERC20(vault).safeTransfer(msg.sender, notesMinted);
        _refundDelta(underlyingToken, underlyingBefore, msg.sender);
        _refundDelta(perpToken, perpBefore, msg.sender);
    }

    function redeemUnderlying(address vault, uint256 notesAmtIn, uint256 minUnderlyingOut)
        external
        nonReentrant
        returns (uint256 underlyingAmtOut)
    {
        IUnderlyingPerpVault vault_ = IUnderlyingPerpVault(vault);
        IERC20 underlyingToken = IERC20(vault_.underlying());
        IERC20 perpToken = IERC20(vault_.perp());
        address controller = vault_.perpController();
        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 perpBefore = perpToken.balanceOf(address(this));

        if (notesAmtIn != 0) IERC20(vault).safeTransferFrom(msg.sender, address(this), notesAmtIn);
        vault_.redeem(notesAmtIn);
        uint256 perpOut = perpToken.balanceOf(address(this)) - perpBefore;

        if (perpOut != 0) {
            perpToken.forceApprove(controller, perpOut);
            if (vault_.isPerpSrVault()) {
                IUnderlyingSingleAssetController(controller).flashRedeem2(perpOut, 0, 0);
            } else {
                IUnderlyingSingleAssetController(controller).flashRedeem2(0, perpOut, 0);
            }
            perpToken.forceApprove(controller, 0);
        }

        underlyingAmtOut = underlyingToken.balanceOf(address(this)) - underlyingBefore;
        if (underlyingAmtOut < minUnderlyingOut) revert SlippageTooHigh();
        if (underlyingAmtOut != 0) underlyingToken.safeTransfer(msg.sender, underlyingAmtOut);
        _refundDelta(underlyingToken, underlyingBefore, msg.sender);
        _refundDelta(perpToken, perpBefore, msg.sender);
    }

    function _depositPass(IUnderlyingPerpVault vault, IERC20 underlyingToken, IERC20 perpToken, uint256 underlyingFloor)
        private
        returns (uint256 notesMinted)
    {
        uint256 underlyingBalance_ = underlyingToken.balanceOf(address(this));
        uint256 underlyingAvailable = underlyingBalance_ > underlyingFloor ? underlyingBalance_ - underlyingFloor : 0;
        if (underlyingAvailable == 0) return 0;

        uint256 vaultUnderlying = vault.underlyingBalance();
        uint256 vaultPerp = vault.perpBalance();
        address controller = vault.perpController();
        IUnderlyingSingleAssetController.SystemState memory state =
            IUnderlyingSingleAssetController(controller).systemReserveState();
        IUnderlyingSingleAssetController.PerpState memory selected = vault.isPerpSrVault() ? state.perpSr : state.perpJr;

        uint256 vaultPerpValue;
        if (vaultPerp != 0) {
            if (selected.totalSupply == 0) return 0;
            vaultPerpValue = Math.mulDiv(vaultPerp, selected.reserveValue, selected.totalSupply);
        }
        uint256 vaultValue = vaultUnderlying + vaultPerpValue;
        if (vaultValue == 0) return 0;

        uint256 directUnderlying = Math.mulDiv(underlyingAvailable, vaultUnderlying, vaultValue, Math.Rounding.Ceil);
        uint256 flashUnderlying = underlyingAvailable - directUnderlying;
        uint256 perpMinted;
        if (flashUnderlying != 0) {
            uint256 perpStart = perpToken.balanceOf(address(this));
            underlyingToken.forceApprove(controller, flashUnderlying);
            if (vault.isPerpSrVault()) {
                IUnderlyingSingleAssetController(controller).flashMint2(flashUnderlying, 0, 0, 0);
            } else {
                IUnderlyingSingleAssetController(controller).flashMint2(0, flashUnderlying, 0, 0);
            }
            underlyingToken.forceApprove(controller, 0);
            perpMinted = perpToken.balanceOf(address(this)) - perpStart;
        }

        underlyingToken.forceApprove(address(vault), directUnderlying);
        perpToken.forceApprove(address(vault), perpMinted);
        uint256 notesStart = IERC20(address(vault)).balanceOf(address(this));
        vault.deposit(directUnderlying, perpMinted);
        underlyingToken.forceApprove(address(vault), 0);
        perpToken.forceApprove(address(vault), 0);
        notesMinted = IERC20(address(vault)).balanceOf(address(this)) - notesStart;
    }

    function _refundDelta(IERC20 token, uint256 beforeBalance, address recipient) private {
        uint256 delta = token.balanceOf(address(this)) - beforeBalance;
        if (delta != 0) token.safeTransfer(recipient, delta);
    }
}
