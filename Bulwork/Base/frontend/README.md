# Factor Cleanroom production-candidate frontend

This is an independently written research interface for the local clean-room protocol. It mirrors
only publicly observable product structure and behavior. It does **not** copy the target frontend
source, bundles, logos, fonts, charts, or other proprietary assets.

## Current evidence boundary

- `TARGET-CONFIRMED`: public route, label, disconnected state, or metric observed in the rendered UI.
- `TARGET-SNAPSHOT`: a versioned public value observed on 2026-11-18; not a live claim.
- `LOCAL SIMULATION`: behavior provided by this repository's own contracts or fixtures.
- `SYNTHETIC-LOCAL`: a deliberately constructed local-only state used to expose a boundary that
  the default Genesis state does not exercise. It is never represented as target-chain evidence.
- `UNKNOWN`: not yet established by public black-box evidence and intentionally not guessed.

The frontend has two explicit modes. Safe preview is the default and never requests a wallet or
broadcasts. Transaction mode is opt-in and adds an EIP-1193 wallet, Base network enforcement,
allowance checks, exact approvals, final `eth_call`, gas estimation, wallet submission, receipt
canonical-block confirmation, durable browser recovery, and connected portfolio balances. Target observations remain evidence only; every
transaction targets addresses from our own version-locked clean-room deployment manifest.

## Run

```sh
cd frontend
npm run check
npm run dev
```

Open <http://127.0.0.1:4173>.

## Connect a local clean-room deployment

By default the server reads `.keeper/anvil-e2e/deployment.json`. You can also select an explicit
manifest and loopback RPC:

```sh
FRONTEND_DEPLOYMENT_MANIFEST=/absolute/path/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
npm run dev
```

For an interactive research session, start the persistent local deployment from the repository
root in one terminal:

```sh
python3 -m keeper.research_devnet
```

Then start the frontend in another terminal:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
npm run dev
```

To expose the production-candidate transaction controls against that local deployment:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
FRONTEND_TRANSACTION_MODE=enabled \
npm run dev
```

The environment flag only exposes the controls. Every approval and protocol transaction still
requires an explicit browser-wallet confirmation. No private key, mnemonic, or signer is accepted
by the frontend server.

For browser-wallet acceptance, do not point a wallet's Base network at Anvil. Start a separate
local chain ID instead:

```sh
python3 -m keeper.research_devnet \
  --output-dir .keeper/wallet-acceptance \
  --port 8546 \
  --chain-id 31337
```

Then start a second frontend instance:

```sh
cd frontend
PORT=4174 \
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/wallet-acceptance/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8546 \
FRONTEND_TRANSACTION_MODE=enabled \
FRONTEND_WALLETCONNECT_MODE=disabled \
npm run dev
```

The injected wallet can add `Factor Cleanroom Local` (`31337`) without replacing its real Base
RPC. WalletConnect remains Base-only and is intentionally disabled for this local-chain flow.

The server-side adapter accepts loopback RPC only and uses the frozen read surface in
`abi/read-only-abi.lock.json`. Transaction methods exist only in `src/wallet.js`, are reachable only after the
environment gate and explicit user actions, and go through the injected wallet provider. Once
connected, the Dashboard replaces
the matching research values with local Controller `subDR`, `vmDR`, pause state, and SR/JR supply.
Target AUM, rates, and historical charts remain clearly classified fixed public snapshots.

## Implemented routes

| Route | Status |
|---|---|
| `/` | Markets, Junior/Senior cards |
| `/junior` | Junior detail, quote, Direct/Vault/Router mint and redeem workflow |
| `/senior` | Senior detail, quote, Direct/Vault/Router mint and redeem workflow |
| `/portfolio` | Target-confirmed disconnected state plus local connected-wallet balances |
| `/dash` | Target-confirmed dashboard field set and reserve tables |
| `/keepers` | Target-confirmed public Keeper vault cards; local maintenance probes are separated below |
| `/keepers/advanced` | Target-confirmed public structure plus local Junior and USD Senior proportional-withdraw reviews |
| `/keepers/activity` | Target-confirmed table shape; real target wallet/transaction rows are intentionally not mirrored |

