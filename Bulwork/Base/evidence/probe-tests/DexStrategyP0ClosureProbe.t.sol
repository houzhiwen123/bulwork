// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {UniswapV3DexStrategy} from "../../src/strategy/UniswapV3DexStrategy.sol";

interface IERC20DexP0 {
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface ITargetDexP0 {
    function isHealthy() external view returns (bool);
    function referencePrice(address sellToken, address buyToken) external view returns (uint256);
    function quote(address sellToken, address buyToken, uint256 sellAmt) external view returns (uint256);
    function maxFillable(address sellToken, address buyToken, uint256 maxSellAmt, uint256 minBuyAmt)
        external
        view
        returns (uint256 sellAmt, uint256 buyAmt);
    function trade(address sellToken, address buyToken, uint256 sellAmt) external returns (uint256 buyAmt);
}

interface IUniswapV3PoolDexP0 {
    function liquidity() external view returns (uint128);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

contract DexStrategyP0ClosureProbe is Test {
    address private constant TARGET = 0xE0fC0566ADCD6b83149874619A1FAFdF3345144f;
    address private constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant POOL = 0xfBB6Eed8e7aa03B138556eeDaF5D271A5E1e43ef;
    address private constant NATURAL_HOLDER = 0x11649A794F918508027765F6280c1b396EE59F8F;
    address private constant UNKNOWN = address(0xBEEF);

    bytes32 private constant EXIT_TX = 0xaf7d86860fa149f0fdddb186f74753dc2b912294c7e4f4b1b8930934fe7144ab;
    bytes32 private constant STRATEGY_CODEHASH = 0x5179730df56d2d569376affd12ff8014ac2c7d9940dca3b78cb9dc22db5d5302;

    bytes4 private constant UNSUPPORTED_PAIR = bytes4(keccak256("UnsupportedPair()"));

    ITargetDexP0 private target;
    UniswapV3DexStrategy private local;

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), EXIT_TX);
        assertEq(block.chainid, 8453);
        assertEq(block.number, 53_243_583);
        assertEq(TARGET.codehash, STRATEGY_CODEHASH);
        target = ITargetDexP0(TARGET);
        local = new UniswapV3DexStrategy(USDC, CBBTC, POOL, 200_000_000_000);
    }

    function testTargetInvalidAssetAndUnsupportedPairMatrix() public {
        address[7] memory sellTokens = [USDC, CBBTC, address(0), USDC, UNKNOWN, CBBTC, UNKNOWN];
        address[7] memory buyTokens = [USDC, CBBTC, USDC, address(0), CBBTC, UNKNOWN, UNKNOWN];
        for (uint256 i; i < sellTokens.length; ++i) {
            _assertEntryMatrix(sellTokens[i], buyTokens[i], UNSUPPORTED_PAIR);
        }
    }

    function testTargetZeroLiquidityQuoteAndMaxFillable() public {
        vm.mockCall(POOL, abi.encodeWithSelector(IUniswapV3PoolDexP0.liquidity.selector), abi.encode(uint128(0)));

        assertFalse(target.isHealthy());
        assertEq(target.quote(USDC, CBBTC, 1_000_000), 0);
        (uint256 positiveSell, uint256 positiveBuy) = target.maxFillable(USDC, CBBTC, 1_000_000, 0);
        assertEq(positiveSell, 1_000_000);
        assertEq(positiveBuy, 0);
        assertEq(target.quote(USDC, CBBTC, 0), 0);
        (uint256 sellAmt, uint256 buyAmt) = target.maxFillable(USDC, CBBTC, 0, 1);
        assertEq(sellAmt, 0);
        assertEq(buyAmt, 0);

        vm.prank(NATURAL_HOLDER);
        IERC20DexP0(USDC).approve(TARGET, type(uint256).max);
        vm.mockCall(POOL, abi.encodeWithSelector(IUniswapV3PoolDexP0.swap.selector), abi.encode(int256(0), int256(0)));
        vm.prank(NATURAL_HOLDER);
        assertEq(target.trade(USDC, CBBTC, 0), 0);
    }

    function testTargetAndLocalMaxFillableMatch256DeterministicVectors() public view {
        for (uint256 i; i < 256; ++i) {
            uint256 seed = uint256(keccak256(abi.encode("DEX_P0", i)));
            bool usdToUnderlying = i % 2 == 0;
            address sellToken = usdToUnderlying ? USDC : CBBTC;
            address buyToken = usdToUnderlying ? CBBTC : USDC;
            uint256 maxSell = 1 + seed % (usdToUnderlying ? uint256(10_000_000_000_000) : uint256(10_000_000_000));
            uint256 fullQuote = target.quote(sellToken, buyToken, maxSell);
            uint256 minBuy = _minimumFor(seed, fullQuote);

            (uint256 targetSell, uint256 targetBuy) = target.maxFillable(sellToken, buyToken, maxSell, minBuy);
            (uint256 localSell, uint256 localBuy) = local.maxFillable(sellToken, buyToken, maxSell, minBuy);
            assertEq(localSell, targetSell, "sell amount");
            assertEq(localBuy, targetBuy, "buy amount");
        }
    }

    function testTargetTradeRefundsSyntheticPartialFillInBothDirections() public {
        vm.startPrank(NATURAL_HOLDER);
        IERC20DexP0(USDC).approve(TARGET, type(uint256).max);
        IERC20DexP0(USDC).approve(address(local), type(uint256).max);
        IERC20DexP0(CBBTC).approve(TARGET, type(uint256).max);
        IERC20DexP0(CBBTC).approve(address(local), type(uint256).max);
        vm.stopPrank();

        uint256 rootSnapshot = vm.snapshotState();
        _assertPartialTrade(USDC, CBBTC, 1_000_000, 400_000, 500, true);
        assertTrue(vm.revertToState(rootSnapshot));
        vm.clearMockedCalls();

        vm.prank(NATURAL_HOLDER);
        uint256 acquired = target.trade(USDC, CBBTC, 1_000_000);
        assertGt(acquired, 1_000);
        _assertPartialTrade(CBBTC, USDC, 1_000, 400, 320_000, false);
    }

    function _assertEntryMatrix(address sellToken, address buyToken, bytes4 expected) private {
        bytes[4] memory calls = _entryCalls(sellToken, buyToken);
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory result) = TARGET.call(calls[i]);
            if (expected == bytes4(0)) {
                assertTrue(ok, "recognized pair");
            } else {
                assertFalse(ok, "invalid pair succeeded");
                assertEq(_selector(result), expected, "invalid pair selector");
            }
        }
    }

    function _entryCalls(address sellToken, address buyToken) private pure returns (bytes[4] memory calls) {
        calls = [
            abi.encodeCall(ITargetDexP0.referencePrice, (sellToken, buyToken)),
            abi.encodeCall(ITargetDexP0.quote, (sellToken, buyToken, uint256(1))),
            abi.encodeCall(ITargetDexP0.maxFillable, (sellToken, buyToken, uint256(1), uint256(0))),
            abi.encodeCall(ITargetDexP0.trade, (sellToken, buyToken, uint256(0)))
        ];
    }

    function _assertPartialTrade(
        address sellToken,
        address buyToken,
        uint256 requested,
        uint256 spent,
        uint256 bought,
        bool zeroForOne
    ) private {
        int256 amount0 = zeroForOne ? int256(spent) : -int256(bought);
        int256 amount1 = zeroForOne ? -int256(bought) : int256(spent);
        bytes memory swapResult = abi.encode(amount0, amount1);
        bytes memory selectorOnly = abi.encodeWithSelector(IUniswapV3PoolDexP0.swap.selector);
        vm.mockCall(POOL, selectorOnly, swapResult);

        uint256 snapshot = vm.snapshotState();
        uint256 targetBefore = IERC20DexP0(sellToken).balanceOf(NATURAL_HOLDER);
        vm.prank(NATURAL_HOLDER);
        uint256 targetBuy = target.trade(sellToken, buyToken, requested);
        uint256 targetSpent = targetBefore - IERC20DexP0(sellToken).balanceOf(NATURAL_HOLDER);
        assertEq(targetBuy, bought, "target partial output");
        assertEq(targetSpent, spent, "target partial refund");

        assertTrue(vm.revertToState(snapshot));
        vm.clearMockedCalls();
        vm.mockCall(POOL, selectorOnly, swapResult);

        uint256 localBefore = IERC20DexP0(sellToken).balanceOf(NATURAL_HOLDER);
        vm.prank(NATURAL_HOLDER);
        uint256 localBuy = local.trade(sellToken, buyToken, requested);
        uint256 localSpent = localBefore - IERC20DexP0(sellToken).balanceOf(NATURAL_HOLDER);
        assertEq(localBuy, targetBuy, "local/target partial output");
        assertEq(localSpent, targetSpent, "local/target partial refund");
        vm.clearMockedCalls();
    }

    function _minimumFor(uint256 seed, uint256 quoteOut) private pure returns (uint256) {
        uint256 mode = seed % 5;
        if (mode == 0) return 0;
        if (mode == 1) return quoteOut;
        if (mode == 2) return quoteOut + 1;
        if (mode == 3) return quoteOut + Math.max(uint256(1), quoteOut / 1_000);
        return quoteOut * 2;
    }

    function _selector(bytes memory result) private pure returns (bytes4 selector) {
        if (result.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            selector := mload(add(result, 32))
        }
    }
}
