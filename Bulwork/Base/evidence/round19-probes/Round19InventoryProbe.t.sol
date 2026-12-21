// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";

interface Round19DomainSeparator {
    function domainSeparator() external view returns (bytes32);
}

contract Round19InventoryProbe is Test {
    address private constant INVENTORY = 0x7f3D9cA062371429666018E949FbCB39fa602e25;
    address private constant VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;
    address private constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address private constant SETTLEMENT = 0x9008D19f58AAbD9eD0D60971565AA8510560ab41;
    address private constant RANDOM = address(0xBEEF);

    uint256 private constant REDEEM_PRE_BLOCK = 53_480_533;
    uint256 private constant REDEEM_TX_BLOCK = 53_480_534;
    uint256 private constant MINT_PRE_BLOCK = 53_491_334;
    uint256 private constant MINT_TX_BLOCK = 53_491_335;
    uint256 private constant PINNED_BLOCK = 54_990_962;
    uint256 private constant ROUTER_TX_PRE_BLOCK = 61_362_193;
    uint256 private constant ROUTER_TX_BLOCK = 61_362_194;

    bytes32 private constant SALT_USD_IN = 0x15d3a6c4b1c30240b07591066dd953ce0f7cbcb243c25851528def1a41d4ceec;
    bytes32 private constant SALT_UNDERLYING_IN = 0x361fb3693e6619718e76fdb61d68ef35c8c9ef2a01f34da39ba8b4183feed1d5;
    bytes32 private constant ORDER_HASH = 0x652ec8f5cd7ddd19efa0930b341f69c28879c39ea7a0d8336026876c9b1765d1;
    bytes32 private constant ORDER_TYPEHASH = keccak256(
        "Order(address sellToken,address buyToken,address receiver,uint256 sellAmount,uint256 buyAmount,uint32 validTo,bytes32 appData,uint256 feeAmount,string kind,bool partiallyFillable,string sellTokenBalance,string buyTokenBalance)"
    );
    bytes32 private constant KIND_SELL = 0xf3b277728b3fee749481eb3e0b3b48980dbbab78658fc419025cb16eee346775;
    bytes32 private constant ERC20_BALANCE = 0x5a28e9363bb942b639270062aa6bb295f434bcdfc42c97267bf003f272060dc9;
    bytes32 private constant DOMAIN_900073 = 0xd72ffa789b6fae41254d0b5a13e6e1e92ed947ec6a251edf1cf0b6c02c257b4b;

    struct Order {
        address sellToken;
        address buyToken;
        address receiver;
        uint256 sellAmount;
        uint256 buyAmount;
        uint32 validTo;
        bytes32 appData;
        uint256 feeAmount;
        bytes32 kind;
        bool partiallyFillable;
        bytes32 sellTokenBalance;
        bytes32 buyTokenBalance;
    }

    function testProbeIsAcceptableInputs() public {
        _fork(REDEEM_PRE_BLOCK);
        _probeAccept("redeem_exact", USDC, CBBTC, 731_851_567, 955_487);
        _probeAccept("redeem_in_minus_1", USDC, CBBTC, 731_851_566, 955_487);
        _probeAccept("redeem_in_plus_1", USDC, CBBTC, 731_851_568, 955_487);
        _probeAccept("redeem_out_minus_1", USDC, CBBTC, 731_851_567, 955_486);
        _probeAccept("redeem_out_plus_1", USDC, CBBTC, 731_851_567, 955_488);
        _probeAccept("redeem_zero_in", USDC, CBBTC, 0, 955_487);
        _probeAccept("redeem_zero_out", USDC, CBBTC, 731_851_567, 0);
        _probeAccept("redeem_swapped", CBBTC, USDC, 955_487, 731_851_567);
        _probeAccept("redeem_wrong_token", USDC, address(0), 731_851_567, 955_487);

        _fork(REDEEM_TX_BLOCK);
        _probeAccept("redeem_tx_block_exact", USDC, CBBTC, 731_851_567, 955_487);
        _fork(MINT_PRE_BLOCK);
        _probeAccept("mint_exact", CBBTC, USDC, 4_316_589, 3_390_111_185);
        _probeAccept("mint_in_minus_1", CBBTC, USDC, 4_316_588, 3_390_111_185);
        _probeAccept("mint_in_plus_1", CBBTC, USDC, 4_316_590, 3_390_111_185);
        _probeAccept("mint_out_minus_1", CBBTC, USDC, 4_316_589, 3_390_111_184);
        _probeAccept("mint_out_plus_1", CBBTC, USDC, 4_316_589, 3_390_111_186);
        _probeAccept("mint_zero_in", CBBTC, USDC, 0, 3_390_111_185);
        _probeAccept("mint_zero_out", CBBTC, USDC, 4_316_589, 0);
        _probeAccept("mint_swapped", USDC, CBBTC, 3_390_111_185, 4_316_589);
        _probeAccept("mint_wrong_token", address(0), USDC, 4_316_589, 3_390_111_185);

        _fork(MINT_TX_BLOCK);
        _probeAccept("mint_tx_block_exact", CBBTC, USDC, 4_316_589, 3_390_111_185);
        _fork(PINNED_BLOCK);
        _probeAccept("pinned_redeem_exact", USDC, CBBTC, 731_851_567, 955_487);
        _probeAccept("pinned_mint_exact", CBBTC, USDC, 4_316_589, 3_390_111_185);
    }

    function testProbeIsAcceptableBisect() public {
        _fork(REDEEM_PRE_BLOCK);
        _bisectMinimumInput("redeem_min_input", USDC, CBBTC, 731_851_567, 955_487);
        _bisectMaximumOutput("redeem_max_output", USDC, CBBTC, 731_851_567, 955_487);

        _fork(MINT_PRE_BLOCK);
        _bisectMinimumInput("mint_min_input", CBBTC, USDC, 4_316_589, 3_390_111_185);
        _bisectMaximumOutput("mint_max_output", CBBTC, USDC, 4_316_589, 3_390_111_185);
    }

    function testProbeQuoteBoundariesAcrossInputsAndStates() public {
        _fork(REDEEM_PRE_BLOCK);
        _probeQuoteCurve("redeem_pre_half", USDC, CBBTC, uint256(731_851_567) / 2, 731_851_567, 955_487);
        _probeQuoteCurve("redeem_pre_exact", USDC, CBBTC, 731_851_567, 731_851_567, 955_487);
        _probeQuoteCurve("redeem_pre_1_5x", USDC, CBBTC, uint256(731_851_567) * 3 / 2, 731_851_567, 955_487);

        _fork(MINT_PRE_BLOCK);
        _probeQuoteCurve("mint_pre_half", CBBTC, USDC, uint256(4_316_589) / 2, 4_316_589, 3_390_111_185);
        _probeQuoteCurve("mint_pre_exact", CBBTC, USDC, 4_316_589, 4_316_589, 3_390_111_185);
        _probeQuoteCurve("mint_pre_1_5x", CBBTC, USDC, uint256(4_316_589) * 3 / 2, 4_316_589, 3_390_111_185);

        _fork(PINNED_BLOCK);
        _probeQuoteCurve("pinned_redeem_half", USDC, CBBTC, uint256(731_851_567) / 2, 731_851_567, 955_487);
        _probeQuoteCurve("pinned_redeem_exact", USDC, CBBTC, 731_851_567, 731_851_567, 955_487);
        _probeQuoteCurve("pinned_redeem_1_5x", USDC, CBBTC, uint256(731_851_567) * 3 / 2, 731_851_567, 955_487);
        _probeQuoteCurve("pinned_mint_half", CBBTC, USDC, uint256(4_316_589) / 2, 4_316_589, 3_390_111_185);
        _probeQuoteCurve("pinned_mint_exact", CBBTC, USDC, 4_316_589, 4_316_589, 3_390_111_185);
        _probeQuoteCurve("pinned_mint_1_5x", CBBTC, USDC, uint256(4_316_589) * 3 / 2, 4_316_589, 3_390_111_185);
    }

    function testProbeAdditionalQuoteBoundaries30() public {
        uint256[5] memory usdInputs = [uint256(1), 7, 123_457, 365_925_783, 731_851_567];
        uint256[5] memory btcInputs = [uint256(1), 7, 123_457, 2_158_294, 4_316_589];

        _fork(REDEEM_PRE_BLOCK);
        _probeBothQuoteDirections("redeem_pre", usdInputs, btcInputs, 731_851_567, 955_487, 4_316_589, 3_390_111_185);
        _fork(MINT_PRE_BLOCK);
        _probeBothQuoteDirections("mint_pre", usdInputs, btcInputs, 731_851_567, 955_487, 4_316_589, 3_390_111_185);
        _fork(PINNED_BLOCK);
        _probeBothQuoteDirections("pinned", usdInputs, btcInputs, 731_851_567, 987_905, 4_316_589, 3_262_378_706);
    }

    function testProbeGetTradeableOrderStaticInputs() public {
        bytes32[3] memory contexts = [bytes32(0), SALT_USD_IN, SALT_UNDERLYING_IN];
        bytes[] memory staticInputs = new bytes[](8);
        staticInputs[0] = bytes("");
        staticInputs[1] = abi.encode(false);
        staticInputs[2] = abi.encode(true);
        staticInputs[3] = abi.encode(uint8(0));
        staticInputs[4] = abi.encode(uint8(1));
        staticInputs[5] = abi.encode(SALT_USD_IN);
        staticInputs[6] = abi.encode(USDC);
        staticInputs[7] = abi.encode(CBBTC);

        uint256[3] memory blocks = [REDEEM_PRE_BLOCK, MINT_PRE_BLOCK, PINNED_BLOCK];
        for (uint256 b; b < blocks.length; ++b) {
            _fork(blocks[b]);
            for (uint256 c; c < contexts.length; ++c) {
                for (uint256 s; s < staticInputs.length; ++s) {
                    bytes memory input = abi.encodeWithSelector(
                        bytes4(0xb8296fc4), INVENTORY, SETTLEMENT, contexts[c], staticInputs[s], bytes("")
                    );
                    _probe(
                        INVENTORY,
                        input,
                        string.concat("getTradeable_b", vm.toString(b), "_c", vm.toString(c), "_s", vm.toString(s))
                    );
                }
            }
        }
    }

    function testProbeSignatureAndFieldMutations() public {
        Order memory order = _order();
        _fork(ROUTER_TX_PRE_BLOCK);
        assertEq(_domainSeparator(), DOMAIN_900073, "settlement domain");
        assertEq(_hashOrder(order, DOMAIN_900073), ORDER_HASH, "historical GPv2 order hash");
        _signature("exact_pre_tx", ORDER_HASH, order);
        _signature("hash_mismatch", bytes32(uint256(ORDER_HASH) ^ 1), order);
        emit log_string(string.concat(
                "OBS_R19 signature_pre_balances cbBTC=",
                vm.toString(IERC20Probe(CBBTC).balanceOf(INVENTORY)),
                " USDC=",
                vm.toString(IERC20Probe(USDC).balanceOf(INVENTORY))
            ));

        uint256 snapshot = vm.snapshotState();
        deal(CBBTC, INVENTORY, 0);
        _signature("sell_balance_zero", ORDER_HASH, order);
        assertTrue(vm.revertToState(snapshot));
        snapshot = vm.snapshotState();
        deal(CBBTC, INVENTORY, order.sellAmount - 1);
        _signature("sell_balance_below_amount", ORDER_HASH, order);
        assertTrue(vm.revertToState(snapshot));
        snapshot = vm.snapshotState();
        deal(CBBTC, INVENTORY, order.sellAmount);
        _signature("sell_balance_at_amount", ORDER_HASH, order);
        assertTrue(vm.revertToState(snapshot));
        snapshot = vm.snapshotState();
        deal(USDC, INVENTORY, 0);
        _signature("buy_balance_zero", ORDER_HASH, order);
        assertTrue(vm.revertToState(snapshot));
        snapshot = vm.snapshotState();
        deal(USDC, INVENTORY, order.buyAmount);
        _signature("buy_balance_at_amount", ORDER_HASH, order);
        assertTrue(vm.revertToState(snapshot));

        Order memory changed = _order();
        changed.receiver = RANDOM;
        _mutatedSignature("receiver", changed);
        changed = _order();
        changed.validTo = uint32(block.timestamp - 1);
        _mutatedSignature("validTo_past", changed);
        changed = _order();
        changed.validTo = uint32(block.timestamp);
        _mutatedSignature("validTo_now", changed);
        changed = _order();
        changed.validTo = uint32(block.timestamp + 1_800);
        _mutatedSignature("validTo_now_plus_1800", changed);
        changed = _order();
        changed.validTo = uint32(block.timestamp + 1_801);
        _mutatedSignature("validTo_now_plus_1801", changed);
        changed = _order();
        changed.feeAmount = 1;
        _mutatedSignature("fee_nonzero", changed);
        changed = _order();
        changed.kind = keccak256("buy");
        _mutatedSignature("kind_buy", changed);
        changed = _order();
        changed.partiallyFillable = true;
        _mutatedSignature("partially_fillable", changed);
        changed = _order();
        changed.sellTokenBalance = keccak256("internal");
        _mutatedSignature("sell_balance_internal", changed);
        changed = _order();
        changed.buyTokenBalance = keccak256("internal");
        _mutatedSignature("buy_balance_internal", changed);
        changed = _order();
        changed.appData = bytes32(uint256(1));
        _mutatedSignature("app_data", changed);
        changed = _order();
        changed.sellAmount += 1;
        _mutatedSignature("sell_amount_plus_1", changed);
        changed = _order();
        changed.buyAmount += 1;
        _mutatedSignature("buy_amount_plus_1", changed);
        changed = _order();
        (changed.sellToken, changed.buyToken) = (order.buyToken, order.sellToken);
        (changed.sellAmount, changed.buyAmount) = (order.buyAmount, order.sellAmount);
        _mutatedSignature("token_pair_and_amounts_swapped", changed);

        _fork(ROUTER_TX_BLOCK);
        _signature("exact_tx_block_state", ORDER_HASH, order);
    }

    function testProbeValidToUpperBound() public {
        Order memory order = _order();
        _fork(ROUTER_TX_PRE_BLOCK);
        uint32 nowTs = uint32(block.timestamp);
        _probeValidTo("past_one", nowTs - 1, order);
        _probeValidTo("zero", 0, order);
        _probeValidTo("now", nowTs, order);
        assertTrue(_probeValidTo("now_plus_1801", nowTs + 1_801, order));
        bool maxAccepted = _probeValidTo("uint32_max", type(uint32).max, order);
        if (maxAccepted) {
            emit log_string("OBS_R19 validTo_upper_bound=none_within_uint32");
            return;
        }

        uint256 low = uint256(nowTs) + 1_801;
        uint256 high = type(uint32).max;
        assertTrue(_probeValidTo("upper_lower_seed", uint32(low), order));
        assertFalse(_probeValidTo("upper_upper_seed", uint32(high), order));
        while (high - low > 1) {
            uint32 mid = uint32(low + (high - low) / 2);
            if (_probeValidTo("upper_mid", mid, order)) low = mid;
            else high = mid;
        }
        emit log_string(string.concat(
                "OBS_R19 validTo_upper_boundary accepted=", vm.toString(low), " first_rejected=", vm.toString(high)
            ));
    }

    function testProbeSettleToVaultWithInventoryBalances() public {
        address[5] memory destinations = [VAULT, USDC, CBBTC, MORPHO, address(0)];
        for (uint256 balanceCase; balanceCase < 4; ++balanceCase) {
            _fork(PINNED_BLOCK);
            deal(USDC, INVENTORY, balanceCase == 1 || balanceCase == 3 ? 1_000e6 : 0);
            deal(CBBTC, INVENTORY, balanceCase == 2 || balanceCase == 3 ? 1_000 : 0);
            for (uint256 d; d < destinations.length; ++d) {
                uint256 snapshot = vm.snapshotState();
                uint256 usdcBefore = IERC20Probe(USDC).balanceOf(INVENTORY);
                uint256 cbBtcBefore = IERC20Probe(CBBTC).balanceOf(INVENTORY);
                vm.recordLogs();
                vm.prank(RANDOM);
                (bool success, bytes memory result) =
                    INVENTORY.call(abi.encodeWithSelector(bytes4(0xee31abc1), destinations[d]));
                Vm.Log[] memory logs = vm.getRecordedLogs();
                emit log_string(string.concat(
                        "OBS_R19 settle case=",
                        vm.toString(balanceCase),
                        " destination=",
                        vm.toString(destinations[d]),
                        " success=",
                        vm.toString(success),
                        " result=",
                        vm.toString(result),
                        " balances=",
                        vm.toString(usdcBefore),
                        ",",
                        vm.toString(cbBtcBefore),
                        "->",
                        vm.toString(IERC20Probe(USDC).balanceOf(INVENTORY)),
                        ",",
                        vm.toString(IERC20Probe(CBBTC).balanceOf(INVENTORY)),
                        " events=",
                        vm.toString(logs.length)
                    ));
                for (uint256 i; i < logs.length; ++i) {
                    emit log_string(string.concat(
                            "OBS_R19 settle_event index=",
                            vm.toString(i),
                            " emitter=",
                            vm.toString(logs[i].emitter),
                            " topics=",
                            vm.toString(abi.encode(logs[i].topics)),
                            " data=",
                            vm.toString(logs[i].data)
                        ));
                }
                assertTrue(vm.revertToState(snapshot));
            }
        }
    }

    function _order() private pure returns (Order memory order) {
        order = Order({
            sellToken: CBBTC,
            buyToken: USDC,
            receiver: INVENTORY,
            sellAmount: 1_263_704,
            buyAmount: 762_896_373,
            validTo: 0x6b0497c0,
            appData: 0xf24c920599e7378bedfe5ad9137361ae93e95e2cd71e4ae657b9f80fdf59b8e5,
            feeAmount: 0,
            kind: KIND_SELL,
            partiallyFillable: false,
            sellTokenBalance: ERC20_BALANCE,
            buyTokenBalance: ERC20_BALANCE
        });
    }

    function _domainSeparator() private view returns (bytes32) {
        return Round19DomainSeparator(SETTLEMENT).domainSeparator();
    }

    function _hashOrder(Order memory order, bytes32 domain) private pure returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                ORDER_TYPEHASH,
                order.sellToken,
                order.buyToken,
                order.receiver,
                order.sellAmount,
                order.buyAmount,
                order.validTo,
                order.appData,
                order.feeAmount,
                order.kind,
                order.partiallyFillable,
                order.sellTokenBalance,
                order.buyTokenBalance
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _mutatedSignature(string memory label, Order memory order) private {
        _signature(label, _hashOrder(order, _domainSeparator()), order);
    }

    function _probeValidTo(string memory label, uint32 validTo, Order memory order) private returns (bool) {
        order.validTo = validTo;
        bytes32 hash = _hashOrder(order, _domainSeparator());
        (bool success, bytes memory result) = _signature(label, hash, order);
        return success && result.length >= 4 && abi.decode(result, (bytes4)) == 0x1626ba7e;
    }

    function _signature(string memory label, bytes32 hash, Order memory order)
        private
        returns (bool success, bytes memory result)
    {
        vm.prank(SETTLEMENT);
        return _probe(
            INVENTORY,
            abi.encodeWithSelector(bytes4(0x1626ba7e), hash, abi.encode(order)),
            string.concat("isValidSignature_", label)
        );
    }

    function _probeAccept(string memory label, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)
        private
    {
        bytes memory input = abi.encodeWithSelector(bytes4(0x4ef8e2d2), tokenIn, tokenOut, amountIn, amountOut);
        _probe(
            VAULT, input, string.concat("isAcceptable_", label, "_", vm.toString(amountIn), "_", vm.toString(amountOut))
        );
    }

    function _bisectMinimumInput(
        string memory label,
        address tokenIn,
        address tokenOut,
        uint256 acceptedInput,
        uint256 amountOut
    ) private {
        uint256 lo;
        uint256 hi = acceptedInput;
        assertFalse(_isAcceptable(tokenIn, tokenOut, lo, amountOut));
        assertTrue(_isAcceptable(tokenIn, tokenOut, hi, amountOut));
        while (hi - lo > 1) {
            uint256 mid = lo + (hi - lo) / 2;
            bool accepted = _isAcceptable(tokenIn, tokenOut, mid, amountOut);
            emit log_string(string.concat(
                    "OBS_R19 bisect label=", label, " input=", vm.toString(mid), " accepted=", vm.toString(accepted)
                ));
            if (accepted) hi = mid;
            else lo = mid;
        }
        emit log_string(string.concat("OBS_R19 boundary label=", label, " minimum=", vm.toString(hi)));
    }

    function _bisectMaximumOutput(
        string memory label,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 acceptedOutput
    ) private {
        uint256 lo = acceptedOutput;
        uint256 hi = acceptedOutput * 2;
        assertTrue(_isAcceptable(tokenIn, tokenOut, amountIn, lo));
        assertFalse(_isAcceptable(tokenIn, tokenOut, amountIn, hi));
        while (hi - lo > 1) {
            uint256 mid = lo + (hi - lo) / 2;
            bool accepted = _isAcceptable(tokenIn, tokenOut, amountIn, mid);
            emit log_string(string.concat(
                    "OBS_R19 bisect label=", label, " output=", vm.toString(mid), " accepted=", vm.toString(accepted)
                ));
            if (accepted) lo = mid;
            else hi = mid;
        }
        emit log_string(string.concat("OBS_R19 boundary label=", label, " maximum=", vm.toString(lo)));
    }

    function _probeQuoteCurve(
        string memory label,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 referenceInput,
        uint256 referenceOutput
    ) private {
        assertTrue(_isAcceptable(tokenIn, tokenOut, amountIn, 0));
        uint256 low;
        uint256 high = referenceOutput * amountIn / referenceInput;
        if (high == 0) high = 1;
        while (_isAcceptable(tokenIn, tokenOut, amountIn, high)) {
            low = high;
            assertLt(high, type(uint256).max / 2);
            high *= 2;
        }
        while (high - low > 1) {
            uint256 mid = low + (high - low) / 2;
            if (_isAcceptable(tokenIn, tokenOut, amountIn, mid)) low = mid;
            else high = mid;
        }
        emit log_string(string.concat(
                "OBS_R19 quote_boundary block=",
                vm.toString(block.number),
                " label=",
                label,
                " tokenIn=",
                vm.toString(tokenIn),
                " amountIn=",
                vm.toString(amountIn),
                " maximumOut=",
                vm.toString(low),
                " firstRejected=",
                vm.toString(high)
            ));
    }

    function _probeBothQuoteDirections(
        string memory state,
        uint256[5] memory usdInputs,
        uint256[5] memory btcInputs,
        uint256 redeemReferenceInput,
        uint256 redeemReferenceOutput,
        uint256 mintReferenceInput,
        uint256 mintReferenceOutput
    ) private {
        for (uint256 i; i < usdInputs.length; ++i) {
            _probeQuoteCurve(
                string.concat(state, "_usd_", vm.toString(usdInputs[i])),
                USDC,
                CBBTC,
                usdInputs[i],
                redeemReferenceInput,
                redeemReferenceOutput
            );
            _probeQuoteCurve(
                string.concat(state, "_btc_", vm.toString(btcInputs[i])),
                CBBTC,
                USDC,
                btcInputs[i],
                mintReferenceInput,
                mintReferenceOutput
            );
        }
    }

    function _isAcceptable(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)
        private
        view
        returns (bool accepted)
    {
        (bool success, bytes memory result) =
            VAULT.staticcall(abi.encodeWithSelector(bytes4(0x4ef8e2d2), tokenIn, tokenOut, amountIn, amountOut));
        if (!success || result.length < 32) return false;
        return abi.decode(result, (bool));
    }

    function _probe(address target, bytes memory input, string memory label)
        private
        returns (bool success, bytes memory result)
    {
        (success, result) = target.staticcall(input);
        emit log_string(string.concat(
                "OBS_R19 block=",
                vm.toString(block.number),
                " timestamp=",
                vm.toString(block.timestamp),
                " label=",
                label,
                " success=",
                vm.toString(success),
                " returndata=",
                vm.toString(result)
            ));
    }

    function _fork(uint256 blockNumber) private {
        vm.createSelectFork(vm.envString("BASE_RPC_URL"), blockNumber);
    }
}

interface IERC20Probe {
    function balanceOf(address account) external view returns (uint256);
}
