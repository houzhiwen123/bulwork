"""Build a fixed-block Base inventory order from a configured vault and venue.

This is a dedicated authorized order path. No public-maintenance task can
schedule it. It never accepts arbitrary calldata or invokes a signer.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


def _address(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch("0x[0-9a-fA-F]{40}", value) or int(value, 16) == 0:
        raise ValueError("invalid Base market address")
    return value.lower()


def _encode(*values: int) -> str:
    if any(type(v) is not int or v < 0 or v >= 2**256 for v in values):
        raise ValueError("invalid ABI integer")
    return "".join(f"{v:064x}" for v in values)


@dataclass(frozen=True)
class Market:
    chain: int
    inventory: str
    keeper: str
    vault: str
    venue: str
    usd: str
    btc: str


def plan_mint(rpc: Any, market: Market, *, limit_usdc: int) -> dict | None:
    """Compatibility entry point. A sell signal must never become a mint."""
    return _plan(rpc, market, limit_usdc=limit_usdc, direction="mint")


def plan_redeem(rpc: Any, market: Market, *, limit_usdc: int) -> dict | None:
    return _plan(rpc, market, limit_usdc=limit_usdc, direction="redeem")


def plan_order(rpc: Any, market: Market, *, limit_usdc: int) -> dict | None:
    """Select exactly one direction from a single block's vault terms."""
    return _plan(rpc, market, limit_usdc=limit_usdc, direction="auto")


