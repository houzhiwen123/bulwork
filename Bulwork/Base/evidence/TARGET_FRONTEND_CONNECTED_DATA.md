# Target frontend connected-state and data semantics

## Scope

Version-locked observation of the public `https://app.2factor.finance` frontend on 2026-11-29.
The probe used a fresh Chrome profile. The ordinary connect-modal capture had no wallet extension.
The connected Portfolio capture used a synthetic EIP-1193 provider with the burn address
`0x000000000000000000000000000000000000dEaD`. It had no private key, rejected all signing and
transaction methods, and proxied read-only RPC calls only.

Classification: `TARGET-OBSERVED/SYNTHETIC-READ-ONLY-PROVIDER`.

## Confirmed connect entry

Clicking `CONNECT` opens an AppKit dialog titled `Connect Wallet`. The observed public choices were:

- WalletConnect / QR Code;
- My Wallet;
- Trust Wallet;
- MetaMask;
- Binance Wallet;
- Search Wallet.

The evidence screenshot is `frontend/fixtures/target-connected-data/connect-entry-desktop.png`.
Wallet names document an interoperability surface; target wallet logos are evidence only and are
not production assets in the clean-room frontend.

## Confirmed connected Portfolio surface

The read-only provider was discovered automatically with only `eth_accounts` and `eth_chainId`.
The target rendered:

- the shortened account in the header;
- `Portfolio`;
- total USD value and total BTC claims;
- rows for `cbBTC-Jr` and `cbBTC-Sr` with Balance, BTC Claim and USD Value;
- a `Fixed-term Tranches` table with Class, Maturity, ID, Balance, BTC Claim and USD Value;
- `No fixed-term tranches` for the zero-position synthetic address.

No signature, approval or transaction request occurred. The evidence screenshot is
`frontend/fixtures/target-connected-data/synthetic-connected-portfolio-desktop.png`.

The local frontend now uses this confirmed layout but calculates balances and claims only from the
local clean-room deployment. It does not read or mirror target user positions.

## Confirmed public data inputs

The disconnected pages issue public requests to:

| Endpoint | Observed role |
|---|---|
| `/2factor/base/bonds` and `/bonds-older` | Bond dates, prices, claims, supplies and maturity state |
| `/2factor/base/perp-controller` | `subDR`, `vmDR`, target ratio/VM and liquidity parameters |
| `/2factor/base/perp-tokens` | Perp supply, reserve value, price per share, VM and underlying price |
| `/2factor/base/rebalance-events` | Historical rebalance series including DRs, JR VM, reserves, prices, direction and value |
| `/2factor/base/reserve-tranches/{jr,sr}` | Dashboard reserve composition |
| `/2factor/base/transactions/{jr,sr}` | Public transaction tables |
| `/rpc/base` | Batched read-only `eth_call` requests |

The observation stores the shape and a sanitized protocol-data series. User addresses, transaction
hashes, raw response bodies, cookies and wallet data are not stored.

## Confirmed chart surface

- Junior and Senior each render one `618 × 300` canvas.
- Junior exposes Backtest/Live plus `1M`, `3M`, `6M`, `1Y`, `ALL`.
- Senior exposes `1M`, `3M`, `6M`, `1Y`, `ALL`.
- Dashboard rendered eight large chart canvases in the observed desktop state.
- The public rebalance response contained the historical inputs needed for JR VM, DR and funding
  series. The follow-up derivation in `TARGET_FRONTEND_CHART_SEMANTICS.md` exactly reconstructs the
  observed Senior 7-day value for this snapshot and bounds the remaining formula uncertainty.

## Remaining UNKNOWN

- Exact non-zero connected Portfolio rounding for every class and fixed-term tranche.
- Senior current-APY smoothing/rounding beyond the one-snapshot candidate, Junior 7-day aggregation,
  and every exact range-filter boundary.
- WalletConnect session establishment and post-signature target screens.
- Connected Keeper deposit/withdraw modals and capacity-dependent states.

These remain unknown until a public black-box vector can distinguish the behavior. They must not be
filled with assumptions or labelled target-confirmed.
