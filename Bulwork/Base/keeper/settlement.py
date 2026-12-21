"""Read-only reconciliation of two-way Base inventory fills. Never schedules or signs a trade."""
from __future__ import annotations

import re
from .base_vault import USD_EVENT

TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
OP_FEES = "0x9e03bc7cc34768c06442831b31f8f3b829f42a93c54a2c0777d51287ac154ca5"


def _check(condition: bool) -> None:
    if not condition:
        raise ValueError("Incomplete or ambiguous USD inventory settlement")


def _words(log, n):
    data = log["data"]
    _check(bool(re.fullmatch(r"0x[0-9a-fA-F]{%d}" % (n * 64), data)))
    return [int(data[i:i+64], 16) for i in range(2, len(data), 64)]


def _topic(value):
    _check(bool(re.fullmatch(r"0x0{24}[0-9a-fA-F]{40}", value)))
    return "0x" + value[-40:].lower()


def _address_of_venue(venue, ids):
    _check(isinstance(venue,str) and bool(re.fullmatch(r"0x[0-9a-fA-F]{40}",venue)))
    _check(venue.lower() not in ids and int(venue,16) != 0)
    return venue.lower()


def inventory_mint_summary(receipt, contracts, inventory, tx_hash, block_hash, *,
                           venue="0x9008d19f58aabd9ed0d60971565aa8510560ab41", pool=None):

    """Verify the pay, exchange, mint and refund legs against their actual log indices."""
    _check(receipt["status"] == "0x1" and receipt["transactionHash"] == tx_hash and receipt["blockHash"] == block_hash)
    _check(all(re.fullmatch(r"0x[0-9a-fA-F]{64}", h) for h in (tx_hash, block_hash)))
    vault, usd, btc, sr, ctl = [contracts[k].lower() for k in ("usdVault","usd","underlying","perpSr","controller")]
    inv = inventory.lower()
    ids = {vault, usd, btc, sr, ctl, inv}
    _check(len(ids) == 6 and all(re.fullmatch(r"0x[0-9a-f]{40}", x) and int(x,16) for x in ids))
    expected = {(usd,vault,inv):"sent", (usd,inv,vault):"refund", (btc,inv,vault):"bought",
                (btc,vault,sr):"deposited", (sr,ctl,vault):"shares"}
    venue = _address_of_venue(venue, ids)
    expected[(usd,inv,venue)] = "spent"
    if pool is not None:
        pool = _address_of_venue(pool, ids | {venue})
        expected[(usd,venue,pool)] = "poolPaid"
    expected[(btc,pool or venue,inv)] = "filled"
    order = {}
    rows = {}
    seen = set()
    for log in receipt["logs"]:
        emitter, topics = log["address"].lower(), log["topics"]
        if emitter not in ids or not topics:
            continue
        _check(not log.get("removed") and log["transactionHash"] == tx_hash and log["blockHash"] == block_hash
               and log["blockNumber"] == receipt["blockNumber"])
        index = int(log["logIndex"],16)
        _check(index not in seen)
        seen.add(index)
        if emitter == vault and topics == [USD_EVENT]:
            key, vals = "rebalance", _words(log,4)
        elif emitter == ctl and topics[0] == OP_FEES:
            _check(len(topics)==2 and _topic(topics[1])==sr)
            key, vals = "fees", _words(log,2)
        elif emitter in (usd,btc,sr) and topics[0] == TRANSFER:
            _check(len(topics)==3)
            src,dst = map(_topic,topics[1:])
            if not {vault,inv}.intersection((src,dst)) and (emitter,src,dst) not in expected:
                continue
            key, vals = expected.get((emitter,src,dst)), _words(log,1)
        else:
            continue
        _check(key is not None and key not in rows)
        order[key] = index
        rows[key] = vals
    sequence = ["sent","spent","filled","bought","deposited","shares","fees","rebalance"]
    if pool is not None:
        sequence.insert(3,"poolPaid")
        _check("poolPaid" in rows and "spent" in rows and rows["poolPaid"] == rows["spent"])
    if "refund" in rows:
        sequence.append("refund")
    _check(set(sequence)==set(rows))
    _check(sorted(sequence,key=order.get)==sequence)
    dr, price, value, mint = rows["rebalance"]
    gross, refund = rows["sent"][0], rows.get("refund",[0])[0]
    fee, share = rows["fees"]
    _check(mint==1 and price>0 and gross>refund and gross*10**12==value and share<=fee)
    _check(rows["spent"][0] == gross - refund and rows["filled"] == rows["bought"])
    _check(rows["bought"] == rows["deposited"] and rows["bought"][0]>0 and rows["shares"][0]>0)
    return dict(grossUsdc=gross, returnedUsdc=refund, netUsdc=gross-refund, underlyingSats=rows["bought"][0],
                srReceived=rows["shares"][0], srFee=fee, srProtocolShare=share, drBefore=dr, oraclePriceWad=price)