## Quote and execution paths

- `DIRECT`: builds Controller `flashMint2` or `flashRedeem2` calldata and simulates it with
  `eth_call`. Research-devnet manifests expose an explicitly labelled `SYNTHETIC-LOCAL` preview
  actor funded and approved only by the local deployment fixture. Successful previews display the
  exact local fee, output, and `minOut` boundary. Transaction mode approves cbBTC or the selected
  Perp and submits the same side-specific Controller call with a user-selected slippage floor.
- `VAULT`: calls `computeMintAmt` or `computeRedemptionAmts` directly and displays the exact local
  view result. Mint exposes both contract inputs: maximum underlying and an optional maximum Perp
  amount. Leaving the Perp limit blank passes `uint256.max`; entering it produces an exact pair-limit
  quote. Vault `deposit` and `redeem` do not expose a contract-level `minOut`; the review panel
  labels this limitation and requires a final wallet-account simulation immediately before send.
  The local research deployment donates equal raw-unit underlying and Perp seed balances to
  each Vault after Genesis so both limiting legs are observable; this pair seed is explicitly tagged
  `SYNTHETIC-LOCAL` in the manifest. Redeem displays both underlying and Perp basket outputs.
- `ROUTER`: builds the local UnderlyingSingleAssetRouter calldata and simulates it through
  `eth_call`. In transaction mode it approves cbBTC or notes, preserves the selected `maxIters`,
  and sends the Router call with the slippage-adjusted on-chain `minOut`. The preview repeats the call with
  `minOut == output` and `minOut == output + 1` to expose the exact success/revert boundary.

## Version-locked Vault pair fixtures

With `keeper.research_devnet` running, regenerate the read-only JR/SR pair-limit transcript:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json npm run fixtures
npm run check
```

The generated `fixtures/local-vault-pair-quotes.json` contains 18 vectors: nine each for the
Junior and Senior Vaults. They cover both-zero, either-side-zero, exact-both, underlying-limited,
Perp-limited, a one-unit Perp boundary, unlimited Perp, and insufficient synthetic balances. The
file locks the local manifest hash, block, contract addresses, calldata, view outputs, limiting leg,
and balance sufficiency. It contains no wallet, private key, signature, or broadcast transaction.

## Frozen server-side read ABI and gated wallet surface

`abi/read-only-abi.lock.json` freezes the runtime exports, 21 selectors, four local API endpoints,
five permitted JSON-RPC methods, request/response field order, evidence classifications, quote
states, and stable DOM test identifiers. `npm run check` compares the implementation and locked
quote fixtures with this manifest. The production-candidate manifest separately verifies that
`eth_sendTransaction`, network switching, and network addition occur only in `src/wallet.js`; raw
transactions, personal signing, transaction signing, and wallet permission escalation remain banned.

Changing this file is an explicit compatibility decision. A routine refactor should not rewrite it.

## Real-browser responsive regression

Keep `keeper.research_devnet` running, then execute:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json npm run browser-check
npm run check
```

The browser check uses the installed Chrome DevTools protocol directly; it adds no npm dependency.
It starts an isolated loopback frontend server and temporary headless Chrome profile, exercises
UNDERLYING, PERP, and ZERO quote states at `1440×1000` and `390×844`, and asserts that the quote card
and both inputs remain inside the viewport with no horizontal overflow. It writes a machine-readable
report plus desktop/narrow screenshots under `fixtures/`. Every call remains read-only.

## Current public-target visual differential

The current public target was captured on 2026-11-29 at eight routes and two viewports without a
wallet. `fixtures/target-live-visual-baseline.json` freezes the URL, observation time, browser,
computed shell geometry, labels, screenshot paths, and SHA-256 hashes. The paired local screenshots
live under `fixtures/local-visual/`.

