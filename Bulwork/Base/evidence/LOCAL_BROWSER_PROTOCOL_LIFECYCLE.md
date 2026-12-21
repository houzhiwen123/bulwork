# Local browser → protocol lifecycle

## Classification and boundary

- Evidence class: `LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION`.
- Chain: loopback-only Anvil, chain ID `8453`.
- Account: deterministic unlocked local administrator `0x00000000000000000000000000000000000A11cE`.
- Signing: none. The browser uses an injected EIP-1193 bridge and `eth_sendTransaction` against Anvil's unlocked account.
- Network: no public RPC, wallet, private key, signature, or public broadcast was used.
- Isolation: the run takes an Anvil snapshot and restores it after recording the observations.
- This is evidence for our local clean-room implementation. It is not a claim about target 2Factor behavior.

## Executed browser path

The production browser page was connected to a fresh `DeployGenesisLocal` deployment. The test used the Junior
`UnderlyingPerpVault` path and drove the same quote, review, final simulation, wallet submission, receipt,
canonical-block, and journal-recovery code used by the UI.

| Step | Browser action | Actual transaction | Exact result |
|---|---|---|---|
| 1 | Approve cbBTC | ERC20 `approve` (`0x095ea7b3`) | confirmed |
| 2 | Approve cbBTC-Jr | ERC20 `approve` (`0x095ea7b3`) | confirmed |
| 3 | Deposit | Vault `deposit` (`0xe2bbb158`) | `1e8` cbBTC + `1e8` JR → `1e18` notes |
| 4 | Redeem | Vault `redeem` (`0xdb006a75`) | `1e18` notes → `1e8` cbBTC + `1e8` JR |

Every transaction was mined by the local Anvil node and observed through a canonical receipt with at least two
confirmations. The durable browser journal contains four `CONFIRMED` records: two approvals and two protocol calls.

## Exact balance assertions

| State | cbBTC | cbBTC-Jr | JR Vault notes |
|---|---:|---:|---:|
| Initial | `1000000999` | `11999899080000` | `9999990000000000` |
| After deposit | `900000999` | `11999799080000` | `1009999990000000000` |
| After redeem | `1000000999` | `11999899080000` | `9999990000000000` |

The deposit deltas match the quote exactly. The exact redeem restores all three user balances to the initial values.
After deposit, the Portfolio page showed the updated JR holding `119997.9908`, while the Keeper position showed the
updated Vault-note balance `1.009999`.

## Final-simulation failure and atomicity

The natural post-Genesis administrator balance is `0.009999` notes because the minimum-liquidity share remains
locked. The UI was asked to redeem `0.01` notes:

1. the read-only quote was constructed;
2. the wallet performed the final `eth_call` immediately before submission;
3. the Vault reverted with ERC20 insufficient-balance selector `0xe450d38c`;
4. no fifth transaction was broadcast;
5. cbBTC, cbBTC-Jr, and notes balances remained byte-for-byte unchanged.

This closes the browser failure-atomicity case without `deal`, storage mutation, fabricated wallet balances, or a
mock receipt.

## Reproduction

Start the existing local devnet, then run:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
npm run protocol-wallet-check
```

Machine-readable evidence:

- `frontend/fixtures/local-protocol-wallet-lifecycle.json`
- `frontend/fixtures/local-protocol-wallet-lifecycle.png`
- `frontend/tests/local-protocol-wallet-lifecycle-report.mjs`
