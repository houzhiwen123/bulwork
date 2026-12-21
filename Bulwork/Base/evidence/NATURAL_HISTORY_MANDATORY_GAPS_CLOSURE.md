# Mandatory natural-history gaps — bounded closure

## Verdict

This earlier bounded report left two questions open. Later evidence closed the PairRouter item, so
only one natural-history question remains **UNKNOWN**:

1. no natural top-level Controller `mint2` transaction was established.

These are evidence-availability limits, not claims that either behavior is impossible. No local
synthetic vector is promoted to natural history, and no production behavior changes in this
closure.

## Safety boundary

Only public Base JSON-RPC reads and existing repository evidence were used. No wallet, private key,
signature, transaction broadcast, target storage change, `deal`, `store`, private indexer, or
target implementation source was used.

## Natural direct Controller `mint2`

| Field | Result |
|---|---|
| Controller | `0x682F3a053B0260daD4EbEee3924B1618B330A200` |
| Selector | `0x4ae1f92d` |
| Fixed search range | `52,900,000..58,230,811` |
| Completed OpFees-emitting transaction set | `235` distinct transactions |
| Top-level `flashMint2` in that set | `8` |
| Top-level `mint2` in that set | `0` |
| Completed OpFees scanner RPC calls | `343` |

The OpFees scan is complete only for the event-emitting subset. A second route sampled `reserves()`
at 108 fixed boundaries, observed 15 tranche addresses, and searched transfers into the two Perp
contracts. Its first 50,000-block smoke range saw 18 matching transfers across four transactions
and no direct `mint2`. The full transfer scan did not complete because the shared public archive
endpoint returned HTTP 403.

A fresh 50,000-block official-endpoint check on 2026-11-27 stopped deterministically after the
first `eth_getLogs` request returned HTTP 429. This independently confirms that the bounded stop
condition still applies; the empty fresh result is not counted as coverage.

The existing uncommitted discovery inputs were treated as user-owned and were not modified or
staged. Their reviewed hashes are:

| SHA-256 | Path |
|---|---|
| `49fb3eb35884260fbdbd06a0a760a1dfa91bc6b2ee386ef91f9e932cf7c3bbd2` | `evidence/TARGET_DIRECT_MINT2_PUBLIC_DISCOVERY.md` |
| `0f4593cc8e77376c5aa7095935d451ea4708bd37024784c7c1f4727bac503bb0` | `evidence/target-direct-mint2-public-discovery.json` |
| `71329b65ececffee38a3e4413842ee7460ab344b1c24507753005d4fa73cd69b` | `script/scan_target_direct_mint2.py` |
| `e5dd478f44e5510e40eb8d63938d4ad1173e3fcb35a5f0964cd86025baf827e4` | `script/scan_target_direct_mint2_transfers.py` |

Conclusion: natural direct `mint2` remains **UNKNOWN**. Reopen only with a reproducible public
transaction hash or a user-authorized public archival/indexed source capable of completing the
fixed transfer scan.

## PairRouter fourth word — superseded and closed

The original report treated ABI word 3 as a recipient. A later completed bounded scan found five
successful deposits, including this direct-USD vector:

| Transaction | Block / index | Word 3 / word 5 |
|---|---:|---|
| `0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac` | `57,014,359 / 3` | `usdIn=14,290,000` / `usdToTrade=13,646,177` |

Receipt transfers, full trace and exact pre-state replay prove the static layout is three addresses,
twelve uint256 and one bool. There is no recipient parameter; Notes/refunds settle `msg.sender`.
See `PAIR_ROUTER_DEPOSIT_COMPATIBILITY_CLOSURE.md`.

## Stop decision

No new broad scan is started. Cycling providers or converting the 5.33M-block request into more
than 53,000 free-tier log queries would violate the bounded investigation scope. The coverage
ledger keeps natural direct `mint2` visible as `UNKNOWN`; the PairRouter runtime item is closed.