After `npm run route-check`, run `npm run visual-check`. It requires all 16 target/local states,
verifies every screenshot hash, checks the desktop and narrow shell geometry to one pixel, checks
the route-specific public labels, and rejects horizontal overflow. Its output is
`fixtures/visual-parity-report.json`.

This is a version-locked public/disconnected visual-structure result, not a claim of copied source
or assets. The local UI intentionally keeps its own wordmark and icons, uses clean-room chart data,
and continues to mark target connected-wallet and post-signature states as unknown.

## Connected Portfolio and public data semantics

`npm run target-connected-data-observe` uses a fresh browser to freeze two additional target
surfaces. First it opens the public AppKit wallet chooser without a wallet. Then it injects a
read-only synthetic EIP-1193 provider using the burn address: no private key exists, every signature
and transaction method is rejected, and only `eth_accounts`, `eth_chainId`, and public read RPC are
available. This established the connected zero-position Portfolio layout without signing or
broadcasting anything.

The resulting `fixtures/target-connected-data-observations.json` also records sanitized public data
semantics for Bonds, Perps, Controller state, reserve tranches, transactions, and rebalance history,
plus active range controls and version-locked chart-canvas hashes.
Raw response bodies, user addresses, transaction hashes, cookies, and wallet data are not stored.
The local connected Portfolio now follows the observed table and summary layout, but calculates
claims and USD values only from the local clean-room Controller reserve state and Oracle price.

`npm run target-chart-analyze` derives the public chart semantics without reading target source or
bundles. The Senior current APY is daily compounding over 365.25 days and matched seven controlled
positive, negative, zero, and rounding-discriminating states. Junior 7D exposure is a time-weighted
piecewise-constant mean over seven days and matched five controlled states. The 1M/3M/6M/1Y ranges
use inclusive JavaScript calendar cutoffs anchored to the latest history event; ALL has no cutoff.

The separate natural-holder Portfolio observation used two public addresses with real non-zero
positions and a read-only provider. Perp JR, Perp SR, and one mature fixed-term JR tranche all
matched the target BTC/USD display from frozen integer inputs and the public Oracle price.

`npm run target-partial-tranche-boundary` closes the search boundary around the remaining division
question. The same holder naturally owned only part of the tranche at block `51,777,385`, but every
other unit had been burned before maturity. Three current partial tranche rows display `-` instead
of a BTC/USD claim. Therefore no available natural state combines a partial balance with a mature
displayed claim; floor-versus-ceil remains explicitly `UNKNOWN` rather than inferred. See
`../evidence/TARGET_FRONTEND_METRICS_AND_PORTFOLIO_CLOSURE.md`.

## Natural-holder action-flow evidence

`npm run target-natural-actions` connects the target frontend to a read-only EIP-1193 provider
using two public addresses with natural non-zero positions. The provider has no private key and
refuses every signature and transaction method. The probe walks five rendered flows up to the
wallet boundary:

- mature fixed-term tranche redeem;
- Junior and Senior Keeper proportional withdrawals;
- Junior and Senior Perp redemption, including fee and minimum-output confirmation.

The frozen observation records five blocked `eth_sendTransaction` attempts, zero signature calls
and zero broadcasts. Fixed-term redeem and both Keeper withdrawals expose their target transaction
destination and selector. Both Perp flows stop at the required ERC20 approval, so the subsequent
Controller transaction remains explicitly `UNKNOWN`.

See `fixtures/target-natural-action-flows.json` and
`../evidence/TARGET_FRONTEND_NATURAL_ACTION_FLOWS.md`. These results are
`TARGET-CONFIRMED` only through the pre-signature UI/request boundary; no post-signature behavior
is claimed.

