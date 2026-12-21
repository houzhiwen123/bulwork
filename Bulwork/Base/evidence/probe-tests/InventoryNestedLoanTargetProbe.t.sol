// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Inventory} from "../../src/inventory/Inventory.sol";

interface IInventoryNestedLoanProbe {
    function flashLoanAndCallBack(address lender, address asset, uint256 amount, bytes calldata callbackData)
        external;
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external;
    function provideInventory(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut) external;
}

contract SyntheticMorphoNestedDriver {
    function flashLoan(address, uint256 assets, bytes calldata data) external {
        IInventoryNestedLoanProbe(msg.sender).onMorphoFlashLoan(assets, data);
    }
}

contract SyntheticNestedCaller {
    function callNested(address inventory, address lender, address asset, uint256 amount) external {
        IInventoryNestedLoanProbe(inventory).flashLoanAndCallBack(lender, asset, amount, bytes(""));
    }
}

contract SyntheticCowRouterNestedDriver {
    function borrowerCallBack(bytes calldata data) external {
        (uint8 mode, address lender, address asset, uint256 amount, address helper) =
            abi.decode(data, (uint8, address, address, uint256, address));

        if (mode == 0) {
            IInventoryNestedLoanProbe(msg.sender).flashLoanAndCallBack(lender, asset, amount, bytes(""));
        } else if (mode == 1) {
            IInventoryNestedLoanProbe(msg.sender).flashLoanAndCallBack(address(0xDEAD), asset, amount, bytes(""));
        } else {
            SyntheticNestedCaller(helper).callNested(msg.sender, lender, asset, amount);
        }
    }
}

/// @notice Synthetic-fork probe: target storage and balances are untouched. Only the public
///         Morpho/CoW callback addresses are replaced on the local fork with stateless drivers so
///         an otherwise-unreachable active-loan state can be exercised deterministically.
contract InventoryNestedLoanTargetProbe is Test {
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
    uint256 private constant PINNED_BLOCK = 54_990_962;

    bytes4 private constant LOAN_IN_FLIGHT = bytes4(keccak256("LoanInFlight()"));
    bytes4 private constant NO_LOAN_IN_FLIGHT = bytes4(keccak256("NoLoanInFlight()"));
    bytes4 private constant UNAUTHORIZED_CALL = bytes4(keccak256("UnauthorizedCall()"));

    SyntheticNestedCaller private helper;
    Inventory private local;
    bytes32 private targetCodehash;
    bytes32 private morphoCodehash;
    bytes32 private cowRouterCodehash;

    function setUp() public {
        string memory rpcUrl = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpcUrl, PINNED_BLOCK);

        targetCodehash = TARGET.codehash;
        morphoCodehash = MORPHO.codehash;
        cowRouterCodehash = COW_ROUTER.codehash;

        SyntheticMorphoNestedDriver morphoDriver = new SyntheticMorphoNestedDriver();
        SyntheticCowRouterNestedDriver routerDriver = new SyntheticCowRouterNestedDriver();
        helper = new SyntheticNestedCaller();
        vm.etch(MORPHO, address(morphoDriver).code);
        vm.etch(COW_ROUTER, address(routerDriver).code);
        local = new Inventory(VAULT, USD, UNDERLYING, COW_ROUTER, SETTLEMENT, MORPHO, HOOKS, RELAYER, COMPOSABLE_COW);
    }

    function testTargetValidNestedRequestUsesLoanInFlight() public {
        _compareTargetAndLocal(0, LOAN_IN_FLIGHT, "valid nested");
        _logVersionLock();
    }

    function testTargetNestedWrongLenderPrioritizesUnauthorized() public {
        _compareTargetAndLocal(1, UNAUTHORIZED_CALL, "wrong lender");
    }

    function testTargetNestedWrongCallerPrioritizesUnauthorized() public {
        _compareTargetAndLocal(2, UNAUTHORIZED_CALL, "wrong caller");
    }

    function _compareTargetAndLocal(uint8 mode, bytes4 expectedSelector, string memory label) private {
        bytes memory targetResult = _callOuter(TARGET, mode);
        bytes memory localResult = _callOuter(address(local), mode);
        assertEq(_selector(targetResult), expectedSelector, string.concat(label, " target selector"));
        assertEq(targetResult.length, 4, string.concat(label, " target returndata length"));
        assertEq(keccak256(localResult), keccak256(targetResult), string.concat(label, " exact returndata"));
        _assertOuterRevertRolledBack(TARGET);
        _assertOuterRevertRolledBack(address(local));
    }

    function _callOuter(address inventory, uint8 mode) private returns (bytes memory result) {
        uint256 allowanceBefore = IERC20(USD).allowance(inventory, MORPHO);
        bytes memory callbackData = abi.encode(mode, MORPHO, USD, uint256(1), address(helper));
        bytes memory payload = abi.encodeCall(
            IInventoryNestedLoanProbe.flashLoanAndCallBack, (MORPHO, USD, uint256(1), callbackData)
        );

        vm.prank(COW_ROUTER);
        (bool success, bytes memory returnData) = inventory.call(payload);
        assertFalse(success, "outer request must revert");
        assertEq(IERC20(USD).allowance(inventory, MORPHO), allowanceBefore, "allowance rollback");
        result = returnData;
    }

    function _assertOuterRevertRolledBack(address inventory) private {
        bytes memory payload = abi.encodeCall(
            IInventoryNestedLoanProbe.provideInventory, (USD, UNDERLYING, uint256(1), uint256(1))
        );
        vm.prank(HOOKS);
        (bool success, bytes memory result) = inventory.call(payload);
        assertFalse(success, "post-revert provide must fail");
        assertEq(_selector(result), NO_LOAN_IN_FLIGHT, "transient active flag rollback");
    }

    function _logVersionLock() private {
        emit log_named_uint("chainId", block.chainid);
        emit log_named_uint("blockNumber", block.number);
        emit log_named_address("target", TARGET);
        emit log_named_bytes32("targetCodehash", targetCodehash);
        emit log_named_bytes32("morphoCodehashBeforeEtch", morphoCodehash);
        emit log_named_bytes32("cowRouterCodehashBeforeEtch", cowRouterCodehash);
        emit log_named_bytes("LoanInFlight", abi.encodePacked(LOAN_IN_FLIGHT));
        emit log_named_bytes("UnauthorizedCall", abi.encodePacked(UNAUTHORIZED_CALL));
        emit log_named_bytes("NoLoanInFlight", abi.encodePacked(NO_LOAN_IN_FLIGHT));
    }

    function _selector(bytes memory result) private pure returns (bytes4 selector) {
        if (result.length < 4) return bytes4(0);
        assembly {
            selector := mload(add(result, 0x20))
        }
    }
}
