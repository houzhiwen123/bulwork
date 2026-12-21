// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Public Base pair interface, independently typed from verified ABI metadata.
/// @dev Call this interface at the PairRouter address. The legacy single-struct
///      convenience entry points in IPairRouter use different selectors.
interface IBasePairRouter {
    struct Range {
        uint256 lower;
        uint256 upper;
    }

    struct DRSlippage {
        Range subDR;
        Range vmDR;
    }

    struct DepositOrder {
        uint256 usdAmtIn;
        uint256 underlyingAmtIn;
        uint256 usdAmtToSwap;
        uint256 underlyingAmtToSwap;
        uint256 underlyingAmtIntoPerpSr;
        uint256 underlyingAmtIntoPerpJr;
    }

    struct DepositLimits {
        uint256 minUsdVaultNotesAmtOut;
        uint256 minJrVaultNotesAmtOut;
        DRSlippage drSlippage;
        bool healthCheck;
    }

    struct DepositRefund {
        uint256 underlyingAmt;
        uint256 usdAmt;
        uint256 perpSrAmt;
        uint256 perpJrAmt;
    }

    struct DepositResult {
        uint256 usdVaultNotesAmtOut;
        uint256 jrVaultNotesAmtOut;
        DepositRefund refund;
    }

    struct RedeemOrder {
        uint256 usdVaultNotesAmtIn;
        uint256 jrVaultNotesAmtIn;
        uint256 usdAmtToKeep;
        uint256 underlyingAmtToSwap;
        bool execUpkeep;
    }

    struct RedeemLimits {
        uint256 minUsdAmtOut;
        uint256 minUnderlyingAmtOut;
        DRSlippage drSlippage;
        bool healthCheck;
    }

    function deposit(
        address usdVault,
        address jrVault,
        address strategy,
        DepositOrder calldata order,
        DepositLimits calldata limits
    ) external returns (DepositResult memory result);

    function redeem(
        address usdVault,
        address jrVault,
        address strategy,
        RedeemOrder calldata order,
        RedeemLimits calldata limits
    ) external returns (uint256 usdAmtOut, uint256 underlyingAmtOut);
}
