// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IUsdVault} from "../interfaces/IUsdVault.sol";
import {IDexStrategy} from "../interfaces/IDexStrategy.sol";

/// @notice Synchronous Base USD inventory. A fixed venue buys cbBTC from the
/// vault advance. It cannot choose the beneficiary, tokens, or spending cap.
contract BaseInventory is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error Unauthorized();
    error BadTerms();
    error Unsettled();

    event InventorySettled(uint256 indexed nonce, uint256 grossUsd, uint256 netUsd, uint256 underlyingIn);

    IUsdVault public immutable vault;
    IDexStrategy public immutable venue;
    address public immutable keeper;
    IERC20 public immutable usd;
    IERC20 public immutable btc;
    uint256 public nonce;

    struct Fill {
        uint256 usdBefore;
        uint256 btcBefore;
        uint256 gross;
        uint256 spend;
        uint256 sats;
    }

    Fill private pending;

    constructor(IUsdVault vault_, address keeper_) {
        if (keeper_ == address(0)) revert BadTerms();
        keeper = keeper_;
        vault = vault_;
        usd = IERC20(vault_.usd());
        btc = IERC20(vault_.underlying());
        venue = IDexStrategy(vault_.dexStrategy());
        if (venue.usd() != address(usd) || venue.underlying() != address(btc)) revert BadTerms();
    }

    function executeMint(uint256 id, uint256 gross, uint256 spend, uint256 sats, uint256 deadline)
        external
        nonReentrant
    {
        if (msg.sender != keeper) revert Unauthorized();
        if (
            id != nonce || block.timestamp > deadline || deadline > block.timestamp + 300 || spend == 0 || spend > gross
                || sats == 0 || address(venue) != vault.dexStrategy() || !venue.isHealthy()
        ) revert BadTerms();
        if (!vault.isAcceptable(IUsdVault.SwapParams(address(btc), address(usd), sats, gross))) revert BadTerms();
        (IUsdVault.SwapTerms memory terms,) = vault.maxAcceptableTerms();
        if (sats > terms.minTokenInAmt || gross > terms.maxTokenOutAmt) revert BadTerms();

        Fill memory fill = Fill(usd.balanceOf(address(this)), btc.balanceOf(address(this)), gross, spend, sats);
        nonce = id + 1;
        pending = fill;
        _place(id, sats, gross);
        if (pending.sats != 0 || btc.balanceOf(address(this)) != fill.btcBefore) revert Unsettled();
        uint256 refund = gross - spend;
        if (refund != 0) usd.safeTransfer(address(vault), refund);
        if (usd.balanceOf(address(this)) != fill.usdBefore) revert Unsettled();
        emit InventorySettled(id, gross, spend, sats);
    }

    function _place(uint256, uint256 sats, uint256 gross) internal virtual {
        vault.swap(address(btc), address(usd), sats, gross);
    }

    /// @dev The callback consumes the active order before making any external calls.
    function buyForVault() external virtual {
        _buy(false);
    }

    function _buy(bool pull) internal {
        if (msg.sender != address(vault)) revert Unauthorized();
        Fill memory fill = pending;
        if (fill.sats == 0) revert Unsettled();
        delete pending;
        if (usd.balanceOf(address(this)) != fill.usdBefore + fill.gross) revert Unsettled();
        usd.forceApprove(address(venue), fill.spend);
        uint256 received = venue.trade(address(usd), address(btc), fill.spend);
        usd.forceApprove(address(venue), 0);
        if (
            received != fill.sats || btc.balanceOf(address(this)) != fill.btcBefore + fill.sats
                || usd.balanceOf(address(this)) != fill.usdBefore + fill.gross - fill.spend
        ) revert Unsettled();
        if (pull) btc.forceApprove(address(vault), fill.sats);
        else btc.safeTransfer(address(vault), fill.sats);
    }
}

interface ICallbackMarket {
    function swap(
        address payToken,
        address receiveToken,
        uint256 payAmount,
        uint256 receiveAmount,
        bytes calldata ticket
    ) external;
}

/// @dev Local Base uses the five-argument vault call. Only the current order can authorize a pull.
contract SessionInventory is BaseInventory {
    using SafeERC20 for IERC20;

    constructor(IUsdVault target, address operator) BaseInventory(target, operator) {
        if (block.chainid != 31337) revert BadTerms();
    }

    function _place(uint256 id, uint256 sats, uint256 gross) internal override {
        ICallbackMarket(address(vault)).swap(address(btc), address(usd), sats, gross, abi.encode(id));
        if (btc.allowance(address(this), address(vault)) != 0) revert Unsettled();
    }

    function buyForVault() external pure override {
        revert Unauthorized();
    }

    struct Sale {
        uint256 sats;
        uint256 proceeds;
        uint256 btcStart;
        uint256 usdStart;
    }

    Sale private sale;
    event InventoryRedeemed(uint256 indexed nonce, uint256 sats, uint256 usdc);

    /// @notice Sell a quoted cbBTC lot after the vault has redeemed its senior units.
    /// The venue and destination are fixed. All proceeds go back to the vault.
    function executeRedeem(uint256 id, uint256 sats, uint256 usdc, uint256 deadline) external nonReentrant {
        if (msg.sender != keeper) revert Unauthorized();
        if (
            id != nonce || block.timestamp > deadline || deadline > block.timestamp + 300 || sats == 0 || usdc == 0
                || address(venue) != vault.dexStrategy() || !venue.isHealthy()
        ) revert BadTerms();
        (, IUsdVault.SwapTerms memory terms) = vault.maxAcceptableTerms();
        if (
            terms.tokenIn != address(usd) || terms.tokenOut != address(btc) || sats > terms.maxTokenOutAmt
                || !vault.isAcceptable(IUsdVault.SwapParams(address(usd), address(btc), usdc, sats))
        ) revert BadTerms();
        Sale memory request = Sale(sats, usdc, btc.balanceOf(address(this)), usd.balanceOf(address(this)));
        sale = request;
        nonce = id + 1;
        ICallbackMarket(address(vault)).swap(address(usd), address(btc), usdc, sats, abi.encode(id));
        if (
            sale.sats != 0 || btc.balanceOf(address(this)) != request.btcStart
                || usd.balanceOf(address(this)) != request.usdStart || usd.allowance(address(this), address(vault)) != 0
        ) revert Unsettled();
        emit InventoryRedeemed(id, sats, usdc);
    }

    function _sell() private {
        Sale memory f = sale;
        delete sale;
        if (btc.balanceOf(address(this)) != f.btcStart + f.sats || usd.balanceOf(address(this)) != f.usdStart) {
            revert Unsettled();
        }
        btc.forceApprove(address(venue), f.sats);
        uint256 actual = venue.trade(address(btc), address(usd), f.sats);
        btc.forceApprove(address(venue), 0);
        if (
            actual != f.proceeds || usd.balanceOf(address(this)) != f.usdStart + actual
                || btc.balanceOf(address(this)) != f.btcStart
        ) revert Unsettled();
        usd.forceApprove(address(vault), actual);
    }

    function onSwap(bytes calldata ticket) external {
        if (msg.sender != address(vault)) revert Unauthorized();
        if (ticket.length != 32 || nonce == 0 || abi.decode(ticket, (uint256)) != nonce - 1) revert BadTerms();
        if (sale.sats != 0) _sell();
        else _buy(true);
    }
}
