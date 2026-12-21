// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IDexStrategy} from "../interfaces/IDexStrategy.sol";
import {IPerpToken} from "../interfaces/IPerpToken.sol";
import {ISingleAssetRouter} from "../interfaces/ISingleAssetRouter.sol";
import {PerpBalancer} from "../policy/PerpBalancer.sol";

interface ISingleAssetUsdVault is IERC20 {
    function usd() external view returns (address);
    function underlying() external view returns (address);
    function perpSr() external view returns (address);
    function perpController() external view returns (address);
    function usdUnitAmt() external view returns (uint256);
    function underlyingUnitAmt() external view returns (uint256);
    function usdBalance() external view returns (uint256);
    function perpSrBalance() external view returns (uint256);
    function deposit(uint256 usdMax, uint256 perpSrMax) external returns (uint256 notesMinted);
    function redeem(uint256 notesAmt) external returns (uint256 usdAmtOut, uint256 perpSrAmtOut);
    function upkeep() external;
}

interface ISingleAssetController {
    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    function flashMint2(
        uint256 underlyingAmtIntoPerpSr,
        uint256 underlyingAmtIntoPerpJr,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut
    )
        external
        returns (uint256 perpSrAmt, uint256 perpJrAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc);

    function flashRedeem2(uint256 perpSrAmtRedeemed, uint256 perpJrAmtRedeemed, uint256 minUnderlyingAmtOut)
        external
        returns (uint256 underlyingAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc);
}

