# Local product wallet matrix

## Classification and boundary

- Evidence class: `LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION`.
- Chain: loopback-only Anvil, chain ID `8453`; every vector restores its snapshot after recording results.
- Account: deterministic unlocked local administrator `0x00000000000000000000000000000000000A11cE`.
- Submission: the production EIP-1193 wallet client performed final simulation, gas estimation, local transaction
  submission, receipt validation, and confirmation tracking.
- No wallet private key, signature, public RPC, or public-chain broadcast was used.
- These observations validate the local clean-room product paths. They are not target 2Factor evidence.

## Direct Controller paths

Each direction starts from the same local deployment state and independently performs mint, exact redeem, and the
`minOut + 1` failure boundary.

| Product | cbBTC in | Perp out | Exact cbBTC redeem | Round-trip cost | `minOut + 1` |
|---|---:|---:|---:|---:|---|
| Junior | `100000` | `7998667533` | `99983` | `17` raw cbBTC | `0xbc3944e7`, no broadcast |
| Senior | `100000` | `8000000000` | `100000` | `0` | `0xbc3944e7`, no broadcast |

For both products, the failed boundary leaves cbBTC, Perp, and Vault-note balances byte-for-byte unchanged. Exact
redeem restores the user's Perp balance to its starting value.

The research-devnet administrator already has a maximum cbBTC allowance to Controller from Genesis, so the local
mint cannot prove the zero-residual-allowance property. The separate disposable MetaMask acceptance run proves an
exact approval was fully consumed for a fresh wallet. Direct Perp redemption follows the target replay preparation
and grants an exact Perp allowance to Controller. The local Controller uses its privileged burn path and does not
consume that allowance; the exact approved amount therefore remains after redemption. This is an observed
authorization-lifecycle difference, not an asset-accounting failure.

## Pair Vault paths

Both Vaults independently executed the production pair path:

| Product | cbBTC used | Perp used | Notes minted | Exact redeem loss | Over-balance boundary |
|---|---:|---:|---:|---:|---|
| Junior | `100000000` | `100000000` | `1e18` | `0 / 0` | `0xe450d38c`, no broadcast |
| Senior | `100000000` | `100000000` | `1e18` | `0 / 0` | `0xe450d38c`, no broadcast |

Both exact deposits consume their exact token allowances. Redeeming the newly minted notes restores the user's
cbBTC, Perp, and note balances exactly. Attempting the account's full post-deposit note balance plus one unit fails
during final simulation and leaves all balances unchanged.

## Combined automated coverage

This matrix complements two existing real-Anvil suites:

1. `protocol-wallet-check`: browser Junior pair deposit/redeem, journal confirmation, and natural insufficient-note
   failure.
2. `router-dex-check`: USD single-asset, PairRouter, Senior single-asset, 50% DEX partial fill/refund, exact
   `minOut` boundaries, DEX-disabled rollback, and RPC interruption recovery.
3. `direct-vault-wallet-check`: Junior/Senior direct Controller and pair-Vault success/failure matrix described here.

Together the automated suites cover direct, Vault, Router, DEX, simulation failure, receipt recovery, and atomic
rollback paths with local state-changing transactions. The disposable MetaMask golden-path result remains the
separate injected-extension acceptance check.

## Reproduction

With the existing research devnet running:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
npm run direct-vault-wallet-check
```

Machine-readable evidence and regression lock:

- `frontend/fixtures/local-direct-vault-wallet-matrix.json`
- `frontend/tests/local-direct-vault-wallet-matrix-report.mjs`
