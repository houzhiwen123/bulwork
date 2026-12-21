"""Observed Base single-vault routes. No arbitrary calls or inventory swaps."""
from __future__ import annotations

import re
from typing import Any

from .model import MaintenanceTask

MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11"
CODE_HASH = "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891"
REBALANCE = "0x7d7c2a1c"
EVENT = "0xd2412c662f48f974143bb2428ce115c948201145d7b96f0eded33ccc43db383d"
ROUTES = {"junior_vault_rebalance": "juniorVault", "senior_vault_rebalance": "seniorVault"}


def envelope(vault: str) -> str:
    if not re.fullmatch(r"0x[\da-fA-F]{40}", vault) or int(vault, 16) == 0 or vault.lower() == MULTICALL:
        raise ValueError("invalid rebalance vault")
    # aggregate3([(vault, allowFailure=true, rebalance())])
    head = (32, 1, 32, int(vault, 16), 1, 96, 4)
    return "0x82ad56cb" + "".join(f"{v:064x}" for v in head) + REBALANCE[2:].ljust(64, "0")


def route(task: MaintenanceTask, contracts: dict[str, str | None], enabled: bool) -> tuple[str, str]:
    if not enabled or task.name not in ROUTES:
        return task.target, task.calldata
    vault = contracts.get(ROUTES[task.name])
    if not vault or task.normalized_target != vault.lower() or task.calldata != REBALANCE:
        raise ValueError("unexpected rebalance task")
    return MULTICALL, envelope(vault)


def decode_result(raw: str) -> tuple[bool, str]:
    if not isinstance(raw, str) or not re.fullmatch(r"0x(?:[0-9a-fA-F]{64}){6,134}", raw):
        raise ValueError("malformed aggregate3 response")
    buf = bytes.fromhex(raw[2:])
    root, count, offset, ok, start, length = (int.from_bytes(buf[i:i+32], "big") for i in range(0,192,32))
    if (root,count,offset,start) != (32,1,32,64) or ok not in (0,1) or (ok and length):
        raise ValueError("unexpected aggregate3 result layout")
    if len(buf) != 192 + (length+31)//32*32 or any(buf[192+length:]):
        raise ValueError("invalid inner result length")
    return bool(ok), "0x"+buf[192:192+length].hex()


def rebalance_event(receipt: dict[str, Any], vault: str, tx_hash: str) -> dict[str, Any] | None:
    """An outer success alone does not establish a successful rebalance."""
    if (str(receipt.get("transactionHash")).lower() != tx_hash.lower()
            or str(receipt.get("to")).lower() != MULTICALL or not isinstance(receipt.get("logs"), list)):
        return None
    logs = [log for log in receipt["logs"] if isinstance(log, dict) and not log.get("removed")
            and str(log.get("address")).lower() == vault.lower() and log.get("topics") == [EVENT]]
    if len(logs) != 1:
        return None
    log = logs[0]
    if str(log.get("transactionHash",tx_hash)).lower() != tx_hash.lower():
        return None
    data = log.get("data")
    if not isinstance(data, str) or not re.fullmatch(r"0x[0-9a-fA-F]{192}", data):
        return None
    dr, amount, mint = (int(data[i:i+64],16) for i in (2,66,130))
    if not amount or mint not in (0,1):
        return None
    return {"drBefore": str(dr), "underlyingAmount": str(amount), "direction": "mint" if mint else "redeem"}

# Rebalance(uint256 drBefore,uint256 underlyingPrice,uint256 rebalanceUsdVal,bool isMintingPerp)
USD_EVENT = "0xb84aee4a96ec61a88bbb83586233d3f3d1c446cc11e642a3c05e4e9fbd8b21ee"


def direct_rebalance_event(receipt: dict[str, Any], vault: str, tx_hash: str, *, usd: bool) -> dict[str, str] | None:
    """Reconcile the configured vault's own event, never an inner swap or a token transfer."""
    block_hash = str(receipt.get("blockHash", "")).lower()
    if (not re.fullmatch(r"0x[0-9a-f]{64}", block_hash)
            or str(receipt.get("transactionHash")).lower() != tx_hash.lower()
            or str(receipt.get("to")).lower() != vault.lower()
            or not isinstance(receipt.get("logs"), list)):
        return None
    expected = USD_EVENT if usd else EVENT
    logs = [log for log in receipt["logs"] if isinstance(log, dict)
            and str(log.get("address")).lower() == vault.lower() and log.get("topics") == [expected]]
    if len(logs) != 1:
        return None
    log = logs[0]
    if (log.get("removed") or str(log.get("transactionHash")).lower() != tx_hash.lower()
            or str(log.get("blockHash")).lower() != block_hash or log.get("blockNumber") != receipt.get("blockNumber")):
        return None
    data = log.get("data")
    size = 256 if usd else 192
    if not isinstance(data, str) or not re.fullmatch(r"0x[0-9a-fA-F]{%d}" % size, data):
        return None
    values = [int(data[i:i+64], 16) for i in range(2, len(data), 64)]
    dr, amount, mint = values[0], values[-2], values[-1]
    if not amount or mint not in (0, 1) or (usd and not values[1]):
        return None
    detail = {"drBefore": str(dr), "direction": "mint" if mint else "redeem"}
    if usd:
        detail.update(underlyingPriceWad=str(values[1]), usdValueWad=str(amount))
    else:
        detail["underlyingAmount"] = str(amount)
    return detail