`npm run natural-action-diff` compares those frozen target requests with the local production-wallet
regression. All five flows now match through the observable pre-signature boundary: both Keeper
withdrawals use Vault `redeem` without approval, both Perp redemptions first request the observed
ERC20 approval, and fixed-term redemption uses the exact
`redeemAll((bytes32,uint256,uint256)[])` selector `0x43027cbf`. The local deployment manifest provides
the first authoritative tranche pair; later pairs are discovered from the configured local
BondsManager's `BondCreated` logs. The runtime validates every SR/JR pair against Manager and
Tranche state before the wallet plan is built. Target post-signature behavior remains unknown. See
`fixtures/target-local-natural-action-differential.json` and
`../evidence/TARGET_LOCAL_NATURAL_ACTION_DIFFERENTIAL.md`.

The event inventory scan is pinned to the snapshot block and paged in 5,000-block chunks. A
versioned local checkpoint binds its cursor to the chain, Manager, underlying, deployment block and
canonical block hash, so normal reads scan only the incremental range even after the chain has run
past 250,000 blocks. A mismatch or reorg discards the cache and rebuilds canonical history. Removed
logs are ignored; duplicate bond IDs are deduplicated only when their verified tranche pair agrees.
Portfolio balance reads and `redeemAll` use the verified runtime inventory rather than stopping at
the manifest seed. The state-changing integration check is kept separate from RC because it
advances and mutates only the ephemeral local Anvil:

```sh
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json \
FRONTEND_RPC_URL=http://127.0.0.1:8545 \
npm run inventory-check
```

It uses Anvil auto-impersonation without a key or signature and never broadcasts to a public chain.
See `../evidence/LOCAL_FIXED_TERM_EVENT_INVENTORY.md` and
`../evidence/LOCAL_FIXED_TERM_CHECKPOINT.md`.

## Read-only failure-state matrix

