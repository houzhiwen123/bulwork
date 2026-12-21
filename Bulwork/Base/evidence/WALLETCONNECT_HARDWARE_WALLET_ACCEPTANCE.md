# WalletConnect and hardware-wallet manual acceptance

## Status and safety boundary

This is a **PRE-PRODUCTION MANUAL CHECKLIST — NOT YET EXECUTED**. It does not claim support for a
specific wallet, device, firmware or WalletConnect client until the corresponding row is completed
and signed off. Automated regressions use only a synthetic local EIP-1193 provider and loopback
services. They never hold a key, request a real signature or broadcast a public-chain transaction.

Run this checklist only against a disposable local clean-room deployment. Do not enter, photograph,
copy or record a seed phrase or private key. Keep blind signing disabled. Abort if the wallet cannot
show the destination, network and transaction data required for independent review.

For each run record: date, tester, browser/OS, wallet name and version, device model and firmware,
local manifest commit/hash, selected account, observed chain ID, case result, and a redacted evidence
reference. Never store a seed, private key, pairing secret, full QR payload or wallet backup.

The machine-readable status record is
`frontend/fixtures/wallet-acceptance-status.json`. The release-candidate builder validates all 20
case IDs, rejects duplicate or missing cases, and rejects `PASS`, `FAIL` or `BLOCKED` entries that
lack a named owner, UTC timestamp, browser/OS/wallet versions, manifest commit, selected account,
Base chain ID and redacted evidence. Hardware rows additionally require device and firmware
versions. The current record is deliberately **0/20 PASS, 20/20 NOT_RUN, NOT_ACCEPTED**.

## WalletConnect session matrix

| Case | Manual steps | Required result | Result / owner / date |
|---|---|---|---|
| QR creation | Open CONNECT, choose WalletConnect, inspect the QR and approve on a disposable wallet. | One session is created; the UI binds only the approved account and chain; no signature or transaction is requested. | NOT RUN |
| User cancellation | Cancel the QR/session request in the wallet. | The UI reports cancellation, remains disconnected and permits a fresh explicit retry; no journal or transaction hash appears. | NOT RUN |
| Expired QR | Let a QR expire, then attempt to use it. | The expired request cannot connect; a newly generated request is distinct and usable. | NOT RUN |
| Session reconnect | Reload the browser and reconnect the same session. | The same approved account/chain is restored; no transaction is replayed or auto-submitted. | NOT RUN |
| Session deletion | Delete/disconnect the session in the wallet. | The dapp clears account-specific UI and locks, preserves durable records on disk, and sends nothing. | NOT RUN |
| Account scope | Approve one account, then change the wallet's selected account. | Only the provider-reported account is shown; another account's journal and balances never appear. | NOT RUN |
| Chain mismatch | Connect on a non-Base chain. | The UI shows SWITCH TO BASE and exposes no protocol confirmation action. | NOT RUN |
| Switch rejection | Reject the Base switch. | Rejection is visible; the wrong-chain state remains retryable; no journal/send occurs. | NOT RUN |
| Mobile background | Background the wallet/browser during approval and during protocol confirmation. | Returning does not duplicate an approval or protocol transaction; pending state is recovered from the journal. | NOT RUN |
| Session transport loss | Disable connectivity, then restore it. | The UI unlocks while disconnected, never auto-retries a transaction, and restores the same account-bound pending record after reconnect. | NOT RUN |

## Hardware-wallet matrix

Run each applicable case on at least one Ledger-family and one Trezor-family device, using the
browser connector actually intended for release.

| Case | Manual steps | Required result | Result / owner / date |
|---|---|---|---|
| Locked device | Start connection or confirmation while the device is locked. | A clear recoverable error is shown; no hash/journal is created. | NOT RUN |
| Connection rejection | Reject the account connection on-device. | The UI stays disconnected and can retry explicitly. | NOT RUN |
| Approval review | Review an ERC-20 approval. | Device/wallet shows exact token, spender and amount; unlimited approval is never substituted for the bounded plan. | NOT RUN |
| Protocol review | Review the protocol call. | Device/wallet shows Base, exact target, native value and contract-data availability; the dapp review shows selector, inputs and min-out before the device prompt. | NOT RUN |
| User rejection | Reject approval and protocol calls separately. | Each rejection produces zero fake success, zero automatic retry and an unlocked explicit retry path. | NOT RUN |
| Blind signing disabled | Attempt every supported path with blind signing disabled. | Supported calls remain reviewable; if the device requires blind signing, release is blocked for that device/path. | NOT RUN |
| Disconnect mid-flow | Disconnect after approval confirmation but before the protocol call. | Reload/reconnect observes allowance and sends only the missing protocol step; no duplicate approval. | NOT RUN |
| Two approvals | Interrupt a Vault mint after approval one and after approval two. | Recovery sends only missing approvals and the protocol call; each approval appears exactly once. | NOT RUN |
| Wrong network | Connect the device wallet on a non-Base network and reject/accept switching. | Rejection remains safe; acceptance binds Base before any simulation or submission. | NOT RUN |
| Firmware/browser variants | Repeat core connect, reject, approve and protocol cases on supported version pairs. | Every advertised pair passes; unsupported pairs are documented and blocked from the release matrix. | NOT RUN |

## Transaction and recovery acceptance

- Compare the review panel with the wallet prompt: account, chain `8453`, target, value, selector,
  token/spender/amount, `minOut`, and expected approval count must agree.
- Test exact-output and `+1` failure boundaries where the contract exposes them.
- Double-click every confirm control; at most one wallet prompt and one submitted transaction per
  planned step may result.
- Reload at review, wallet-prompt, submitted, pending, confirmed, reverted and RPC-unavailable
  states. Reload must never sign or resubmit.
- Simulate RPC outage and restoration. A known hash remains locked and observable; absence of an RPC
  response must not be reported as success.
- Confirm that account/chain changes hide the previous binding's journal and that returning restores
  it without sending.
- Confirm that rejected, reverted and replaced terminal states unlock only for a new explicit review.

## Release gate

WalletConnect and hardware-wallet support remain **NOT ACCEPTED** until every advertised connector
and device row has a named owner, date, version evidence and PASS result. A failure blocks only the
affected connector/device/path unless it exposes a shared transaction-state defect. Target 2Factor
post-signature behavior remains `UNKNOWN`; this checklist validates only the local clean-room
production candidate.
