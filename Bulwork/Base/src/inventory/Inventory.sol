// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {GPv2Order} from "./GPv2Order.sol";
import {IUsdVault} from "../interfaces/IUsdVault.sol";

interface IMorphoFlashLoan {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}

interface ICowFlashLoanRouter {
    function borrowerCallBack(bytes calldata data) external;
}

interface ISettlementDomain {
    function domainSeparator() external view returns (bytes32);
}

contract Inventory {
    using SafeERC20 for IERC20;

    error InvalidOrder(string reason);
    error InvalidParamDefn();
    error LoanInFlight();
    error NoLoanInFlight();
    error UnauthorizedCall();
    error UnexpectedLoanAmount();

    uint256 private constant WAD = 1e18;
    uint256 private constant USD_UNIT = 1e6;
    uint256 private constant UNDERLYING_UNIT = 1e8;
    uint256 private constant QUOTE_MARGIN_PERC = 1e16;

    uint32 public constant VALID_TO_BUFFER_SEC = 1_800;
    bytes32 public constant SALT_USD_IN = 0x15d3a6c4b1c30240b07591066dd953ce0f7cbcb243c25851528def1a41d4ceec;
    bytes32 public constant SALT_UNDERLYING_IN = 0x361fb3693e6619718e76fdb61d68ef35c8c9ef2a01f34da39ba8b4183feed1d5;

    bytes32 private constant LOAN_ACTIVE_SLOT = keccak256("cleanroom.inventory.loan.active");
    bytes32 private constant LOAN_TOKEN_SLOT = keccak256("cleanroom.inventory.loan.token");
    bytes32 private constant LOAN_AMOUNT_SLOT = keccak256("cleanroom.inventory.loan.amount");

    address public immutable vault;
    address public immutable usd;
    address public immutable underlying;
    address public immutable cowRouter;
    address public immutable settlement;
    address public immutable lender;
    address public immutable hooksTrampoline;
    address public immutable cowRelayer;
    address public immutable composableCow;

    constructor(
        address vault_,
        address usd_,
        address underlying_,
        address cowRouter_,
        address settlement_,
        address lender_,
        address hooksTrampoline_,
        address cowRelayer_,
        address composableCow_
    ) {
        if (
            vault_ == address(0) || usd_ == address(0) || underlying_ == address(0) || cowRouter_ == address(0)
                || settlement_ == address(0) || lender_ == address(0) || hooksTrampoline_ == address(0)
                || cowRelayer_ == address(0) || composableCow_ == address(0)
        ) revert InvalidParamDefn();

        if (IERC20Metadata(usd_).decimals() != 6 || IERC20Metadata(underlying_).decimals() != 8) {
            revert InvalidParamDefn();
        }

        vault = vault_;
        usd = usd_;
        underlying = underlying_;
        cowRouter = cowRouter_;
        settlement = settlement_;
        lender = lender_;
        hooksTrampoline = hooksTrampoline_;
        cowRelayer = cowRelayer_;
        composableCow = composableCow_;

        IERC20(usd_).forceApprove(vault_, type(uint256).max);
        IERC20(underlying_).forceApprove(vault_, type(uint256).max);
        IERC20(usd_).forceApprove(cowRelayer_, type(uint256).max);
        IERC20(underlying_).forceApprove(cowRelayer_, type(uint256).max);
    }

    function flashLoanAndCallBack(address lender_, address asset, uint256 amount, bytes calldata callBackData)
        external
    {
        if (msg.sender != cowRouter || lender_ != lender) revert UnauthorizedCall();
        if (_loanActive()) revert LoanInFlight();

        _setLoan(asset, amount, true);
        IMorphoFlashLoan(lender).flashLoan(asset, amount, callBackData);
        _setLoan(address(0), 0, false);

        _sweepToVault(usd);
        _sweepToVault(underlying);
    }

    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != lender) revert UnauthorizedCall();

        (address loanToken, uint256 loanAmount,) = _loanState();
        if (assets != loanAmount) revert UnexpectedLoanAmount();

        ICowFlashLoanRouter(cowRouter).borrowerCallBack(data);
        IERC20(loanToken).forceApprove(lender, assets);
    }

    function provideInventory(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut) external {
        if (msg.sender != hooksTrampoline) revert UnauthorizedCall();
        (address loanToken, uint256 loanAmount, bool active) = _loanState();
        if (!active) revert NoLoanInFlight();
        if (tokenIn != loanToken || amountIn != loanAmount) revert UnexpectedLoanAmount();

        IUsdVault(vault).swap(tokenIn, tokenOut, amountIn, amountOut);
    }

    function settleToVault(address token) external {
        if (token == vault) return;
        if (token != usd && token != underlying) {
            assembly {
                revert(0, 0)
            }
        }
        _sweepToVault(token);
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        GPv2Order.Data memory order = abi.decode(signature, (GPv2Order.Data));
        bytes32 orderHash = keccak256(
            abi.encodePacked(bytes2(0x1901), ISettlementDomain(settlement).domainSeparator(), GPv2Order.hash(order))
        );
        if (hash != orderHash) revert InvalidOrder("hash");
        _validateOrder(order);

        return 0x1626ba7e;
    }

    function getTradeableOrder(
        address owner,
        address sender,
        bytes32,
        bytes calldata staticInput,
        bytes calldata offchainInput
    ) external view returns (GPv2Order.Data memory order) {
        if (owner != address(this) || sender != settlement || offchainInput.length != 0) {
            revert InvalidOrder("direction");
        }
        (uint256 maxUnderlying, uint256 price, bool isMinting,,) = IUsdVault(vault).rebalanceCapacity();
        if (maxUnderlying == 0) revert InvalidOrder("no capacity");
        if (staticInput.length != 32 || price == 0) revert InvalidOrder("direction");

        address tokenIn = abi.decode(staticInput, (address));
        order.receiver = address(this);
        order.validTo = uint32(block.timestamp + VALID_TO_BUFFER_SEC);
        order.appData = bytes32(0);
        order.feeAmount = 0;
        order.partiallyFillable = false;
        order.sellTokenBalance = GPv2Order.BALANCE_ERC20;
        order.buyTokenBalance = GPv2Order.BALANCE_ERC20;

        if (isMinting) {
            if (tokenIn != underlying) revert InvalidOrder("direction");
            uint256 oracleUsdValue = Math.mulDiv(maxUnderlying, price, UNDERLYING_UNIT);
            uint256 maxUsdValue = Math.mulDiv(oracleUsdValue, WAD + QUOTE_MARGIN_PERC, WAD);
            order.sellToken = usd;
            order.buyToken = underlying;
            order.sellAmount = maxUsdValue / (WAD / USD_UNIT);
            order.buyAmount = maxUnderlying;
            order.kind = GPv2Order.KIND_BUY;
        } else {
            if (tokenIn != usd) revert InvalidOrder("direction");
            order.sellToken = underlying;
            order.buyToken = usd;
            order.sellAmount = Math.mulDiv(maxUnderlying, WAD - IUsdVault(vault).maxUsdDeviationPerc(), WAD);
            uint256 oracleUsdValue = Math.mulDiv(order.sellAmount, price, UNDERLYING_UNIT);
            uint256 minUsdValue = Math.mulDiv(oracleUsdValue, WAD - QUOTE_MARGIN_PERC, WAD);
            order.buyAmount = minUsdValue / (WAD / USD_UNIT);
            order.kind = GPv2Order.KIND_SELL;
        }
    }

    function verify(
        address,
        address,
        bytes32,
        bytes32,
        bytes32,
        bytes calldata staticInput,
        bytes calldata,
        GPv2Order.Data calldata order
    ) external view {
        if (staticInput.length != 32) revert InvalidOrder("direction");
        address tokenIn = abi.decode(staticInput, (address));
        bool redeemDirection = order.sellToken == underlying && order.buyToken == usd;
        bool mintDirection = order.sellToken == usd && order.buyToken == underlying;
        if ((tokenIn != usd || !redeemDirection) && (tokenIn != underlying || !mintDirection)) {
            revert InvalidOrder("direction");
        }
        _validateOrder(order);
    }

    function _validateOrder(GPv2Order.Data memory order) private view {
        if (order.receiver != address(this)) revert InvalidOrder("receiver");
        if (order.validTo < block.timestamp) revert InvalidOrder("expired");
        if (order.feeAmount != 0) revert InvalidOrder("fee");
        bool isRedeemOrder = order.kind == GPv2Order.KIND_SELL && order.sellToken == underlying && order.buyToken == usd;
        bool isMintOrder = order.kind == GPv2Order.KIND_BUY && order.sellToken == usd && order.buyToken == underlying;
        if (!isRedeemOrder && !isMintOrder) revert InvalidOrder("kind");
        if (order.partiallyFillable) revert InvalidOrder("partial");
        if (order.sellTokenBalance != GPv2Order.BALANCE_ERC20 || order.buyTokenBalance != GPv2Order.BALANCE_ERC20) {
            revert InvalidOrder("balance");
        }

        IUsdVault.SwapParams memory swapParams = IUsdVault.SwapParams({
            tokenIn: order.buyToken,
            tokenOut: order.sellToken,
            tokenInAmt: order.buyAmount,
            tokenOutAmt: order.sellAmount
        });
        if (!IUsdVault(vault).isAcceptable(swapParams)) revert InvalidOrder("price");
    }

    function _sweepToVault(address token) private {
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance != 0) IERC20(token).safeTransfer(vault, balance);
    }

    function _loanActive() private view returns (bool active) {
        bytes32 slot = LOAN_ACTIVE_SLOT;
        uint256 activeWord;
        assembly {
            activeWord := tload(slot)
        }
        active = activeWord != 0;
    }

    function _loanState() private view returns (address token, uint256 amount, bool active) {
        bytes32 activeSlot = LOAN_ACTIVE_SLOT;
        bytes32 tokenSlot = LOAN_TOKEN_SLOT;
        bytes32 amountSlot = LOAN_AMOUNT_SLOT;
        uint256 activeWord;
        uint256 tokenWord;
        assembly {
            activeWord := tload(activeSlot)
            tokenWord := tload(tokenSlot)
            amount := tload(amountSlot)
        }
        token = address(uint160(tokenWord));
        active = activeWord != 0;
    }

    function _setLoan(address token, uint256 amount, bool active) private {
        bytes32 activeSlot = LOAN_ACTIVE_SLOT;
        bytes32 tokenSlot = LOAN_TOKEN_SLOT;
        bytes32 amountSlot = LOAN_AMOUNT_SLOT;
        uint256 activeWord = active ? 1 : 0;
        uint256 tokenWord = uint256(uint160(token));
        assembly {
            tstore(activeSlot, activeWord)
            tstore(tokenSlot, tokenWord)
            tstore(amountSlot, amount)
        }
    }
}
