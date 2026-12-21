// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {Inventory} from "../../src/inventory/Inventory.sol";
import {GPv2Order} from "../../src/inventory/GPv2Order.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract InventoryUnitSettlement {
    function domainSeparator() external pure returns (bytes32) {
        return keccak256("settlement domain");
    }
}

contract InventoryUnitVault {
    struct PerpState {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
    }

    struct SystemState {
        PerpState perpSr;
        PerpState perpJr;
    }

    MockERC20 public immutable usd;
    MockERC20 public immutable underlying;
    bool public acceptable = true;
    uint256 public capacity;
    uint256 public price = 77_368_295_716_600_000_000_000;
    bool public minting;

    constructor(address usd_, address underlying_) {
        usd = MockERC20(usd_);
        underlying = MockERC20(underlying_);
    }

    function setCapacity(uint256 capacity_, bool minting_) external {
        capacity = capacity_;
        minting = minting_;
    }

    function setAcceptable(bool value) external {
        acceptable = value;
    }

    function maxUsdDeviationPerc() external pure returns (uint256) {
        return 5e15;
    }

    function rebalanceCapacity() external view returns (uint256, uint256, bool, uint256, SystemState memory) {
        return (capacity, price, minting, 0, SystemState(PerpState(0, 0, 0), PerpState(0, 0, 0)));
    }

    function isAcceptable(InventorySwapParams calldata) external view returns (bool) {
        return acceptable;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut) external {
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenOut).transfer(msg.sender, amountOut);
    }
}

struct InventorySwapParams {
    address tokenIn;
    address tokenOut;
    uint256 tokenInAmt;
    uint256 tokenOutAmt;
}

contract InventoryUnitMorpho {
    function flashLoan(address token, uint256 amount, bytes calldata data) external {
        IERC20(token).transfer(msg.sender, amount);
        Inventory(msg.sender).onMorphoFlashLoan(amount, data);
        IERC20(token).transferFrom(msg.sender, address(this), amount);
    }
}

contract InventoryUnitHook {
    function provide(address inventory, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)
        external
    {
        Inventory(inventory).provideInventory(tokenIn, tokenOut, amountIn, amountOut);
    }
}

contract InventoryUnitRouter {
    Inventory public inventory;
    InventoryUnitHook public hook;
    MockERC20 public usd;
    address public underlying;
    uint256 public amount;

    function configure(Inventory inventory_, InventoryUnitHook hook_, MockERC20 usd_, address underlying_) external {
        inventory = inventory_;
        hook = hook_;
        usd = usd_;
        underlying = underlying_;
        amount = 100;
    }

    function borrowerCallBack(bytes calldata data) external {
        uint256 mode = abi.decode(data, (uint256));
        if (mode == 2) {
            inventory.flashLoanAndCallBack(inventory.lender(), address(usd), amount, bytes(""));
            return;
        }

        uint256 amountIn = mode == 1 ? amount - 1 : amount;
        hook.provide(address(inventory), address(usd), underlying, amountIn, 40);
        if (mode == 0) usd.mint(address(inventory), 150);
    }
}