With the local research devnet still running:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json npm run failure-check
npm run check
```

This second real-browser matrix covers five states at desktop and narrow widths: unreachable RPC,
incompatible manifest schema, insufficient synthetic balances, a naturally occurring local eth_call
revert, and a synthetic paused-state presentation. The first four exercise production runtime/server
paths; the pause fixture is deliberately isolated and labelled because the test never mutates Anvil.
The observed large Junior Direct mint revert selector is `0xe450d38c`. Reports and paused-state
screenshots are written under `fixtures/`; no failure path enables a wallet, signing, or broadcast.

## Portfolio and Keepers public-route evidence

`fixtures/target-public-route-observations.json` freezes only text and structure observed in the
publicly rendered target routes. The observation used a visible browser plus a fresh-profile
headless browser at `1440×1000` and `390×844`. No target bundle, source map, page source, network
payload, or asset was read or copied. No wallet was connected. Live activity rows, addresses,
transaction hashes, amounts, and connected-wallet states are deliberately excluded.

The clean-room UI now separates two concepts that had previously been mixed together:

- public Keeper vaults: Both, cbBTC-Jr, and cbBTC-Sr;
- local protocol maintenance simulations: upkeep, rebalance, rollover, and Vault maintenance.

Run the local route matrix with:

```sh
cd frontend
npm run route-check
npm run check
```

The route regression covers `/portfolio`, `/keepers`, `/keepers/advanced`, and
`/keepers/activity`, plus Markets, Junior, Senior, and Dashboard, at desktop and narrow widths. It
asserts exact route identity, evidence labels, no horizontal overflow, and the absence of
interactive connect/deposit/withdraw/approve/sign/broadcast controls.
It writes `fixtures/local-public-route-matrix.json` plus local-only desktop/narrow screenshots.

`npm run target-observe` is intentionally separate from the offline check. It revisits the four
public target routes with a fresh Chrome profile and records only allow-listed rendered labels;
the target's live activity rows are never serialized.

## Production-candidate browser and release checks

With the local research devnet running, one command regenerates every browser matrix, builds the
content-hash manifest, and runs the complete offline validation suite:

```sh
cd frontend
FRONTEND_DEPLOYMENT_MANIFEST=../.keeper/research-devnet/deployment.json npm run rc-check
```

`npm run production-check` injects an isolated mock EIP-1193 provider into headless Chrome and
executes the whole UI sequence: wallet discovery, quote, review, approval, final simulation, gas
estimate, protocol submission, canonical receipt confirmation, page reload, journal recovery,
balance refresh, and narrow-screen overflow.
It never reaches a public RPC or a real wallet.

The browser-injected provider and the optional WalletConnect provider cross the same narrow,
capability-validated EIP-1193 adapter in `src/wallet-provider.js`. The WalletConnect runtime uses
`@walletconnect/universal-provider` 2.26.1 and is bundled separately, loaded only after an explicit
connector choice, and restricted to Base chain ID 8453. It is disabled when either configuration
value is absent:

```sh
FRONTEND_WALLETCONNECT_MODE=enabled \
FRONTEND_WALLETCONNECT_PROJECT_ID=your-public-project-id \
FRONTEND_TRANSACTION_MODE=enabled \
npm run dev
```

No project ID, private key, mnemonic, signature or broadcast is committed. The project owner
accepted the WalletConnect Community License on 2026-11-30. The unmodified license copy is at
`vendor/WALLETCONNECT_COMMUNITY_LICENSE.md`, and the required attribution is displayed in the
connection dialog: “Portions © 2025 Reown, Inc. All Rights Reserved”.

Run `npm run wallet-readiness-check` to rebuild the reviewed provider bundle, test the adapter and
runtime, and exercise wallet selection, QR display, cancellation, immediate retry, account events
and disconnect in headless Chrome. That browser test uses a synthetic in-process provider and does
not contact the WalletConnect relay. `fixtures/wallet-acceptance-status.json` still contains 20
`NOT_RUN` real-device cases, so the release manifest remains `NOT_ACCEPTED`; changing a row to
`PASS` without complete owner, date, version, manifest and redacted evidence fields is rejected.
The human checklist is `../evidence/WALLETCONNECT_HARDWARE_WALLET_ACCEPTANCE.md`.

With a disposable chain-ID 8453 Anvil listening on loopback, `npm run transaction-journal-check`
freezes the local `PENDING -> CONFIRMED -> REORGED` lifecycle using snapshot rollback. It uses only
Anvil's unlocked local account and restores the snapshot; no private key, external signature or
public-chain transaction is used.

The resulting `fixtures/production-release-candidate.json` binds the Git baseline, all eight
implemented routes, allowed endpoints and RPC methods, security response headers, browser evidence
counts, unresolved connected-wallet states, and SHA-256 hashes for the ABI, evidence reports, and
production frontend sources and the wallet workflow regression. This is an audit candidate, not a
claim that the protocol is ready for real funds.

The server binds only to `127.0.0.1`, rejects non-GET requests to `/api/runtime`, rejects non-POST
requests to `/api/quote`, limits quote request bodies, and supplies a restrictive Content Security
Policy. Its `connect-src` permits only self plus the WalletConnect relay, RPC and verification
origins required by the reviewed provider; framing, referrers, camera, geolocation and microphone
remain disabled. The release check rejects unscoped signing and broadcast capabilities and requires
all allowed wallet methods to remain isolated behind explicit user actions.

## Remaining production gates

1. Replace the local deployment manifest with a separately audited production deployment manifest.
2. Provision a production WalletConnect project ID, then execute and sign off all 20 manual
   WalletConnect/hardware-wallet cases. The connector and synthetic browser lifecycle are installed,
   but real relay/device acceptance remains `NOT_ACCEPTED`.
3. Add an independent transaction-simulation provider and human-readable decoded events.
4. Complete external smart-contract and frontend security audits before enabling real funds.
5. Keep target post-signature receipt, replacement and recovery UX marked `UNKNOWN` until public
   evidence exists; the durable journal is our local production design, not a target-compatibility claim.
