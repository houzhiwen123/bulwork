// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {PerpToken} from "./PerpToken.sol";

/// @notice Junior Perp variant with the target-observed controller-managed underlying approvals.
/// @dev Keeping these functions on the Junior variant preserves the target's SR/JR ABI split.
contract PerpJuniorToken is PerpToken {
    using SafeERC20 for IERC20;

    constructor(
        string memory name_,
        string memory symbol_,
        address underlying_,
        address bondsManager_,
        address controller_,
        address owner_
    ) PerpToken(name_, symbol_, underlying_, bondsManager_, controller_, true, owner_) {}

    function primeApproval(address spender) external onlyController {
        IERC20(underlying).forceApprove(spender, type(uint256).max);
    }

    function revokeApproval(address spender) external onlyController {
        IERC20(underlying).forceApprove(spender, 0);
    }
}