contract InventoryUnitTest is Test {
    address private constant RELAYER = address(0xC0A1);
    address private constant COMPOSABLE_COW = address(0xC0A2);

    MockERC20 private usd;
    MockERC20 private underlying;
    InventoryUnitVault private vault;
    InventoryUnitSettlement private settlement;
    InventoryUnitMorpho private morpho;
    InventoryUnitHook private hook;
    InventoryUnitRouter private router;
    Inventory private inventory;

    function setUp() public {
        usd = new MockERC20("USD", "USD", 6);
        underlying = new MockERC20("Underlying", "UND", 8);
        vault = new InventoryUnitVault(address(usd), address(underlying));
        settlement = new InventoryUnitSettlement();
        morpho = new InventoryUnitMorpho();
        hook = new InventoryUnitHook();
        router = new InventoryUnitRouter();
        inventory = new Inventory(
            address(vault),
            address(usd),
            address(underlying),
            address(router),
            address(settlement),
            address(morpho),
            address(hook),
            RELAYER,
            COMPOSABLE_COW
        );
        router.configure(inventory, hook, usd, address(underlying));
        usd.mint(address(morpho), 1_000);
        usd.mint(address(vault), 1_000);
        underlying.mint(address(vault), 1_000);
    }

    function testInventoryRejectsMismatchedDeploymentUnits() public {
        MockERC20 wrong = new MockERC20("Other", "OTHER", 18);
        vm.expectRevert(Inventory.InvalidParamDefn.selector);
        new Inventory(
            address(vault),
            address(wrong),
            address(underlying),
            address(router),
            address(settlement),
            address(morpho),
            address(hook),
            RELAYER,
            COMPOSABLE_COW
        );
        vm.expectRevert(Inventory.InvalidParamDefn.selector);
        new Inventory(
            address(vault),
            address(usd),
            address(wrong),
            address(router),
            address(settlement),
            address(morpho),
            address(hook),
            RELAYER,
            COMPOSABLE_COW
        );
    }

    function testConstructorApprovalsAndPermissionlessSurplusSweep() public {
        assertEq(usd.allowance(address(inventory), address(vault)), type(uint256).max);
        assertEq(underlying.allowance(address(inventory), address(vault)), type(uint256).max);
        assertEq(usd.allowance(address(inventory), RELAYER), type(uint256).max);
        assertEq(underlying.allowance(address(inventory), RELAYER), type(uint256).max);

        usd.mint(address(inventory), 30);
        underlying.mint(address(inventory), 40);
        inventory.settleToVault(address(usd));
        inventory.settleToVault(address(underlying));
        assertEq(usd.balanceOf(address(vault)), 1_030);
        assertEq(underlying.balanceOf(address(vault)), 1_040);
    }

    function testSettleToVaultVaultIsNoopAndZeroAddressReverts() public {
        usd.mint(address(inventory), 30);
        inventory.settleToVault(address(vault));
        assertEq(usd.balanceOf(address(inventory)), 30);
        vm.expectRevert();
        inventory.settleToVault(address(0));
    }

    function testLoanCallbackStateAmountMismatchAndAtomicRollback() public {
        vm.expectRevert(Inventory.UnauthorizedCall.selector);
        inventory.provideInventory(address(usd), address(underlying), 100, 40);

        vm.expectRevert(Inventory.UnauthorizedCall.selector);
        inventory.flashLoanAndCallBack(address(morpho), address(usd), 100, abi.encode(false));

        vm.expectRevert(Inventory.UnexpectedLoanAmount.selector);
        vm.prank(address(router));
        inventory.flashLoanAndCallBack(address(morpho), address(usd), 100, abi.encode(true));

        assertEq(usd.balanceOf(address(morpho)), 1_000);
        assertEq(usd.balanceOf(address(inventory)), 0);
        assertEq(usd.balanceOf(address(vault)), 1_000);
    }

    function testFlashLoanSurplusIsRepaidAndSweptAtomically() public {
        vm.prank(address(router));
        inventory.flashLoanAndCallBack(address(morpho), address(usd), 100, abi.encode(false));

        assertEq(usd.balanceOf(address(morpho)), 1_000);
        assertEq(usd.balanceOf(address(vault)), 1_150);
        assertEq(usd.balanceOf(address(inventory)), 0);
        assertEq(underlying.balanceOf(address(vault)), 1_000);
        assertEq(underlying.balanceOf(address(inventory)), 0);
    }

    function testNestedFlashLoanUsesDedicatedErrorAndRollsBack() public {
        uint256 morphoBalanceBefore = usd.balanceOf(address(morpho));
        uint256 vaultBalanceBefore = usd.balanceOf(address(vault));
        uint256 allowanceBefore = usd.allowance(address(inventory), address(morpho));

        vm.prank(address(router));
        vm.expectRevert(Inventory.LoanInFlight.selector);
        inventory.flashLoanAndCallBack(address(morpho), address(usd), 100, abi.encode(uint256(2)));

        assertEq(usd.balanceOf(address(morpho)), morphoBalanceBefore);
        assertEq(usd.balanceOf(address(vault)), vaultBalanceBefore);
        assertEq(usd.balanceOf(address(inventory)), 0);
        assertEq(usd.allowance(address(inventory), address(morpho)), allowanceBefore);

        vm.prank(address(router));
        inventory.flashLoanAndCallBack(address(morpho), address(usd), 100, abi.encode(false));
        assertEq(usd.balanceOf(address(morpho)), morphoBalanceBefore);
        assertEq(usd.balanceOf(address(vault)), vaultBalanceBefore + 150);
    }

    function testSignatureUsesErc20MarkersNotInventoryBalancesAndAllowsUint32Max() public view {
        GPv2Order.Data memory order = _validOrder();
        order.validTo = type(uint32).max;
        bytes32 hash = _orderHash(order);
        assertEq(inventory.isValidSignature(hash, abi.encode(order)), bytes4(0x1626ba7e));
        assertEq(usd.balanceOf(address(inventory)), 0);
        assertEq(underlying.balanceOf(address(inventory)), 0);
    }

    function testSignatureAcceptsObservedMintOrderKindAndDirection() public view {
        GPv2Order.Data memory order = _validOrder();
        order.sellToken = address(usd);
        order.buyToken = address(underlying);
        order.sellAmount = 3_390_111_185;
        order.buyAmount = 4_316_589;
        order.kind = keccak256("buy");
        assertEq(inventory.isValidSignature(_orderHash(order), abi.encode(order)), bytes4(0x1626ba7e));
    }

    function testSignatureRejectsPastExpiryAndNonErc20BalanceMarker() public {
        GPv2Order.Data memory order = _validOrder();
        order.validTo = uint32(block.timestamp - 1);
        bytes32 hash = _orderHash(order);
        vm.expectRevert(abi.encodeWithSelector(Inventory.InvalidOrder.selector, "expired"));
        inventory.isValidSignature(hash, abi.encode(order));

        order = _validOrder();
        order.sellTokenBalance = bytes32(0);
        hash = _orderHash(order);
        vm.expectRevert(abi.encodeWithSelector(Inventory.InvalidOrder.selector, "balance"));
        inventory.isValidSignature(hash, abi.encode(order));
    }

    function testVerifyUsesStaticDirectionAndValidatesProposedOrder() public {
        GPv2Order.Data memory order = _validOrder();
        inventory.verify(
            address(0xBEEF),
            address(0xCAFE),
            bytes32(uint256(1)),
            bytes32(uint256(2)),
            bytes32(uint256(3)),
            abi.encode(address(usd)),
            hex"01",
            order
        );

        order.appData = bytes32(uint256(1));
        inventory.verify(
            address(0), address(0), bytes32(0), bytes32(0), bytes32(0), abi.encode(address(usd)), bytes(""), order
        );

        order.sellAmount += 1;
        vault.setAcceptable(false);
        vm.expectRevert(abi.encodeWithSelector(Inventory.InvalidOrder.selector, "price"));
        inventory.verify(
            address(0), address(0), bytes32(0), bytes32(0), bytes32(0), abi.encode(address(usd)), bytes(""), order
        );

        order.sellAmount -= 1;
        vault.setAcceptable(true);
        vm.expectRevert(abi.encodeWithSelector(Inventory.InvalidOrder.selector, "direction"));
        inventory.verify(
            address(0),
            address(0),
            bytes32(0),
            bytes32(0),
            bytes32(0),
            abi.encode(address(underlying)),
            bytes(""),
            order
        );
    }

    function testVerifyAcceptsObservedMintDirection() public view {
        GPv2Order.Data memory order = _validOrder();
        order.sellToken = address(usd);
        order.buyToken = address(underlying);
        order.sellAmount = 3_390_111_185;
        order.buyAmount = 4_316_589;
        order.kind = keccak256("buy");
        inventory.verify(
            address(0),
            address(0),
            bytes32(0),
            bytes32(0),
            bytes32(0),
            abi.encode(address(underlying)),
            bytes(""),
            order
        );
    }

    function testGetTradeableOrderUsesObservedStaticInputAndNoCapacityRevert() public {
        vault.setCapacity(960_289, false);
        GPv2Order.Data memory order = inventory.getTradeableOrder(
            address(inventory), address(settlement), bytes32(0), abi.encode(address(usd)), bytes("")
        );
        assertEq(order.sellToken, address(underlying));
        assertEq(order.buyToken, address(usd));
        assertEq(order.sellAmount, 955_487);
        assertEq(order.buyAmount, 731_851_567);

        vault.setCapacity(0, false);
        vm.expectRevert(abi.encodeWithSelector(Inventory.InvalidOrder.selector, "no capacity"));
        inventory.getTradeableOrder(
            address(inventory), address(settlement), bytes32(0), abi.encode(address(usd)), bytes("")
        );
    }

    function _validOrder() private view returns (GPv2Order.Data memory order) {
        order = GPv2Order.Data({
            sellToken: address(underlying),
            buyToken: address(usd),
            receiver: address(inventory),
            sellAmount: 955_487,
            buyAmount: 731_851_567,
            validTo: uint32(block.timestamp + 1),
            appData: bytes32(0),
            feeAmount: 0,
            kind: keccak256("sell"),
            partiallyFillable: false,
            sellTokenBalance: keccak256("erc20"),
            buyTokenBalance: keccak256("erc20")
        });
    }

    function _orderHash(GPv2Order.Data memory order) private view returns (bytes32) {
        return keccak256(abi.encodePacked(bytes2(0x1901), settlement.domainSeparator(), GPv2Order.hash(order)));
    }
}
