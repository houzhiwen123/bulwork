# Local fixed-term event inventory

## Classification

This is `LOCAL-CLEANROOM/BNB-DESIGN` evidence for the independently implemented deployment. It is
not a claim about the target frontend's indexer or internal architecture.

No public-chain transaction, wallet, private key, signature, target storage mutation, or target
broadcast was used. The integration vector uses only an auto-impersonated account on loopback
Anvil.

## Discovery authority

`BondsManager.createBond()` emits:

```solidity
BondCreated(bondID, underlying, srTrancheRatio, maturityDate, senior, junior, openPrice)
```

The frontend runtime treats this event only as a discovery hint. It does not trust an arbitrary
event payload. The deployment manifest still seeds the first issued Bond, and later candidates are
accepted only after all of the following live checks pass:

- the log emitter is the configured BondsManager;
- the event topic and six-word data layout are exact;
- the event underlying equals the configured underlying;
- both `Tranche.data()` records agree on the bond ID and identify opposite sides;
- token and reciprocal-counterpart addresses match the candidate pair;
- both Tranches identify the configured BondsManager;
- `BondsManager.isValidBond(bondID)` is true;
- `BondsManager.isValidTranche(sr)` and `isValidTranche(jr)` are true.

## Bounded scan and reorg behavior

- Scan start: manifest deployment block plus one. The first Bond remains the manifest seed.
- Scan end: the block number pinned at the start of the runtime snapshot.
- Page size: 5,000 blocks.
- Each RPC page is bounded to 5,000 blocks. The later durable-checkpoint phase removed the old
  250,000-block lifetime cap; normal reads scan only after the verified cursor, while a missing or
  invalid cursor rebuilds canonical history from deployment.
- Logs marked `removed` are ignored.
- Candidates are ordered by block, transaction index and log index.
- A repeated bond ID with the same verified pair is deduplicated. A conflicting pair is rejected.
- The durable extension verifies the cursor block hash. A mismatch discards cached candidates and
  reconstructs the inventory from canonical history.

## Real local multi-issue regression

`frontend/scripts/fixed-term-inventory-regression.mjs` starts from the frozen deployment manifest,
advances only the local Anvil clock, calls the local issuer from the manifest admin through Anvil
auto-impersonation, and then reads the normal runtime snapshot. The frozen run in
`frontend/fixtures/local-fixed-term-inventory-regression.json` observed:

| Field | Before | After |
|---|---:|---:|
| Manifest seeds | 1 | 1 |
| Event candidates | 1 | 2 |
| Verified Bonds | 2 | 3 |
| Duplicate rows after a repeated snapshot | — | 0 |

Both post-manifest Bonds were discovered from `BondCreated`, then independently verified against the
Manager and their Tranche metadata. No manifest edit was made between issuances.

## Frontend consumption

The Portfolio and fixed-term `redeemAll` flow use the verified runtime inventory. Wallet balance
reads no longer stop at the manifest seed list; newly discovered Senior and Junior addresses are
included automatically. The manifest list remains a safe fallback when the runtime is unavailable.

This does not change the remaining target boundary: target post-signature receipts, events and
balance changes remain `UNKNOWN`.

See `LOCAL_FIXED_TERM_CHECKPOINT.md` for the durable cursor and reorg-recovery extension.
