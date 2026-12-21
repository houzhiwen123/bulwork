# Local transaction confirmation state machine

## Classification and boundary

This is `LOCAL-CLEANROOM/BNB-DESIGN` evidence for the independently implemented production
frontend. It does not claim that the target 2Factor frontend uses the same journal, confirmation
depth, replacement detection or recovery UX. Public target observations still stop before wallet
signature and broadcast, so all target post-signature behavior remains `UNKNOWN`.

The regression uses only a synthetic browser wallet and loopback Anvil. No real wallet, private
key, external signature or public-chain broadcast is used.

## Durable record

The browser journal is namespaced by chain ID and account and stores at most 64 records. Each record
is schema-versioned and bound to:

- chain ID and sender;
- transaction hash and nonce, when the RPC exposes it;
- target address;
- calldata selector and byte length;
- transaction value;
- approval/protocol step type and approval index;
- receipt block number, block hash and status.

Malformed JSON, wrong chain/account bindings, invalid addresses/hashes/selectors and oversized
journals are rejected. Journal data is observation-only: it is never used to sign, resubmit or alter
a transaction.

## State machine

| State | Meaning |
|---|---|
| `SUBMITTED` | Wallet returned a hash, but the RPC has not yet exposed the transaction or receipt. |
| `PENDING` | The transaction is visible, or a canonical receipt has fewer than the required confirmations. |
| `CONFIRMED` | A successful receipt is in the canonical block and has the required confirmation depth. |
| `REVERTED` | A failed receipt is canonical and has the required confirmation depth. |
| `REPLACED` | The original hash and receipt are absent while the confirmed account nonce has advanced. |
| `REORGED` | A previously observed receipt disappeared or its block hash is no longer canonical. |
| `RPC_UNAVAILABLE` | Observation failed; the previous stable state is retained as `resumeStatus`. |

The default success threshold is two confirmations. Confirmed/reverted records continue to be
checked until twelve confirmations, allowing a shallow reorg to move them to `REORGED`. A page
reload restores the bounded journal and resumes polling. Portfolio and runtime refresh only after a
record first transitions to `CONFIRMED`; a transaction hash alone never triggers a success refresh.

## User-visible recovery and submission lock

The production UI now derives its submission lock from the durable journal instead of only from the
current page component. `SUBMITTED`, `PENDING`, `RPC_UNAVAILABLE` and `REORGED` all block every
frontend signing entry point until observation reaches a terminal state. The same lock covers the
main trade form, Keeper withdrawal and fixed-term tranche redemption.

| Journal state | UI message | New submission |
|---|---|---|
| `SUBMITTED` / `PENDING` | Waiting for Base confirmation; do not resubmit | blocked |
| `RPC_UNAVAILABLE` | Hash saved; automatic recovery continues | blocked |
| `REORGED` | Transaction is not final; monitoring continues | blocked |
| `CONFIRMED` | Confirmation count shown | allowed |
| `REVERTED` / `REPLACED` | Terminal failure/replacement shown | allowed after review |

The status banner is route-independent, so navigation does not clear an ambiguous transaction. A
synchronous in-memory guard also closes the interval before the wallet returns a hash. This is a
local safety design and not a claim about target 2Factor post-signature behavior.

## Verification

`frontend/tests/transaction-journal.mjs` covers journal schema, binding, idempotent upsert, corrupt
JSON and unavailable storage. `frontend/tests/transactions.mjs` covers pending, confirmed, reverted,
replaced, reorged, RPC-unavailable recovery and wrong-chain rejection.

The real-browser regression freezes two confirmed records (approval plus protocol transaction),
reloads the page and verifies `PENDING`, `RPC_UNAVAILABLE`, `REORGED`, `CONFIRMED`, `REVERTED` and
`REPLACED` recovery from local storage. The three ambiguous states stay locked; confirmed, reverted
and replaced states unlock without sending another transaction. It also dispatches the confirm
action twice in the same browser turn and observes exactly one approval plus one protocol
transaction, with zero duplicate wallet transactions.

The approval-restart vector confirms an approval, injects a failure before the protocol transaction
can be submitted, reloads the browser, and repeats the review. Persisted allowance is observed by
the normal preflight: the second attempt skips approval and sends exactly one protocol transaction.
The combined log contains one approval and one protocol transaction, with zero duplicate approvals.

The two-token Vault mint adds two restart boundaries. When the browser stops after the cbBTC
approval, reload sends only the missing Perp approval and the Vault deposit. When both approvals
are already confirmed and final simulation fails, reload sends only the Vault deposit. Both logs
contain exactly one approval per token plus one protocol transaction, with zero duplicate
approvals.

Account and chain isolation is exercised through actual EIP-1193 `accountsChanged` and
`chainChanged` events. A pending Base record for account A is invisible and does not lock the UI
after switching to account B or another chain; switching back restores that exact pending record.
Disconnecting the provider clears the account-specific recovery panel and lock, while reconnecting
restores account A's pending record. These switches submit zero transactions. The event handler
clears the old in-memory journal before resetting the transaction panel, preventing the disconnected
view from displaying the previous account's pending transaction.

The user-rejection vector injects EIP-1193 error `4001` on the first wallet submission. No hash,
journal record, allowance or send-log entry is created; the UI enters `FAILED`, remains unlocked,
and displays the rejection. A fresh explicit review and confirmation then completes one approval
and one protocol transaction. Wallet disconnect, account switch and rejection are recovery tests,
not automatic retry behavior.

Connection and network setup have separate real-browser vectors. Rejecting
`eth_requestAccounts` with `4001` leaves the UI disconnected, visibly reports the error and creates
zero journal/send records; a second explicit CONNECT succeeds. On a wrong chain, both a `4001`
switch rejection and an injected `-32099` RPC failure preserve SWITCH TO BASE with zero records.
The `4902` unknown-chain path calls `wallet_addEthereumChain`, reaches Base and clears the error
without sending a protocol transaction.

Provider transport recovery is also event-driven. A synthetic EIP-1193 `message` event has no
effect on the pending journal, lock or send count. A `disconnect` event clears the account-bound UI
and lock but does not delete its durable journal. Requests while offline fail visibly and create no
new record. A later `connect` event resynchronizes the provider and restores the same pending record
without broadcasting or replaying it. These are local browser guarantees, not target claims.

Real WalletConnect and hardware-wallet validation still requires manual devices. The unexecuted,
versioned release checklist is `evidence/WALLETCONNECT_HARDWARE_WALLET_ACCEPTANCE.md`; no connector
or device is represented as accepted until its row is manually signed off.

Three isolated product vectors also complete in the real browser:

| Product | Entry | Wallet transactions | Final journal |
|---|---|---:|---|
| Junior | `/junior` direct mint | 1 approval + 1 protocol | both `CONFIRMED` |
| Senior | `/senior` direct mint | 1 approval + 1 protocol | both `CONFIRMED` |
| USD | `/keepers/advanced` proportional redeem | 1 protocol | `CONFIRMED` |

The loopback Anvil report in `frontend/fixtures/local-transaction-journal-regression.json` records an
unlocked local transaction transitioning `PENDING -> CONFIRMED -> REORGED` after snapshot rollback;
the snapshot is restored and no public transaction is sent.
