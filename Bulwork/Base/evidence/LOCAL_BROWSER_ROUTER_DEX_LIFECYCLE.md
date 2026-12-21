# Local browser Router/DEX lifecycle

## Classification and boundary

- Evidence class: `LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION`.
- Chain: loopback-only Anvil, chain ID `8453`; the run restores an Anvil snapshot on completion.
- Browser: real headless Chrome using the production EIP-1193 transaction path.
- Account: deterministic unlocked local administrator `0x00000000000000000000000000000000000A11cE`.
- No wallet, private key, signature, public RPC, or public-chain broadcast was used.
- This validates our local clean-room lifecycle. It is not target-confirmed 2Factor behavior.

## Executed paths

The browser executed fifteen local transactions through the production final simulation, gas estimation, submission,
receipt, confirmation, and canonical-block checks.

| Path | Input | Exact observed result |
|---|---:|---|
| SingleAsset USD deposit | `100000000` USDC raw | `100000000000000000000` USD notes |
| SingleAsset USD redeem | all minted notes | `100000000` USDC raw; notes and supplies restored |
| Pair deposit | `60000` cbBTC raw | `4000671000000000000` USD notes + `499123392092539` JR notes |
| DEX partial fill | requested `10000`, maximum `5000` | actual total spend `55000`; `5000` cbBTC refunded |
| Pair exact redeem | all newly minted notes | `4000671` USDC + `49830` cbBTC |
| Senior Router deposit | `100000` cbBTC raw | `800000000000000` Senior notes |
| Senior Router exact redeem | all newly minted notes | `80001` cbBTC raw; Senior notes restored |
| Senior recovery deposit | `1000000` cbBTC raw | `9600000000000000` Senior notes after one receipt-RPC interruption |

The Pair exact-redeem round trip restores USDC, cbBTC, Perp SR, USD-note, and JR-note supplies. Perp JR supply
increases by `13573869`: `13573868` is held by Controller as the operation fee and `1` remains in Junior Vault
from integer rounding. Those holder deltas exactly equal the supply delta; neither Router retains dust.

## Failure boundaries and atomicity

- Pair redeem with `minUsdOut = 4000671` succeeds.
- Raising it by one unit to `4000672` fails with `SlippageTooHigh()` selector `0x850c6f76` during final simulation.
- The failed boundary broadcasts no PairRouter transaction and preserves user balances and session state.
- Disabling the local DEX makes Pair deposit fail with `ExecutionDisabled()` selector `0x7d75c073` during final
  simulation. It also broadcasts no PairRouter transaction and preserves balances and session state.
- PairRouter holds zero USDC, cbBTC, Perp SR, Perp JR, USD notes, and JR notes after success and failure paths.
- Senior redeem with `minUnderlyingOut = 80001` succeeds; raising it by one unit fails with the same
  `SlippageTooHigh()` selector during final simulation and broadcasts no UnderlyingSingleAssetRouter call.
- An injected `eth_sendTransaction` failure before forwarding creates no transaction and changes no balance.
- An injected `eth_getTransactionReceipt` failure after forwarding produces `RPC_UNAVAILABLE`, then recovers to
  `CONFIRMED`. Exactly one protocol transaction is broadcast; the client does not resend it.
- The recovery deposit is redeemed in the same run. Senior-note balance and total supply return to their initial
  values, and the Router retains no token or note dust.

## Reproduction

With the existing research devnet running:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
npm run router-dex-check
```

Machine-readable evidence and regression lock:

- `frontend/fixtures/local-router-dex-lifecycle.json`
- `frontend/tests/local-router-dex-lifecycle-report.mjs`