def _plan(rpc: Any, market: Market, *, limit_usdc: int, direction: str) -> dict | None:
    """Return a simulated expiring request or None when no complete lot fits.

    limit_usdc and both dollar amounts in the result are raw USDC (6 decimals).
    A pinned operator limit is required even when an on-chain session is larger.
    """
    if type(limit_usdc) is not int or not 0 < limit_usdc < 2**256:
        raise ValueError("configure a positive USDC limit")
    if market.chain not in (31337, 8453) or int(rpc.request("eth_chainId", []), 16) != market.chain:
        raise ValueError("unexpected network")
    inv, sender, vault, venue, usd, btc = [
        _address(x) for x in (market.inventory, market.keeper, market.vault, market.venue, market.usd, market.btc)
    ]
    if len({inv, sender, vault, venue, usd, btc}) != 6:
        raise ValueError("duplicate market identity")
    block = rpc.request("eth_getBlockByNumber", ["latest", False])
    tag, snapshot = block["number"], block["hash"]
    if not re.fullmatch("0x[0-9a-fA-F]{64}", snapshot) or int(snapshot, 16) == 0 or not re.fullmatch("0x[0-9a-fA-F]+", tag):
        raise ValueError("invalid block")

    def words(to, data, size=1):
        result = rpc.request("eth_call", [{"from": sender, "to": to, "data": data}, tag])
        if not isinstance(result, str) or not re.fullmatch("0x[0-9a-fA-F]{%d}" % (64*size), result):
            raise ValueError("invalid inventory reply")
        return tuple(int(result[i:i+64],16) for i in range(2,len(result),64))

    for contract, selector, required in (
        (inv, "0xaced1661", sender), (inv, "0xfbfa77cf", vault), (inv, "0xa270a737", venue),
        (vault, "0x3db7cbb5", venue), (vault, "0xd63a6ccd", usd), (vault, "0x6f307dc3", btc),
    ):
        if words(contract, selector) != (int(required,16),):
            raise ValueError("configured Base market does not match its on-chain dependencies")
    if words(vault,"0xb64230ba"+_encode(int(inv,16))) != (1,):
        raise ValueError("inventory is not authorized")
    if words(venue,"0xe4020804") != (1,):
        return None
    t_in,t_out,sats,gross,sell_in,sell_out,reverse_in,reverse_out = words(vault,"0xf37e531a",8)
    if t_in != int(btc,16) or t_out != int(usd,16):
        raise ValueError("wrong inventory assets")
    if (sell_in, sell_out) != (t_out, t_in):
        raise ValueError("wrong reverse inventory assets")
    if reverse_in or reverse_out:
        if direction == "mint" or not (reverse_in and reverse_out) or sats or gross:
            return None
        return _sale(words, rpc, market, tag, snapshot, block, limit_usdc, reverse_out)
    if direction == "redeem" or not sats or not gross:
        return None

    # The price cushion in the vault terms may exceed the actual session budget.
    # Cap the advance itself, even if the later refund would bring net cost below it.
    active, minting, budget, _ = words(vault, "0xae476d7b", 4)
    if active not in (0, 1) or minting not in (0, 1):
        raise ValueError("invalid session flags")
    if active and not minting:
        return None
    gross = min(gross, limit_usdc, budget//10**12, words(vault,"0x048e1399")[0])
    minimum, = words(vault,"0x9ce558dd")
    if not gross or gross*10**12 < minimum:
        return None

    def quote(sell):
        return words(venue,"0xb6466384"+_encode(t_out,t_in,sell))[0]

    sats = min(sats, quote(gross))
    if not sats:
        return None
    # The maker may be filling only part of the vault capacity. Read the
    # signed-spread price for the actual lot at exactly the original block.
    asset, cash, lot, limit = words(vault, "0x31d32a99"+_encode(sats), 4)
    if (asset, cash, lot) != (t_in, t_out, sats):
        raise ValueError("unexpected buy terms")
    gross = min(gross, limit)
    if not gross or gross*10**12 < minimum:
        return None
    if words(vault, "0x4ef8e2d2"+_encode(t_in, t_out, sats, gross)) != (1,):
        return None

    # Find the smallest cash amount that will deliver this exact cbBTC lot.
    low, high = 0, gross
    if quote(high) < sats:
        return None
    while high-low > 1:
        mid = (low+high)//2
        if quote(mid) < sats:
            low = mid
        else:
            high = mid
    if quote(high) != sats:
        return None
    nonce, = words(inv, "0xaffed0e0")
    deadline = int(block["timestamp"],16)+300
    calldata = "0xa7343d53"+_encode(nonce,gross,high,sats,deadline)
    words(inv,calldata,0)
    if rpc.request("eth_getBlockByNumber", [tag,False])["hash"] != snapshot:
        raise ValueError("quote block replaced")
    return dict(direction="mint", budgetUsdc=gross, chainId=market.chain, blockNumber=tag, blockHash=snapshot, sender=sender, target=inv,
                nonce=nonce, calldata=calldata, deadline=deadline, grossUsdc=gross,
                netUsdc=high, returnedUsdc=gross-high, underlyingSats=sats)


def _sale(words, rpc, market, tag, snapshot, block, limit, max_sats):
    """Redeem SR, sell the net cbBTC, require all quoted proceeds at the vault."""
    vault, inv, venue = map(_address, (market.vault, market.inventory, market.venue))
    usd, btc = int(market.usd, 16), int(market.btc, 16)
    active, minting, budget, _ = words(vault, "0xae476d7b", 4)
    if active not in (0, 1) or minting not in (0, 1):
        raise ValueError("invalid session flags")
    if active and minting:
        return None
    minimum, = words(vault, "0x9ce558dd")
    fee, = words(vault, "0x2704dae5")
    cap, price, mint, _, supply, value, *_ = words(vault, "0x2e719f5d", 10)
    wad = 10**18
    if mint or not price or not supply or not value or fee >= wad:
        return None
    # Nominal redeem capacity uses gross sats. The vault's sell terms use
    # net sats after the maximum redemption fee. Never mix the two units.
    gross_cap = min(cap, min(budget, limit * 10**12) * 10**8 // price)
    sats = min(max_sats, gross_cap * (wad-fee) // wad)
    if not sats or gross_cap * price // 10**8 < minimum:
        return None

    def price_for(n):
        return words(venue, "0xb6466384" + _encode(btc, usd, n))[0]

    def floor_for(n):
        asset, cash, floor, lot = words(vault, "0x5f767347" + _encode(n), 4)
        if (asset, cash, lot) != (usd, btc, n):
            raise ValueError("unexpected sell terms")
        return floor

    if price_for(sats) > limit:
        low, high = 0, sats
        while high - low > 1:
            mid = (low + high) // 2
            if price_for(mid) <= limit:
                low = mid
            else:
                high = mid
        sats = low
    if not sats:
        return None
    lot, fill_cash = words(venue, "0xf5381e90" + _encode(btc, usd, sats, floor_for(sats)), 2)
    if not 0 < lot <= sats:
        return None
    proceeds, floor = price_for(lot), floor_for(lot)
    if fill_cash != proceeds or not floor or not floor <= proceeds <= limit:
        return None
    if words(vault, "0x4ef8e2d2" + _encode(usd, btc, proceeds, lot)) != (1,):
        return None
    gross = (lot*wad + wad-fee-1) // (wad-fee)
    nominal = gross * price // 10**8
    if nominal < minimum or gross > gross_cap:
        return None
    # Bound the operation by both its redemption value and the actual USDC
    # proceeds. The full simulation checks fees, balance changes and rounding.
    reserved = max(proceeds, (nominal+10**12-1)//10**12)
    if reserved > limit:
        return None
    nonce, = words(inv, "0xaffed0e0")
    deadline = int(block["timestamp"], 16) + 300
    calldata = "0x23c7cd0b" + _encode(nonce, lot, proceeds, deadline)
    words(inv, calldata, 0)
    if rpc.request("eth_getBlockByNumber", [tag, False])["hash"] != snapshot:
        raise ValueError("quote block replaced")
    return dict(direction="redeem", chainId=market.chain, blockNumber=tag, blockHash=snapshot,
                sender=_address(market.keeper), target=inv, nonce=nonce, calldata=calldata,
                deadline=deadline, budgetUsdc=reserved, receivedUsdc=proceeds,
                underlyingSats=lot, minUsdc=floor)
