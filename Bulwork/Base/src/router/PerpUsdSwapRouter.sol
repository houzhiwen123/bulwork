// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

struct SwapRouterFeePerc {
    uint256 totalFeePerc;
    uint256 protocolFeePerc;
}

interface IPerpUsdSwapController {
    function flashMint2(uint256, uint256, uint256, uint256)
        external
        returns (uint256, uint256, SwapRouterFeePerc memory, SwapRouterFeePerc memory);
    function flashRedeem2(uint256, uint256, uint256)
        external
        returns (uint256, SwapRouterFeePerc memory, SwapRouterFeePerc memory);
}

interface IPerpUsdDexStrategy {
    function isHealthy() external view returns (bool);
    function trade(address sellToken, address buyToken, uint256 sellAmt) external returns (uint256 buyAmt);
}

/// @notice Stateless composition layer between Perp, USD, the Controller and a DEX strategy.
/// @dev Each swap settles only changes to this call's balances and revokes its allowances.
contract PerpUsdSwapRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error SlippageTooHigh();
    error SwapUnavailable();

    function swapPerpToUsd(
        address perp,
        address usd,
        address underlying,
        address perpController,
        address dexStrategy,
        uint256 perpAmtIn,
        uint256 minUsdOut,
        bool isPerpSrVault,
        bool healthCheck
    ) external nonReentrant returns (uint256 usdAmtOut) {
        _checkRoute(perp, usd, underlying, dexStrategy, healthCheck);
        IERC20 perpToken = IERC20(perp);
        IERC20 usdToken = IERC20(usd);
        IERC20 base = IERC20(underlying);
        uint256 perpStart = perpToken.balanceOf(address(this));
        uint256 baseStart = base.balanceOf(address(this));
        uint256 usdStart = usdToken.balanceOf(address(this));

        perpToken.safeTransferFrom(msg.sender, address(this), perpAmtIn);
        uint256 received = perpToken.balanceOf(address(this)) - perpStart;
        perpToken.forceApprove(perpController, received);
        IPerpUsdSwapController(perpController)
            .flashRedeem2(isPerpSrVault ? received : 0, isPerpSrVault ? 0 : received, 0);
        perpToken.forceApprove(perpController, 0);
        _trade(base, usdToken, dexStrategy, base.balanceOf(address(this)) - baseStart);
        usdAmtOut = _settle(usdToken, usdStart, minUsdOut);
        _settle(base, baseStart, 0);
        _settle(perpToken, perpStart, 0);
    }

    function swapUsdToPerp(
        address usd,
        address perp,
        address underlying,
        address perpController,
        address dexStrategy,
        uint256 usdAmtIn,
        uint256 minPerpOut,
        bool isPerpSrVault,
        bool healthCheck
    ) external nonReentrant returns (uint256 perpAmtOut) {
        _checkRoute(perp, usd, underlying, dexStrategy, healthCheck);
        IERC20 perpToken = IERC20(perp);
        IERC20 usdToken = IERC20(usd);
        IERC20 base = IERC20(underlying);
        uint256 perpStart = perpToken.balanceOf(address(this));
        uint256 baseStart = base.balanceOf(address(this));
        uint256 usdStart = usdToken.balanceOf(address(this));

        usdToken.safeTransferFrom(msg.sender, address(this), usdAmtIn);
        _trade(usdToken, base, dexStrategy, usdToken.balanceOf(address(this)) - usdStart);
        uint256 bought = base.balanceOf(address(this)) - baseStart;
        base.forceApprove(perpController, bought);
        IPerpUsdSwapController(perpController).flashMint2(isPerpSrVault ? bought : 0, isPerpSrVault ? 0 : bought, 0, 0);
        base.forceApprove(perpController, 0);
        perpAmtOut = _settle(perpToken, perpStart, minPerpOut);
        _settle(base, baseStart, 0);
        _settle(usdToken, usdStart, 0);
    }

    function _trade(IERC20 sell, IERC20 buy, address strategy, uint256 amount) private {
        sell.forceApprove(strategy, amount);
        IPerpUsdDexStrategy(strategy).trade(address(sell), address(buy), amount);
        sell.forceApprove(strategy, 0);
    }

    function _settle(IERC20 token, uint256 start, uint256 minimum) private returns (uint256 received) {
        received = token.balanceOf(address(this)) - start;
        if (received < minimum) revert SlippageTooHigh();
        if (received != 0) token.safeTransfer(msg.sender, received);
    }

    function _checkRoute(address perp, address usd, address underlying, address strategy, bool healthCheck)
        private
        view
    {
        if (perp == usd || perp == underlying || usd == underlying) revert SwapUnavailable();
        if (healthCheck && !IPerpUsdDexStrategy(strategy).isHealthy()) revert SwapUnavailable();
    }
}