/// @notice Stateless single-asset entry point for the USD/Perp-SR Vault.
/// @dev The two selectors, rounding order and optional health/upkeep flags follow target fork evidence.
contract SingleAssetRouter is ISingleAssetRouter, ReentrancyGuard {
    using SafeERC20 for IERC20;

    error InvalidReserveState();

    uint256 private constant WAD = 1e18;

    function depositUsd(
        address vault,
        address strategy,
        uint256 usdMax,
        uint256 minNotes,
        uint256 maxIters,
        bool healthCheck
    ) public nonReentrant returns (uint256 notesOut) {
        _checkHealth(strategy, healthCheck);
        if (usdMax == 0) return 0;

        ISingleAssetUsdVault vault_ = ISingleAssetUsdVault(vault);
        IERC20 usdToken = IERC20(vault_.usd());
        IERC20 underlyingToken = IERC20(vault_.underlying());
        IERC20 perpToken = IERC20(vault_.perpSr());
        uint256 usdBefore = usdToken.balanceOf(address(this));
        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 perpBefore = perpToken.balanceOf(address(this));

        usdToken.safeTransferFrom(msg.sender, address(this), usdMax);

        for (uint256 i;; ++i) {
            notesOut += _depositPass(vault_, IDexStrategy(strategy), usdToken, underlyingToken, perpToken, usdBefore);
            if (i == maxIters) break;
        }

        if (notesOut < minNotes) revert SlippageTooHigh();
        IERC20(vault).safeTransfer(msg.sender, notesOut);
        _refundDelta(usdToken, usdBefore, msg.sender);
        _refundDelta(underlyingToken, underlyingBefore, msg.sender);
        _refundDelta(perpToken, perpBefore, msg.sender);
    }

    function redeemUsd(
        address vault,
        address strategy,
        uint256 notesIn,
        uint256 minUsdOut,
        bool runUpkeep,
        bool healthCheck
    ) public nonReentrant returns (uint256 usdOut) {
        _checkHealth(strategy, healthCheck);
        ISingleAssetUsdVault vault_ = ISingleAssetUsdVault(vault);
        if (runUpkeep) vault_.upkeep();

        IERC20 usdToken = IERC20(vault_.usd());
        IERC20 underlyingToken = IERC20(vault_.underlying());
        IERC20 perpToken = IERC20(vault_.perpSr());
        address controller = vault_.perpController();
        uint256 usdBefore = usdToken.balanceOf(address(this));
        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 perpBefore = perpToken.balanceOf(address(this));

        IERC20(vault).safeTransferFrom(msg.sender, address(this), notesIn);
        vault_.redeem(notesIn);
        uint256 perpOut = perpToken.balanceOf(address(this)) - perpBefore;

        if (perpOut != 0) {
            perpToken.forceApprove(controller, perpOut);
            ISingleAssetController(controller).flashRedeem2(perpOut, 0, 0);
            perpToken.forceApprove(controller, 0);
        }

        uint256 underlyingOut = underlyingToken.balanceOf(address(this)) - underlyingBefore;
        if (underlyingOut != 0) {
            underlyingToken.forceApprove(strategy, underlyingOut);
            IDexStrategy(strategy).trade(address(underlyingToken), address(usdToken), underlyingOut);
            underlyingToken.forceApprove(strategy, 0);
        }

        usdOut = usdToken.balanceOf(address(this)) - usdBefore;
        if (usdOut < minUsdOut) revert SlippageTooHigh();
        if (usdOut != 0) usdToken.safeTransfer(msg.sender, usdOut);
        _refundDelta(usdToken, usdBefore, msg.sender);
        _refundDelta(underlyingToken, underlyingBefore, msg.sender);
        _refundDelta(perpToken, perpBefore, msg.sender);
    }

    function _depositPass(
        ISingleAssetUsdVault vault,
        IDexStrategy strategy,
        IERC20 usdToken,
        IERC20 underlyingToken,
        IERC20 perpToken,
        uint256 usdFloor
    ) private returns (uint256 notesOut) {
        uint256 usdBalance_ = usdToken.balanceOf(address(this));
        uint256 usdAvailable = usdBalance_ > usdFloor ? usdBalance_ - usdFloor : 0;
        if (usdAvailable == 0) return 0;

        uint256 vaultUsd = vault.usdBalance();
        uint256 vaultPerp = vault.perpSrBalance();
        uint256 perpSupply = IPerpToken(address(perpToken)).totalSupply();
        PerpBalancer.ReserveData memory reserve = IPerpToken(address(perpToken)).reserveData();
        uint256 reserveValue = reserve.underlyingBal;
        for (uint256 i; i < reserve.trancheData.length; ++i) {
            reserveValue += reserve.trancheData[i].value;
        }
        if (perpSupply == 0 || reserveValue == 0) revert InvalidReserveState();

        uint256 vaultPerpUnderlying = Math.mulDiv(vaultPerp, reserveValue, perpSupply);
        uint256 referencePrice = strategy.referencePrice(address(underlyingToken), address(usdToken));
        uint256 vaultPerpUsd = Math.mulDiv(vaultPerpUnderlying, referencePrice, WAD);
        vaultPerpUsd = Math.mulDiv(vaultPerpUsd, vault.usdUnitAmt(), vault.underlyingUnitAmt());
        uint256 totalVaultUsd = vaultUsd + vaultPerpUsd;
        if (totalVaultUsd == 0) revert InvalidReserveState();

        uint256 usdForVault = Math.mulDiv(usdAvailable, vaultUsd, totalVaultUsd, Math.Rounding.Ceil);
        uint256 usdToSell = usdAvailable - usdForVault;
        uint256 perpMinted;
        if (usdToSell != 0) {
            uint256 baseStart = underlyingToken.balanceOf(address(this));
            usdToken.forceApprove(address(strategy), usdToSell);
            strategy.trade(address(usdToken), address(underlyingToken), usdToSell);
            usdToken.forceApprove(address(strategy), 0);
            uint256 underlyingBought = underlyingToken.balanceOf(address(this)) - baseStart;
            uint256 perpStart = perpToken.balanceOf(address(this));
            address controller = vault.perpController();
            underlyingToken.forceApprove(controller, underlyingBought);
            ISingleAssetController(controller).flashMint2(underlyingBought, 0, 0, 0);
            underlyingToken.forceApprove(controller, 0);
            perpMinted = perpToken.balanceOf(address(this)) - perpStart;
        }

        usdToken.forceApprove(address(vault), usdForVault);
        perpToken.forceApprove(address(vault), perpMinted);
        uint256 notesStart = IERC20(address(vault)).balanceOf(address(this));
        vault.deposit(usdForVault, perpMinted);
        usdToken.forceApprove(address(vault), 0);
        perpToken.forceApprove(address(vault), 0);
        notesOut = IERC20(address(vault)).balanceOf(address(this)) - notesStart;
    }

    function _checkHealth(address strategy, bool healthCheck) private view {
        if (healthCheck && !IDexStrategy(strategy).isHealthy()) revert SwapUnavailable();
    }

    function _refundDelta(IERC20 token, uint256 beforeBalance, address recipient) private {
        uint256 delta = token.balanceOf(address(this)) - beforeBalance;
        if (delta != 0) token.safeTransfer(recipient, delta);
    }
}
