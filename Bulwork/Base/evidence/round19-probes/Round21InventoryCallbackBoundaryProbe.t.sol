// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Inventory} from "../../src/inventory/Inventory.sol";

interface IRound21Inventory {
    function flashLoanAndCallBack(address lender, address asset, uint256 amount, bytes calldata callbackData) external;
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external;
    function provideInventory(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut) external;
}

contract Round21InventoryCallbackBoundaryProbe is Test {
    address private constant TARGET = 0x7f3D9cA062371429666018E949FbCB39fa602e25;
    address private constant VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;
    address private constant USD = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant UNDERLYING = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant COW_ROUTER = 0x9da8B48441583a2b93e2eF8213aAD0EC0b392C69;
    address private constant SETTLEMENT = 0x9008D19f58AAbD9eD0D60971565AA8510560ab41;
    address private constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address private constant HOOKS = 0x60Bf78233f48eC42eE3F101b9a05eC7878728006;
    address private constant RELAYER = 0xC92E8bdf79f0507f65a392b0ab4667716BFE0110;
    address private constant COMPOSABLE_COW = 0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74;
    address private constant RANDOM = address(0xBEEF);
    address private constant UNSUPPORTED = address(0xCAFE);
    uint256 private constant PINNED_BLOCK = 54_990_962;

    Inventory private local;

    function setUp() public {
        string memory rpcUrl = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpcUrl, PINNED_BLOCK);
        local = new Inventory(VAULT, USD, UNDERLYING, COW_ROUTER, SETTLEMENT, MORPHO, HOOKS, RELAYER, COMPOSABLE_COW);
    }

    function testWrongCallerFlashLoanBoundaryMatchesTarget() public {
        _compare(
            "flash_random_caller",
            RANDOM,
            abi.encodeCall(IRound21Inventory.flashLoanAndCallBack, (MORPHO, USD, 1, bytes("")))
        );
    }

    function testWrongLenderFlashLoanBoundaryMatchesTarget() public {
        _compare(
            "flash_wrong_lender",
            COW_ROUTER,
            abi.encodeCall(IRound21Inventory.flashLoanAndCallBack, (RANDOM, USD, 1, bytes("")))
        );
    }

    function testZeroAmountFlashLoanBoundaryMatchesTarget() public {
        _compare(
            "flash_zero_amount",
            COW_ROUTER,
            abi.encodeCall(IRound21Inventory.flashLoanAndCallBack, (MORPHO, USD, 0, bytes("")))
        );
    }

    function testUnsupportedAssetFlashLoanBoundaryMatchesTarget() public {
        _compare(
            "flash_unsupported_asset",
            COW_ROUTER,
            abi.encodeCall(IRound21Inventory.flashLoanAndCallBack, (MORPHO, UNSUPPORTED, 1, bytes("")))
        );
    }

    function testWrongCallerMorphoCallbackBoundaryMatchesTarget() public {
        _compare(
            "morpho_random_caller", RANDOM, abi.encodeCall(IRound21Inventory.onMorphoFlashLoan, (uint256(1), bytes("")))
        );
    }

    function testNoLoanMorphoZeroAmountBoundaryMatchesTarget() public {
        _compare(
            "morpho_no_loan_zero", MORPHO, abi.encodeCall(IRound21Inventory.onMorphoFlashLoan, (uint256(0), bytes("")))
        );
    }

    function testNoLoanMorphoNonzeroAmountBoundaryMatchesTarget() public {
        _compare(
            "morpho_no_loan_nonzero",
            MORPHO,
            abi.encodeCall(IRound21Inventory.onMorphoFlashLoan, (uint256(1), bytes("")))
        );
    }

    function testWrongCallerProvideBoundaryMatchesTarget() public {
        _compare(
            "provide_random_caller",
            RANDOM,
            abi.encodeCall(IRound21Inventory.provideInventory, (USD, UNDERLYING, uint256(1), uint256(1)))
        );
    }

    function testNoLoanProvideBoundaryMatchesTarget() public {
        _compare(
            "provide_no_loan",
            HOOKS,
            abi.encodeCall(IRound21Inventory.provideInventory, (USD, UNDERLYING, uint256(1), uint256(1)))
        );
    }

    function _compare(string memory label, address caller, bytes memory payload) private {
        uint256 snapshot = vm.snapshotState();
        vm.prank(caller);
        (bool targetSuccess, bytes memory targetResult) = TARGET.call(payload);
        require(vm.revertToState(snapshot), "restore target call state");

        vm.prank(caller);
        (bool localSuccess, bytes memory localResult) = address(local).call(payload);

        emit log_named_string("case", label);
        emit log_named_string("target", vm.toString(targetResult));
        emit log_named_string("local", vm.toString(localResult));
        assertEq(localSuccess, targetSuccess, string.concat(label, ": success"));
        assertEq(keccak256(localResult), keccak256(targetResult), string.concat(label, ": returndata"));
    }
}
