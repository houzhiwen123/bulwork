"""Read-only Base audit. Never used to authorize fills or release funds.

Count every vault cash transfer, including rebates after Rebalanced. Only the
specific routes observed in the pinned public sample are classified here.
"""
import re
from .settlement import OP_FEES, TRANSFER, USD_EVENT, _words, _topic

ZERO = "0x" + "0" * 40
BTC_SR = "0x805d7ee7f03de39f2f30f3a7069c6d46642398cb"
JR_ENTRY = "0xbf0f2aa8784a1a459c7e2eb87cf25e5cabf4d296"
INVENTORIES = {"0x7f3d9ca062371429666018e949fbcb39fa602e25",
               "0x2a36d7175602cb509e8294e09c10d5308bd2b041"}


def _require(ok):
    if not ok:
        raise ValueError("Unsupported or inconsistent Base receipt")


def reconcile(receipt, contracts, tx_hash, block_hash):
    """Amounts in native token units. USDC delta is signed from the vault's perspective."""
    _require(all(re.fullmatch(r"0x[0-9a-f]{64}", x) for x in (tx_hash, block_hash)))
    _require(receipt["status"] == "0x1" and receipt["transactionHash"] == tx_hash
             and receipt["blockHash"] == block_hash)
    ctl, vault, jv, usd, btc, sr, jr = [contracts[k].lower() for k in
        ("controller", "usdVault", "jrVault", "usd", "underlying", "perpSr", "perpJr")]
    ids = {ctl, vault, jv, usd, btc, sr, jr, BTC_SR, JR_ENTRY, ZERO} | INVENTORIES
    _require(len(ids) == 12 and all(re.fullmatch(r"0x[0-9a-f]{40}", a) for a in ids))
    fees, events, moves = [], [], []
    last = -1
    for log in receipt["logs"]:
        _require(log.get("removed") is False and all(log[k] == receipt[k] for k in
                ("transactionHash", "blockHash", "blockNumber", "transactionIndex")))
        n = int(log["logIndex"], 16)
        _require(n > last)
        last = n
        a, topics = log["address"].lower(), log["topics"]
        if a == ctl and topics[:1] == [OP_FEES]:
            _require(len(topics) == 2)
            fees.append((n, _topic(topics[1]), *_words(log, 2)))
        elif a == vault and topics[:1] == [USD_EVENT]:
            _require(len(topics) == 1)
            events.append((n, *_words(log, 4)))
        elif a in (usd, btc, sr, jr) and topics[:1] == [TRANSFER]:
            _require(len(topics) == 3)
            src, dst = map(_topic, topics[1:])
            if {src, dst} & {ctl, vault, BTC_SR, jv}:
                moves.append((a, src, dst, n, _words(log, 1)[0]))
    _require(len(fees) == 1)
    idx, token, fee, protocol = fees[0]
    _require(token in (jr, sr, btc) and protocol <= fee)
    mint = token != btc
    payee = JR_ENTRY if token == jr else vault if events else BTC_SR
    legs = list(moves)

    def take(asset, src, dst):
        matches = [m for m in legs if m[:3] == (asset, src, dst)]
        _require(len(matches) == 1 and matches[0][-1] > 0)
        legs.remove(matches[0])
        return matches[0][3:]

    k, gross = take(token, ZERO if mint else jr, ctl)
    l, net = take(token, ctl, payee)
    _require(k < l < idx and gross == net + fee)
    info = dict(tx=tx_hash, block=int(receipt["blockNumber"], 16), blockHash=block_hash,
                token=token, gross=gross, net=net, fee=fee, protocol=protocol)
    if token == jr:
        j, units = take(jr, JR_ENTRY, jv)
        _require(not events and idx < j and units == net and not legs)
        return dict(info, route="jr-entry")
    h, units = take(btc, payee, sr) if mint else take(sr, payee, ZERO)
    _require(h < k)
    if payee == BTC_SR:
        _require(not legs)
        return dict(info, route="btc-sr-mint" if mint else "btc-sr-redeem")
    _require(len(events) == 1)
    end, dr, price, value, direction = events[0]
    _require(idx < end and price > 0 and direction == int(mint))
    peers = {x for m in legs for x in m[1:3] if x != vault}
    _require(len(peers) == 1 and peers <= INVENTORIES)
    inv, = peers
    cash = [m for m in legs if m[:3] == (usd, inv, vault)]
    for m in cash:
        legs.remove(m)
    extra = [m[-1] for m in cash if m[3] > end]
    _require(len(extra) <= 1 and all(x > 0 for x in extra))
    rebate = sum(extra)
    if mint:
        p, paid = take(usd, vault, inv)
        b, sats = take(btc, inv, vault)
        _require(b < h and (p < b or idx < p < end) and sats == units)
        _require(len(cash) == len(extra) and rebate < paid and value == paid * 10**12)
        route = "usd-mint-usdc-first" if p < b else "usd-mint-btc-first"
        main = -paid
        idle = 0
    else:
        b, sats = take(btc, vault, inv)
        main_cash = [m for m in cash if m[3] < end]
        _require(len(main_cash) == 1 and idx < b < end and sats <= net)
        p, main = main_cash[0][3:]
        _require((p < h or b < p < end) and main > 0 and value == net * price // 10**8)
        route = "usd-redeem-usdc-first" if p < h else "usd-redeem-btc-first"
        idle = net - sats
    _require(not legs)
    return dict(info, route=route, inventory=inv, exchangedSats=sats, idleSats=idle,
                primaryUsdc=main, extraUsdc=rebate, deltaUsdc=main + rebate,
                usedWad=value, oraclePriceWad=price, drBefore=dr)
