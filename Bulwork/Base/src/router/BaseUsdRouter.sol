// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {SingleAssetRouter, ISingleAssetUsdVault} from "./SingleAssetRouter.sol";

interface IBaseUsdController {
    function systemDeviations() external view returns (uint256 subDR, uint256 vmDR);
}

/// @notice New seven-argument surface from the published Base USD router ABI.
/// @dev Post-settlement validation with inclusive bounds is our implementation.
///      No external self-calls, so notes and refunds still belong to the caller.
contract BaseUsdRouter is SingleAssetRouter {
    struct Range {
        uint256 lower;
        uint256 upper;
    }

    struct DRSlippage {
        Range subDR;
        Range vmDR;
    }

    function depositUsd(
        address vault,
        address strategy,
        uint256 usdAmtIn,
        uint256 minNotesOut,
        uint256 maxIters,
        bool healthCheck,
        DRSlippage calldata drSlippage
    ) external returns (uint256 notesMinted) {
        notesMinted = super.depositUsd(vault, strategy, usdAmtIn, minNotesOut, maxIters, healthCheck);
        _checkDeviations(vault, drSlippage);
    }

    function redeemUsd(
        address vault,
        address strategy,
        uint256 notesAmtIn,
        uint256 minUsdOut,
        bool execUpkeep,
        bool healthCheck,
        DRSlippage calldata drSlippage
    ) external returns (uint256 usdAmtOut) {
        usdAmtOut = super.redeemUsd(vault, strategy, notesAmtIn, minUsdOut, execUpkeep, healthCheck);
        _checkDeviations(vault, drSlippage);
    }

    function _checkDeviations(address vault, DRSlippage calldata limits) private view {
        address controller = ISingleAssetUsdVault(vault).perpController();
        (uint256 sub, uint256 multiplier) = IBaseUsdController(controller).systemDeviations();
        if (
            sub < limits.subDR.lower || sub > limits.subDR.upper || multiplier < limits.vmDR.lower
                || multiplier > limits.vmDR.upper
        ) revert SlippageTooHigh();
    }
}
