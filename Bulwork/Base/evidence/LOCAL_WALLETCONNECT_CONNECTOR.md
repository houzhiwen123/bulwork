# Local WalletConnect connector

## Status

- Classification: `LOCAL-CLEANROOM / PRODUCTION-CANDIDATE`
- Target 2Factor compatibility claim: none; this is our wallet transport implementation.
- WalletConnect package: `@walletconnect/universal-provider` `2.26.1`
- QR renderer: `qrcode-generator` `2.0.4`
- License decision: accepted by the project owner on 2026-11-30.
- Real relay, mobile wallet and hardware-wallet acceptance: `NOT_RUN` (`0/20`).

## Implemented boundary

The frontend exposes Browser Wallet and WalletConnect as explicit user choices. WalletConnect is
disabled unless both `FRONTEND_WALLETCONNECT_MODE=enabled` and a non-empty public
`FRONTEND_WALLETCONNECT_PROJECT_ID` are provided. The SDK bundle is not imported until the user
selects WalletConnect. Connection alone requests no signature and sends no transaction.

The session requests Base (`eip155:8453`) and requires `eth_sendTransaction`. Read, network-switch
and signing methods are optional so an incompatible wallet is rejected before it becomes the active
provider. The resulting provider passes through the same EIP-1193 adapter used by browser wallets.

## Local evidence

`npm run wallet-readiness-check` covers:

1. provider capability validation and event cleanup;
2. disabled and missing-project-ID configuration;
3. exact Base namespace and required method request;
4. rejection of sessions without a Base account or `eth_sendTransaction`;
5. local QR SVG generation;
6. explicit activation, cancellation cleanup and provider disconnect;
7. headless-Chrome connector selection, QR display, cancellation followed immediately by retry,
   account change and disconnect;
8. no `eth_sendTransaction` during connection or the synthetic browser lifecycle.

The machine-readable browser result is
`frontend/fixtures/local-walletconnect-browser.json`. The browser runtime is synthetic and never
contacts the WalletConnect relay, uses a real wallet, signs, or broadcasts.

## Security and supply-chain decision

The higher-level Ethereum Provider/AppKit dependency path was evaluated and rejected for this
candidate because the installed dependency audit reported 11 high-severity findings in that path.
The narrower official Universal Provider stack was selected instead. After installation,
`npm audit --omit=dev` reports zero production dependency vulnerabilities.

The generated browser bundle is committed with external legal comments. The exact unmodified
WalletConnect Community License distributed by the package is copied to
`frontend/vendor/WALLETCONNECT_COMMUNITY_LICENSE.md`, and the connection dialog includes the
required notice: “Portions © 2025 Reown, Inc. All Rights Reserved”.

## Remaining gate

This evidence does not turn any row in `wallet-acceptance-status.json` into `PASS`. A production
project ID, disposable Base test deployment and named physical wallet/device versions are still
required to run the 20-case manual acceptance matrix. Until then the release status remains
`NOT_ACCEPTED` for real WalletConnect and hardware-wallet use.
