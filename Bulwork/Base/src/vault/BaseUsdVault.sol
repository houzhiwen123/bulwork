// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {UsdVault} from "./UsdVault.sol";

interface IBaseInventoryCallback {
    function buyForVault() external;
}

/// @dev No new storage. Only the already authorized swapper can initiate
/// swap(), and the inherited nonReentrant guard covers the entire callback.
contract BaseUsdVault is UsdVault {
    using SafeERC20 for IERC20;

    function _collectMintInventory(uint256 underlyingIn, uint256 usdOut) internal override {
        uint256 beforeBalance = underlyingBalance();
        _usdToken.safeTransfer(msg.sender, usdOut);
        IBaseInventoryCallback(msg.sender).buyForVault();
        if (underlyingBalance() != beforeBalance + underlyingIn) revert SlippageTooHigh();
    }

    function _payMintInventory(uint256) internal pure override {}
}