INVENTORY_REDEEMED = "0x61cebccd28d3d4b77adfe9fd001573963c8f53ef2868fe08994cf7626f6127ca"


def inventory_redeem_summary(receipt, contracts, inventory, tx_hash, block_hash, *, venue, pool):
    """Check the complete SR burn, cbBTC advance, DEX execution and USDC return."""
    _check(receipt["status"] == "0x1" and receipt["transactionHash"] == tx_hash
           and receipt["blockHash"] == block_hash)
    _check(all(re.fullmatch(r"0x[0-9a-fA-F]{64}", h) for h in (tx_hash, block_hash)))
    vault, usd, btc, sr, ctl = [contracts[k].lower() for k in
                               ("usdVault", "usd", "underlying", "perpSr", "controller")]
    inv = inventory.lower()
    ids = {vault, usd, btc, sr, ctl, inv}
    _check(len(ids) == 6 and all(re.fullmatch(r"0x[0-9a-f]{40}", x) and int(x,16) for x in ids))
    venue = _address_of_venue(venue, ids)
    pool = _address_of_venue(pool, ids | {venue})
    expected = {(sr, vault, "0x"+"0"*40): "burned", (btc, ctl, vault): "released",
                (btc, vault, inv): "advanced", (btc, inv, venue): "sold",
                (usd, pool, inv): "bought", (btc, venue, pool): "poolPaid",
                (usd, inv, vault): "returned"}
    rows, order, seen = {}, {}, set()
    for log in receipt["logs"]:
        emitter, topics = log["address"].lower(), log["topics"]
        if emitter not in ids or not topics:
            continue
        _check(not log.get("removed") and log["transactionHash"] == tx_hash
               and log["blockHash"] == block_hash and log["blockNumber"] == receipt["blockNumber"])
        index = int(log["logIndex"], 16)
        _check(index not in seen)
        seen.add(index)
        if emitter == vault and topics == [USD_EVENT]:
            key, vals = "rebalance", _words(log, 4)
        elif emitter == ctl and topics[0] == OP_FEES:
            _check(len(topics) == 2 and _topic(topics[1]) == btc)
            key, vals = "fees", _words(log, 2)
        elif emitter == inv and topics[0] == INVENTORY_REDEEMED:
            _check(len(topics) == 2 and re.fullmatch(r"0x[0-9a-fA-F]{64}", topics[1]))
            key, vals = "settled", [int(topics[1], 16), *_words(log, 2)]
        elif emitter in (usd, btc, sr) and topics[0] == TRANSFER:
            _check(len(topics) == 3)
            src, dst = map(_topic, topics[1:])
            if not {vault, inv}.intersection((src, dst)) and (emitter, src, dst) not in expected:
                continue
            key, vals = expected.get((emitter, src, dst)), _words(log, 1)
        else:
            continue
        _check(key is not None and key not in rows)
        order[key], rows[key] = index, vals
    sequence = ["burned", "released", "fees", "advanced", "sold", "bought",
                "poolPaid", "returned", "rebalance", "settled"]
    _check(sorted(rows, key=order.get) == sequence)
    nonce, sats, cash = rows["settled"]
    fee, protocol = rows["fees"]
    dr, price, used, minting = rows["rebalance"]
    released = rows["released"][0]
    _check(minting == 0 and price > 0 and 0 < sats <= released and rows["burned"][0] > 0)
    _check(protocol <= fee and used == released * price // 10**8)
    _check(rows["advanced"] == rows["sold"] == rows["poolPaid"] == [sats])
    _check(cash > 0 and rows["bought"] == rows["returned"] == [cash])
    return dict(nonce=nonce, underlyingSats=sats, receivedUsdc=cash, srBurned=rows["burned"][0],
                idleSats=released-sats, feeSats=fee, protocolSats=protocol, usedWad=used,
                drBefore=dr, oraclePriceWad=price)
