// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IDexStrategy} from "../interfaces/IDexStrategy.sol";
import {IBasePairRouter} from "../interfaces/IBasePairRouter.sol";
import {IPairRouter} from "../interfaces/IPairRouter.sol";

interface IPairUsdVault is IERC20 {
    function usd() external view returns (address);
    function underlying() external view returns (address);
    function perpSr() external view returns (address);
    function perpController() external view returns (address);
    function deposit(uint256 usdMax, uint256 perpSrMax) external returns (uint256 notesMinted);
    function redeem(uint256 notes) external returns (uint256 usdOut, uint256 perpSrOut);
    function upkeep() external;
}

interface IPairUnderlyingVault is IERC20 {
    function underlying() external view returns (address);
    function perp() external view returns (address);
    function perpController() external view returns (address);
    function isPerpSrVault() external view returns (bool);
    function deposit(uint256 underlyingMax, uint256 perpMax) external returns (uint256 notesMinted);
    function redeem(uint256 notes) external returns (uint256 underlyingOut, uint256 perpOut);
}

interface IPairController {
    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    function flashMint2(uint256 srUnderlying, uint256 jrUnderlying, uint256 minSrOut, uint256 minJrOut)
        external
        returns (uint256 srOut, uint256 jrOut, FeePerc memory srFee, FeePerc memory jrFee);

    function flashRedeem2(uint256 srIn, uint256 jrIn, uint256 minUnderlyingOut)
        external
        returns (uint256 underlyingOut, FeePerc memory srFee, FeePerc memory jrFee);

    function underlying() external view returns (address);
    function perpSr() external view returns (address);
    function perpJr() external view returns (address);
    function systemDeviations() external view returns (uint256 subDR, uint256 vmDR);
}

