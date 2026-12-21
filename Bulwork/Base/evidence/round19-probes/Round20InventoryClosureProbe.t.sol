// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {GPv2Order} from "../../src/inventory/GPv2Order.sol";
import {IUsdVault} from "../../src/interfaces/IUsdVault.sol";

interface IRound20Inventory {
    function getTradeableOrder(
        address owner,
        address sender,
        bytes32 ctx,
        bytes calldata staticInput,
        bytes calldata offchainInput
    ) external view returns (GPv2Order.Data memory order);

    function verify(
        address owner,
        address sender,
        bytes32 hash,
        bytes32 domainSeparator,
        bytes32 ctx,
        bytes calldata staticInput,
        bytes calldata offchainInput,
        GPv2Order.Data calldata proposedOrder
    ) external view;
}

interface IRound20Settlement {
    function domainSeparator() external view returns (bytes32);
}

contract Round20InventoryClosureProbe is Test {
    address private constant INVENTORY = 0x7f3D9cA062371429666018E949FbCB39fa602e25;
    address private constant VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;
    address private constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant SETTLEMENT = 0x9008D19f58AAbD9eD0D60971565AA8510560ab41;
    uint256 private constant REDEEM_PRE_BLOCK = 53_480_533;
    uint256 private constant WAD = 1e18;
    uint256 private constant USD_UNIT = 1e6;
    uint256 private constant UNDERLYING_UNIT = 1e8;
    uint256 private constant QUOTE_MARGIN = 1e16;

    function setUp() public {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), REDEEM_PRE_BLOCK);
    }

    function testTargetRedeemQuoteUsesOutputSideValuation() public view {
        IUsdVault.SwapParams memory exact =
            IUsdVault.SwapParams({tokenIn: USDC, tokenOut: CBBTC, tokenInAmt: 731_851_567, tokenOutAmt: 955_487});
        assertTrue(IUsdVault(VAULT).isAcceptable(exact));
        exact.tokenOutAmt = 955_488;
        assertFalse(IUsdVault(VAULT).isAcceptable(exact));

        (, uint256 price,,,) = IUsdVault(VAULT).rebalanceCapacity();
        assertEq(_minimumUsdIn(955_487, price), 731_851_567);
        assertEq(_minimumUsdIn(955_488, price), 731_852_333);

        uint256[5] memory usdIn = [uint256(1), 7, 123_457, 365_925_783, 1_097_777_350];
        uint256[5] memory maxOut = [uint256(0), 0, 161, 477_743, 1_433_230];
        for (uint256 i; i < usdIn.length; ++i) {
            exact.tokenInAmt = usdIn[i];
            exact.tokenOutAmt = maxOut[i];
            assertTrue(IUsdVault(VAULT).isAcceptable(exact));
            assertLe(_minimumUsdIn(maxOut[i], price), usdIn[i]);
            exact.tokenOutAmt = maxOut[i] + 1;
            assertFalse(IUsdVault(VAULT).isAcceptable(exact));
            assertGt(_minimumUsdIn(maxOut[i] + 1, price), usdIn[i]);
        }
    }

    function testProbeTargetVerifyMatrix() public {
        GPv2Order.Data memory order = IRound20Inventory(INVENTORY)
            .getTradeableOrder(INVENTORY, SETTLEMENT, bytes32(0), abi.encode(USDC), bytes(""));
        bytes32 domain = IRound20Settlement(SETTLEMENT).domainSeparator();
        bytes32 digest = keccak256(abi.encodePacked(bytes2(0x1901), domain, GPv2Order.hash(order)));

        _probeVerify("exact", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        _probeVerify(
            "hash",
            INVENTORY,
            SETTLEMENT,
            bytes32(uint256(digest) ^ 1),
            domain,
            bytes32(0),
            abi.encode(USDC),
            bytes(""),
            order
        );
        _probeVerify(
            "domain",
            INVENTORY,
            SETTLEMENT,
            digest,
            bytes32(uint256(domain) ^ 1),
            bytes32(0),
            abi.encode(USDC),
            bytes(""),
            order
        );
        _probeVerify(
            "ctx", INVENTORY, SETTLEMENT, digest, domain, bytes32(uint256(1)), abi.encode(USDC), bytes(""), order
        );
        _probeVerify(
            "owner", address(0xBEEF), SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order
        );
        _probeVerify(
            "sender", INVENTORY, address(0xBEEF), digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order
        );
        _probeVerify("static_empty", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), bytes(""), bytes(""), order);
        _probeVerify(
            "static_wrong", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(CBBTC), bytes(""), order
        );
        _probeVerify("offchain", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), hex"01", order);

        order.sellAmount += 1;
        _probeVerify(
            "sell_amount", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order
        );
        order.sellAmount -= 1;
        order.buyAmount += 1;
        _probeVerify(
            "buy_amount", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order
        );
        order.buyAmount -= 1;
        order.receiver = address(0xBEEF);
        _probeVerify("receiver", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.receiver = INVENTORY;
        order.validTo = uint32(block.timestamp - 1);
        _probeVerify("expired", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.validTo = uint32(block.timestamp + 1_800);
        order.feeAmount = 1;
        _probeVerify("fee", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.feeAmount = 0;
        order.kind = keccak256("buy");
        _probeVerify("kind", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.kind = keccak256("sell");
        order.partiallyFillable = true;
        _probeVerify("partial", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.partiallyFillable = false;
        order.sellTokenBalance = keccak256("internal");
        _probeVerify("balance", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.sellTokenBalance = keccak256("erc20");
        order.appData = bytes32(uint256(1));
        _probeVerify("app_data", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
        order.appData = bytes32(0);
        (order.sellToken, order.buyToken) = (order.buyToken, order.sellToken);
        (order.sellAmount, order.buyAmount) = (order.buyAmount, order.sellAmount);
        _probeVerify("pair", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order);
    }

    function testTargetVerifyConfirmedSuccessAndFailureBoundaries() public {
        GPv2Order.Data memory order = IRound20Inventory(INVENTORY)
            .getTradeableOrder(INVENTORY, SETTLEMENT, bytes32(0), abi.encode(USDC), bytes(""));
        bytes32 domain = IRound20Settlement(SETTLEMENT).domainSeparator();
        bytes32 digest = keccak256(abi.encodePacked(bytes2(0x1901), domain, GPv2Order.hash(order)));
        (bool success, bytes memory result) = _probeVerify(
            "assert_exact", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order
        );
        assertTrue(success);
        assertEq(result.length, 0);

        (success, result) = _probeVerify(
            "assert_hash_ignored",
            INVENTORY,
            SETTLEMENT,
            bytes32(uint256(digest) ^ 1),
            domain,
            bytes32(0),
            abi.encode(USDC),
            bytes(""),
            order
        );
        assertTrue(success);
        assertEq(result.length, 0);

        order.sellAmount += 1;
        (success, result) = _probeVerify(
            "assert_price", INVENTORY, SETTLEMENT, digest, domain, bytes32(0), abi.encode(USDC), bytes(""), order
        );
        assertFalse(success);
        assertEq(bytes4(result), bytes4(0x0a329394));

        vm.createSelectFork(vm.envString("BASE_RPC_URL"), 53_491_334);
        order = IRound20Inventory(INVENTORY)
            .getTradeableOrder(INVENTORY, SETTLEMENT, bytes32(0), abi.encode(CBBTC), bytes(""));
        (success, result) = _probeVerify(
            "assert_mint", INVENTORY, SETTLEMENT, bytes32(0), bytes32(0), bytes32(0), abi.encode(CBBTC), hex"01", order
        );
        assertTrue(success);
        assertEq(result.length, 0);
    }

    function _probeVerify(
        string memory label,
        address owner,
        address sender,
        bytes32 digest,
        bytes32 domain,
        bytes32 ctx,
        bytes memory staticInput,
        bytes memory offchainInput,
        GPv2Order.Data memory order
    ) private returns (bool success, bytes memory result) {
        (success, result) = INVENTORY.staticcall(
            abi.encodeCall(
                IRound20Inventory.verify, (owner, sender, digest, domain, ctx, staticInput, offchainInput, order)
            )
        );
        emit log_string(string.concat(
                "OBS_R20 verify label=", label, " success=", vm.toString(success), " returndata=", vm.toString(result)
            ));
    }

    function _minimumUsdIn(uint256 underlyingOut, uint256 price) private pure returns (uint256) {
        uint256 oracleUsdValue = underlyingOut * price / UNDERLYING_UNIT;
        uint256 discountedUsdValue = oracleUsdValue * (WAD - QUOTE_MARGIN) / WAD;
        return discountedUsdValue / (WAD / USD_UNIT);
    }
}
