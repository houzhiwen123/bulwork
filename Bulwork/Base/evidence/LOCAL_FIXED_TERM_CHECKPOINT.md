# Local fixed-term inventory checkpoint

## Classification

This is `LOCAL-CLEANROOM/BNB-DESIGN` evidence for the independently implemented frontend service.
It does not claim that the target 2Factor frontend uses the same cursor, file format or recovery
strategy. No wallet, private key, signature or public-chain broadcast is used.

## Durable boundary

The browser never supplies or writes the checkpoint. The loopback Node service serializes runtime
inventory reads, loads the local checkpoint and writes the replacement with an atomic temporary-file
rename only after the complete runtime snapshot succeeds.

The versioned checkpoint is bound to:

- chain ID;
- configured BondsManager;
- configured underlying token;
- deployment block;
- cursor block number and canonical block hash.

It stores only decoded `BondCreated` candidates. Every read still revalidates both Tranche records,
the reciprocal pair, bond ID, Manager address, `isValidBond` and both `isValidTranche` results.
The checkpoint therefore avoids historical log rescans but never replaces live asset validation.

## Incremental and recovery behavior

- A valid cursor scans only `cursor + 1` through the pinned head.
- Log RPC requests remain paged in 5,000-block chunks; there is no 250,000-block lifetime limit.
- A current cursor performs zero `eth_getLogs` requests.
- Malformed JSON is classified `CORRUPT` and rebuilt from the deployment block.
- Wrong chain, Manager, underlying or deployment block is rejected as a binding mismatch and rebuilt.
- If the canonical cursor hash differs or the chain is shorter than the cursor, the stored candidates
  are discarded and the canonical history is rebuilt from the deployment block.
- The pinned head hash is read again after candidate validation. A reorg during the scan aborts the
  snapshot, so a mixed-history checkpoint is never committed.

## Regression matrix

`frontend/tests/runtime.mjs` and `frontend/tests/inventory-checkpoint.mjs` cover:

- cold bootstrap;
- restart/resume with zero rescanned blocks;
- a cursor above block 300,000 scanning only the next ten blocks;
- cursor-hash mismatch and full rebuild;
- chain and Manager binding mismatch with full rebuild;
- missing and corrupt files;
- atomic replacement without leftover temporary files;
- rejection of more than 4,096 cached or newly scanned event candidates;
- continued Manager and Tranche validation of cached candidates.

The loopback Anvil integration report is frozen in
`frontend/fixtures/local-fixed-term-inventory-regression.json`. It records the pre-issuance cursor,
one-block incremental issuance scan, repeated zero-block scan and final cursor hash.

The frozen run started at local block 8 with one manifest-seeded Bond (`COLD_START`), issued a
second Bond at block 9, then resumed from the stored block-8 cursor and scanned exactly one block.
A second restart at the same block returned `RESUMED`, scanned zero blocks and still verified both
Bonds. The final stored cursor is block 9 with canonical hash
`0x10563dbce69d956f63994ffc089090a50ded63ed37bbf0a679224413c43126af`.