/// @notice Two-sided clean-room entry point for the USD/SR and underlying/JR vault pair.
/// @dev Deposit and redeem preserve the locked target selectors through the compatibility
///      fallback. Redeem partial fills settle from actual Router balances. Pair dependencies
///      are validated against the shared Controller before assets move; the typed entry points
///      are clean-room convenience APIs.
contract PairRouter is IPairRouter, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev Static layout observed on the deployed target selector. The fourth
    ///      word is a USD input amount, not a recipient address. The target
    ///      settles notes and refunds to msg.sender.
    struct TargetDepositParams {
        address usdVault;
        address underlyingVault;
        address strategy;
        uint256 usdIn;
        uint256 underlyingIn;
        uint256 usdToTrade;
        uint256 underlyingToTrade;
        uint256 srUnderlyingIn;
        uint256 jrUnderlyingIn;
        uint256 minUsdNotes;
        uint256 minUnderlyingNotes;
        uint256 minSubDr;
        uint256 maxSubDr;
        uint256 minVmDr;
        uint256 maxVmDr;
        bool healthCheck;
    }

    bytes4 private constant TARGET_DEPOSIT_SELECTOR = IBasePairRouter.deposit.selector;
    bytes4 private constant TARGET_REDEEM_SELECTOR = IBasePairRouter.redeem.selector;
    bytes4 private constant UNHEALTHY_SELECTOR = 0xc9f488c6;

    error QuoteExpired();

    /// @notice Local opt-in route. Keep the original dual-input selector ABI unchanged.
    /// @dev Refund floors use the same order as the last four outputs. Checking after
    ///      settlement also rolls back all transfers if any component is short.
    function depositProtected(TargetDepositParams calldata params, uint256[4] calldata minRefunds, uint256 deadline)
        external
        nonReentrant
        returns (
            uint256 usdNotes,
            uint256 underlyingNotes,
            uint256 underlyingRefund,
            uint256 usdRefund,
            uint256 srRefund,
            uint256 jrRefund
        )
    {
        if (block.timestamp > deadline) revert QuoteExpired();
        // A zero floor is permitted only on a deliberately unused vault.
        // Neither a failed quote nor an unexpected zero fill can turn a mixed
        // order into a single-sided order.
        if (params.minUsdNotes == 0) {
            if (
                params.minUnderlyingNotes == 0 || params.srUnderlyingIn != 0 || params.jrUnderlyingIn == 0
                    || params.usdIn != params.usdToTrade || params.underlyingToTrade != 0
            ) revert InvalidInput();
        } else if (params.minUnderlyingNotes == 0) {
            if (params.jrUnderlyingIn != 0 || params.srUnderlyingIn == 0) revert InvalidInput();
        }
        (usdNotes, underlyingNotes, underlyingRefund, usdRefund, srRefund, jrRefund) = _targetDeposit(params);
        if ((params.minUsdNotes == 0 && usdNotes != 0) || (params.minUnderlyingNotes == 0 && underlyingNotes != 0)) {
            revert InvalidInput();
        }
        if (
            underlyingRefund < minRefunds[0] || usdRefund < minRefunds[1] || srRefund < minRefunds[2]
                || jrRefund < minRefunds[3]
        ) revert SlippageTooHigh();
    }

    function deposit(DepositParams calldata params)
        external
        nonReentrant
        returns (
            uint256 usdNotes,
            uint256 underlyingNotes,
            uint256 underlyingRefund,
            uint256 usdRefund,
            uint256 srRefund,
            uint256 jrRefund
        )
    {
        return _deposit(params);
    }

    /// @notice Accept a signed quote only through its last valid second.
    /// @dev Preserve the two legacy redeem selectors for integrations and read-only previews.
    function redeemProtected(RedeemParams calldata params, uint256 deadline)
        external
        nonReentrant
        returns (uint256 usdOut, uint256 underlyingOut)
    {
        if (block.timestamp > deadline) revert QuoteExpired();
        if (params.minUsdOut == 0 && params.minUnderlyingOut == 0) revert InvalidInput();
        return _redeem(params);
    }

    /// @notice In-kind exit for JR notes. Preserve the frozen underlying vault ABI.
    /// @dev Protect cbBTC and JR separately. Never sweep existing router balances.
    function redeemJuniorProtected(address vault, uint256 notes, uint256 minBtc, uint256 minJr, uint256 deadline)
        external
        nonReentrant
        returns (uint256 btcOut, uint256 jrOut)
    {
        if (block.timestamp > deadline) revert QuoteExpired();
        if (notes == 0 || (minBtc == 0 && minJr == 0)) revert InvalidInput();
        IPairUnderlyingVault v = IPairUnderlyingVault(vault);
        IPairController controller = IPairController(v.perpController());
        IERC20 btc = IERC20(v.underlying());
        IERC20 jr = IERC20(v.perp());
        if (
            v.isPerpSrVault() || address(btc) != controller.underlying() || address(jr) != controller.perpJr()
                || address(btc) == address(jr) || vault == address(btc) || vault == address(jr)
        ) revert InvalidParamDefn();

        uint256 openingNotes = IERC20(vault).balanceOf(address(this));
        uint256 openingBtc = btc.balanceOf(address(this));
        uint256 openingJr = jr.balanceOf(address(this));
        IERC20(vault).safeTransferFrom(msg.sender, address(this), notes);
        if (IERC20(vault).balanceOf(address(this)) != openingNotes + notes) revert InvalidInput();
        (btcOut, jrOut) = v.redeem(notes);
        if (btcOut < minBtc || jrOut < minJr) revert SlippageTooHigh();
        if (
            IERC20(vault).balanceOf(address(this)) != openingNotes
                || btc.balanceOf(address(this)) != openingBtc + btcOut
                || jr.balanceOf(address(this)) != openingJr + jrOut
        ) revert InvalidInput();
        if (btcOut != 0) btc.safeTransfer(msg.sender, btcOut);
        if (jrOut != 0) jr.safeTransfer(msg.sender, jrOut);
    }

    function redeem(RedeemParams calldata params)
        external
        nonReentrant
        returns (uint256 usdOut, uint256 underlyingOut)
    {
        return _redeem(params);
    }

    fallback(bytes calldata) external nonReentrant returns (bytes memory) {
        bytes memory result;
        if (msg.sig == TARGET_DEPOSIT_SELECTOR) {
            TargetDepositParams memory params = abi.decode(msg.data[4:], (TargetDepositParams));
            (
                uint256 usdNotes,
                uint256 underlyingNotes,
                uint256 underlyingRefund,
                uint256 usdRefund,
                uint256 srRefund,
                uint256 jrRefund
            ) = _targetDeposit(params);
            result = abi.encode(usdNotes, underlyingNotes, underlyingRefund, usdRefund, srRefund, jrRefund);
        } else if (msg.sig == TARGET_REDEEM_SELECTOR) {
            RedeemParams memory params = abi.decode(msg.data[4:], (RedeemParams));
            (uint256 usdOut, uint256 underlyingOut) = _redeem(params);
            result = abi.encode(usdOut, underlyingOut);
        } else {
            revert InvalidSelector();
        }
        return result;
    }

    function _targetDeposit(TargetDepositParams memory params)
        private
        returns (
            uint256 usdNotes,
            uint256 underlyingNotes,
            uint256 underlyingRefund,
            uint256 usdRefund,
            uint256 srRefund,
            uint256 jrRefund
        )
    {
        if (params.usdToTrade > params.usdIn) revert InvalidParamDefn();

        IPairUsdVault usdVault = IPairUsdVault(params.usdVault);
        IPairUnderlyingVault underlyingVault = IPairUnderlyingVault(params.underlyingVault);
        IDexStrategy strategy = IDexStrategy(params.strategy);
        address controller = usdVault.perpController();
        if (controller != underlyingVault.perpController() || underlyingVault.isPerpSrVault()) {
            revert InvalidParamDefn();
        }
        IERC20 jrToken = IERC20(underlyingVault.perp());
        if (address(jrToken) != IPairController(controller).perpJr()) revert InvalidParamDefn();
        IERC20 srToken = IERC20(usdVault.perpSr());
        if (address(srToken) != IPairController(controller).perpSr()) revert InvalidParamDefn();

        // The natural target trace checks health before pulling either input.
        if (params.healthCheck && !strategy.isHealthy()) _revertSelector(UNHEALTHY_SELECTOR);

        IERC20 underlyingToken = IERC20(IPairController(controller).underlying());
        IERC20 usdToken = IERC20(usdVault.usd());
        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 usdBefore = usdToken.balanceOf(address(this));
        uint256 srBefore = srToken.balanceOf(address(this));
        uint256 jrBefore = jrToken.balanceOf(address(this));
        if (params.usdIn != 0) usdToken.safeTransferFrom(msg.sender, address(this), params.usdIn);
        if (params.underlyingIn != 0) underlyingToken.safeTransferFrom(msg.sender, address(this), params.underlyingIn);

        if (params.usdToTrade != 0) {
            _trade(strategy, usdToken, underlyingToken, params.usdToTrade);
        }
        if (params.underlyingToTrade != 0) {
            if (params.underlyingToTrade > underlyingToken.balanceOf(address(this)) - underlyingBefore) {
                revert InvalidInput();
            }
            _trade(strategy, underlyingToken, usdToken, params.underlyingToTrade);
        }

        uint256 controllerInput = params.srUnderlyingIn + params.jrUnderlyingIn;
        if (controllerInput > underlyingToken.balanceOf(address(this)) - underlyingBefore) revert InvalidInput();
        uint256 srOut;
        uint256 jrOut;
        if (controllerInput != 0) {
            _approveExact(underlyingToken, controller, controllerInput);
            (srOut, jrOut,,) =
                IPairController(controller).flashMint2(params.srUnderlyingIn, params.jrUnderlyingIn, 0, 0);
            _clearApproval(underlyingToken, controller);
        }

        if (srOut > srToken.balanceOf(address(this)) - srBefore || jrOut > jrToken.balanceOf(address(this)) - jrBefore)
        {
            revert InvalidInput();
        }
        usdNotes = _depositIntoVault(
            address(usdVault), usdToken, srToken, usdToken.balanceOf(address(this)) - usdBefore, srOut
        );
        underlyingNotes = _depositIntoVault(
            address(underlyingVault),
            underlyingToken,
            jrToken,
            underlyingToken.balanceOf(address(this)) - underlyingBefore,
            jrOut
        );
        if (usdNotes < params.minUsdNotes || underlyingNotes < params.minUnderlyingNotes) {
            revert SlippageTooHigh();
        }
        if (usdNotes != 0) IERC20(address(usdVault)).safeTransfer(msg.sender, usdNotes);
        if (underlyingNotes != 0) IERC20(address(underlyingVault)).safeTransfer(msg.sender, underlyingNotes);

        underlyingRefund = _refundDelta(underlyingToken, underlyingBefore, msg.sender);
        usdRefund = _refundDelta(usdToken, usdBefore, msg.sender);
        srRefund = _refundDelta(srToken, srBefore, msg.sender);
        jrRefund = _refundDelta(jrToken, jrBefore, msg.sender);

        // The target trace performs this final post-state check after
        // settlement; any failure still atomically reverts the transaction.
        (uint256 subDR, uint256 vmDR) = IPairController(controller).systemDeviations();
        if (subDR < params.minSubDr || subDR > params.maxSubDr || vmDR < params.minVmDr || vmDR > params.maxVmDr) {
            revert PostStateOutOfBounds();
        }
    }

    function _deposit(DepositParams memory params)
        private
        returns (
            uint256 usdNotes,
            uint256 underlyingNotes,
            uint256 underlyingRefund,
            uint256 usdRefund,
            uint256 srRefund,
            uint256 jrRefund
        )
    {
        if (params.underlyingToTrade + params.srUnderlyingIn + params.jrUnderlyingIn > params.underlyingIn) {
            revert InvalidInput();
        }
        // LOCAL-ONLY typed convenience API. The target selector has a
        // different static layout where this word is usdToTrade; its exact
        // compatibility path is implemented separately in _targetDeposit.
        if (params.minUsdFromTrade != 0) revert InvalidParamDefn();

        address recipient = params.recipient == address(0) ? msg.sender : params.recipient;
        IPairUsdVault usdVault = IPairUsdVault(params.usdVault);
        IPairUnderlyingVault underlyingVault = IPairUnderlyingVault(params.underlyingVault);
        IDexStrategy strategy = IDexStrategy(params.strategy);
        address controller = usdVault.perpController();
        if (controller != underlyingVault.perpController() || underlyingVault.isPerpSrVault()) {
            revert InvalidParamDefn();
        }
        IERC20 jrToken = IERC20(underlyingVault.perp());
        if (address(jrToken) != IPairController(controller).perpJr()) revert InvalidParamDefn();
        IERC20 srToken = IERC20(usdVault.perpSr());
        if (address(srToken) != IPairController(controller).perpSr()) revert InvalidParamDefn();
        IERC20 underlyingToken = IERC20(IPairController(controller).underlying());
        IERC20 usdToken = IERC20(usdVault.usd());

        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 usdBefore = usdToken.balanceOf(address(this));
        uint256 srBefore = srToken.balanceOf(address(this));
        uint256 jrBefore = jrToken.balanceOf(address(this));

        if (params.underlyingIn != 0) underlyingToken.safeTransferFrom(msg.sender, address(this), params.underlyingIn);

        if (params.healthCheck && !strategy.isHealthy()) _revertSelector(UNHEALTHY_SELECTOR);

        uint256 usdOut;
        if (params.underlyingToTrade != 0) {
            usdOut = _trade(strategy, underlyingToken, usdToken, params.underlyingToTrade);
        }

        uint256 srOut;
        uint256 jrOut;
        if (params.srUnderlyingIn != 0 || params.jrUnderlyingIn != 0) {
            uint256 controllerInput = params.srUnderlyingIn + params.jrUnderlyingIn;
            _approveExact(underlyingToken, controller, controllerInput);
            (srOut, jrOut,,) =
                IPairController(controller).flashMint2(params.srUnderlyingIn, params.jrUnderlyingIn, 0, 0);
            _clearApproval(underlyingToken, controller);
        }

        usdNotes = _depositIntoVault(address(usdVault), usdToken, srToken, usdOut, srOut);
        underlyingNotes = _depositIntoVault(address(underlyingVault), underlyingToken, jrToken, 0, jrOut);

        if (usdNotes < params.minUsdNotes || underlyingNotes < params.minUnderlyingNotes) {
            revert SlippageTooHigh();
        }
        (uint256 subDR, uint256 vmDR) = IPairController(controller).systemDeviations();
        if (subDR < params.minSubDr || subDR > params.maxSubDr || vmDR < params.minVmDr || vmDR > params.maxVmDr) {
            revert PostStateOutOfBounds();
        }

        if (usdNotes != 0) IERC20(address(usdVault)).safeTransfer(recipient, usdNotes);
        if (underlyingNotes != 0) IERC20(address(underlyingVault)).safeTransfer(recipient, underlyingNotes);

        underlyingRefund = _refundDelta(underlyingToken, underlyingBefore, recipient);
        usdRefund = _refundDelta(usdToken, usdBefore, recipient);
        srRefund = _refundDelta(srToken, srBefore, recipient);
        jrRefund = _refundDelta(jrToken, jrBefore, recipient);
    }

    function _redeem(RedeemParams memory params) private returns (uint256 usdOut, uint256 underlyingOut) {
        IPairUsdVault usdVault = IPairUsdVault(params.usdVault);
        IPairUnderlyingVault underlyingVault = IPairUnderlyingVault(params.underlyingVault);
        IDexStrategy strategy = IDexStrategy(params.strategy);
        address controller = usdVault.perpController();
        if (controller != underlyingVault.perpController() || underlyingVault.isPerpSrVault()) {
            revert InvalidParamDefn();
        }
        IERC20 jrToken = IERC20(underlyingVault.perp());
        if (address(jrToken) != IPairController(controller).perpJr()) revert InvalidParamDefn();
        IERC20 srToken = IERC20(usdVault.perpSr());
        if (address(srToken) != IPairController(controller).perpSr()) revert InvalidParamDefn();
        IERC20 underlyingToken = IERC20(IPairController(controller).underlying());
        IERC20 usdToken = IERC20(usdVault.usd());

        uint256 underlyingBefore = underlyingToken.balanceOf(address(this));
        uint256 usdBefore = usdToken.balanceOf(address(this));
        uint256 srBefore = srToken.balanceOf(address(this));
        uint256 jrBefore = jrToken.balanceOf(address(this));

        if (params.healthCheck && !strategy.isHealthy()) _revertSelector(UNHEALTHY_SELECTOR);
        if (params.runUpkeep) usdVault.upkeep();

        uint256 srOut;
        uint256 jrOut;
        if (params.usdNotes != 0) {
            IERC20(params.usdVault).safeTransferFrom(msg.sender, address(this), params.usdNotes);
            (usdOut, srOut) = usdVault.redeem(params.usdNotes);
        }
        if (params.underlyingNotes != 0) {
            IERC20(params.underlyingVault).safeTransferFrom(msg.sender, address(this), params.underlyingNotes);
            (underlyingOut, jrOut) = underlyingVault.redeem(params.underlyingNotes);
        }

        if (srOut != 0 || jrOut != 0) {
            _approveExact(srToken, controller, srOut);
            _approveExact(jrToken, controller, jrOut);
            (uint256 redeemedUnderlying,,) = IPairController(controller).flashRedeem2(srOut, jrOut, 0);
            _clearApproval(srToken, controller);
            _clearApproval(jrToken, controller);
            underlyingOut += redeemedUnderlying;
        }

        if (params.underlyingToTrade != 0) {
            if (params.underlyingToTrade > underlyingOut) revert InvalidParamDefn();
            uint256 tradedUsd = _trade(strategy, underlyingToken, usdToken, params.underlyingToTrade);
            underlyingOut -= params.underlyingToTrade;
            usdOut += tradedUsd;
        } else if (usdOut > params.maxUsdRetained) {
            uint256 usdToTrade = usdOut - params.maxUsdRetained;
            uint256 tradedUnderlying = _trade(strategy, usdToken, underlyingToken, usdToTrade);
            usdOut = params.maxUsdRetained;
            underlyingOut += tradedUnderlying;
        }

        // Include partial fills and refunds from this call alone.
        usdOut = usdToken.balanceOf(address(this)) - usdBefore;
        underlyingOut = underlyingToken.balanceOf(address(this)) - underlyingBefore;
        if (srToken.balanceOf(address(this)) < srBefore || jrToken.balanceOf(address(this)) < jrBefore) {
            revert InvalidInput();
        }

        if (usdOut < params.minUsdOut || underlyingOut < params.minUnderlyingOut) revert SlippageTooHigh();
        (uint256 subDR, uint256 vmDR) = IPairController(controller).systemDeviations();
        if (subDR < params.minSubDr || subDR > params.maxSubDr || vmDR < params.minVmDr || vmDR > params.maxVmDr) {
            revert SlippageTooHigh();
        }

        if (usdOut != 0) usdToken.safeTransfer(msg.sender, usdOut);
        if (underlyingOut != 0) underlyingToken.safeTransfer(msg.sender, underlyingOut);
    }

    function _depositIntoVault(address vault, IERC20 base, IERC20 perp, uint256 baseMax, uint256 perpMax)
        private
        returns (uint256)
    {
        if (baseMax == 0 && perpMax == 0) return 0;
        uint256 beforeNotes = IERC20(vault).balanceOf(address(this));
        _approveExact(base, vault, baseMax);
        _approveExact(perp, vault, perpMax);
        IPairUsdVault(vault).deposit(baseMax, perpMax);
        _clearApproval(base, vault);
        _clearApproval(perp, vault);
        return IERC20(vault).balanceOf(address(this)) - beforeNotes;
    }

    function _trade(IDexStrategy strategy, IERC20 sellToken, IERC20 buyToken, uint256 amount)
        private
        returns (uint256)
    {
        _approveExact(sellToken, address(strategy), amount);
        uint256 beforeBuy = buyToken.balanceOf(address(this));
        strategy.trade(address(sellToken), address(buyToken), amount);
        _clearApproval(sellToken, address(strategy));
        return buyToken.balanceOf(address(this)) - beforeBuy;
    }

    function _approveExact(IERC20 token, address spender, uint256 amount) private {
        if (amount != 0) token.forceApprove(spender, amount);
    }

    function _clearApproval(IERC20 token, address spender) private {
        if (token.allowance(address(this), spender) != 0) token.forceApprove(spender, 0);
    }

    function _refundDelta(IERC20 token, uint256 beforeBalance, address recipient) private returns (uint256 amount) {
        amount = token.balanceOf(address(this)) - beforeBalance;
        if (amount != 0) token.safeTransfer(recipient, amount);
    }

    function _revertSelector(bytes4 selector) private pure {
        assembly ("memory-safe") {
            mstore(0, selector)
            revert(0, 4)
        }
    }
}
