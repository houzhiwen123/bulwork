# Local injected-wallet acceptance

Classification: `LOCAL-CLEANROOM / SYNTHETIC-LOCAL`. This is not target 2Factor evidence and no
public-chain transaction was sent.

Date: 2026-12-01 (Asia/Shanghai)

## Environment

- Wallet: MetaMask browser extension, disposable test account.
- Frontend: `http://127.0.0.1:4174`.
- RPC: `http://127.0.0.1:8546` (loopback only).
- Chain: `Factor Cleanroom Local`, chain ID `31337` (`0x7a69`).
- Deployment: `.keeper/wallet-acceptance/deployment.json`.
- Transaction mode: enabled; WalletConnect mode: disabled.

## Observed result

| Check | Result |
|---|---|
| Connect the injected account to the local frontend | PASS |
| Add the dedicated local network without replacing Base RPC | PASS |
| Switch from Base to chain ID 31337 | PASS |
| Frontend displays the connected account | PASS |
| Read deployed Perp/Vault balances through MetaMask | PASS |
| Fund the disposable account with synthetic local cbBTC/USDC/ETH | PASS |
| Direct Junior quote for 0.001 cbBTC | PASS; 79.98667533 cbBTC-Jr exact output |
| `minOut + 1` quote boundary | PASS; simulated REVERT |
| Exact-amount cbBTC approval | PASS; confirmed with 2 local blocks |
| Direct Junior mint | PASS; confirmed with 2 local blocks |
| Portfolio refresh after mint | PASS; 79.9866 cbBTC-Jr / 0.00100 BTC claim |
| Public-chain transaction broadcast | NO |

The Portfolio changed from `Loading wallet balances...` to concrete balance rows after the network
switch. MetaMask displayed `Factor Cleanroom Local`, confirming the wallet and frontend were bound
to the same loopback deployment.

The first send attempt returned MetaMask error `4100` because the site permission predated the
custom-network connection. Disconnecting and reconnecting the loopback origin repaired the stale
permission. The second attempt completed the full user path:

1. quote and `minOut + 1` failure preview;
2. exact cbBTC approval;
3. direct Junior mint;
4. receipt confirmation and Portfolio refresh.

Exact post-state from local RPC:

- cbBTC wallet balance: `99,900,000` raw (`0.99900000` cbBTC);
- cbBTC-Jr wallet balance: `7,998,667,533` raw (`79.98667533` cbBTC-Jr);
- remaining Controller allowance: `0`;
- protocol receipt status: `1`;
- protocol transaction gas used: `413,623`.

The local approval transaction was `0x662b14955f368bd5af9aea79d52900bf3b9c84fdb423689baebfa256eb1c10e1`.
The local protocol transaction was `0xad1093b082fdfcb0ad486937c9974be57c0fe2cc13c9956614077b05ebf8932f`.

## Regression

- `npm run check`: PASS.
- Base-compatible RC path against loopback chain ID 8453: PASS.
- Local chain metadata and `wallet_addEthereumChain` payload are covered by unit tests.
- Multi-wallet injection explicitly prefers MetaMask and is covered by unit tests.
- Simulation and gas-estimation failures now have distinct user-visible diagnostics.

This closes injected-wallet connection, network addition/switching, local approval, local protocol
submission, confirmation tracking, and post-transaction balance loading. It remains synthetic local
evidence and does not establish production Base readiness.
