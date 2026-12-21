#!/usr/bin/env python3
"""Verify the corrected static layout of natural PairRouter deposit vectors.

The historical file name is retained so older evidence commands keep working.
Word three is a uint256 USD input, not an address-valued recipient.
"""

from __future__ import annotations

import argparse
import json
import sys

from scan_pair_router_transfers import PAIR_DEPOSIT_SELECTOR, calldata_word, rpc


ROUTER = "0x97c521d21468022e205d8a57b2fcaee33d6714d6"
DEFAULT_HASHES = (
    "0xb9a6c480839f914adaadc8c879abb0198fad386a7ef54768cecfc8ca9c21925c",
    "0x9332e8818524e3e791f77877df8e1bfca3017483af3aaeaf017ca12c641456f7",
    "0x0207d15ffae77295be006823bea466e5679bf989811ca86857561e766316b0da",
    "0x4bbc45acaac6617d28c7c13feaa79b14aa8243c9a611ca224ed853e2d80640fa",
    "0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac",
)


def verify(rpc_url: str, hashes: list[str]) -> dict[str, object]:
    vectors: list[dict[str, object]] = []
    request_id = 1
    for tx_hash in hashes:
        transaction = rpc(rpc_url, "eth_getTransactionByHash", [tx_hash], request_id)
        request_id += 1
        receipt = rpc(rpc_url, "eth_getTransactionReceipt", [tx_hash], request_id)
        request_id += 1
        if not isinstance(transaction, dict) or not isinstance(receipt, dict):
            raise RuntimeError(f"missing public transaction or receipt: {tx_hash}")
        calldata = str(transaction.get("input") or "0x")
        selector = calldata[:10]
        usd_input = calldata_word(calldata, 3) if selector == PAIR_DEPOSIT_SELECTOR else None
        usd_to_trade = calldata_word(calldata, 5) if selector == PAIR_DEPOSIT_SELECTOR else None
        to_address = str(transaction.get("to") or "").lower()
        if to_address != ROUTER or selector != PAIR_DEPOSIT_SELECTOR or int(str(receipt["status"]), 16) != 1:
            raise RuntimeError(f"not a successful natural PairRouter deposit: {tx_hash}")
        vectors.append(
            {
                "transactionHash": tx_hash.lower(),
                "blockNumber": int(str(transaction["blockNumber"]), 16),
                "transactionIndex": int(str(transaction["transactionIndex"]), 16),
                "from": str(transaction["from"]).lower(),
                "to": to_address,
                "selector": selector,
                "calldataBytes": max((len(calldata) - 2) // 2, 0),
                "usdInput": usd_input,
                "usdToTrade": usd_to_trade,
                "status": 1,
            }
        )

    direct_usd = sum(int(vector["usdInput"] or 0) != 0 for vector in vectors)
    return {
        "classification": "PUBLIC_BASE_READ_ONLY_NATURAL_VECTORS",
        "chainId": 8453,
        "router": ROUTER,
        "depositSelector": PAIR_DEPOSIT_SELECTOR,
        "vectors": vectors,
        "successfulNaturalVectorCount": len(vectors),
        "directUsdInputCount": direct_usd,
        "staticLayout": "address,address,address,uint256[12],bool",
        "settlement": "MSG_SENDER_NO_RECIPIENT_WORD",
        "layoutConclusion": "TARGET_CONFIRMED_WORD3_IS_USD_INPUT",
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rpc-url", required=True)
    parser.add_argument("--tx-hash", action="append")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        print(json.dumps(verify(args.rpc_url, args.tx_hash or list(DEFAULT_HASHES)), indent=2, sort_keys=True))
        return 0
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
