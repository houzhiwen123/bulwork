# Target Perp JR approval compatibility closure

## Verdict

`primeApproval(address)` and `revokeApproval(address)` are closed as `EXACT_1_TO_1` for the
target Perp JR surface. The target Perp SR does not expose either entry. The clean-room deployment
therefore uses a dedicated `PerpJuniorToken` artifact instead of adding Junior-only functions to
the shared Senior artifact.

The previous local fallback was not sufficient compatibility: it hid both entries from the ABI,
rejected valid trailing calldata and accepted a dirty address word by truncation. Ordinary Solidity
ABI decoding on the explicit Junior functions now reproduces the target calldata boundaries.

## Version lock and boundary

- Chain / block: Base `8453` / `54,990,962`.
- Clean-room parent commit: `bd19f06b4611d5dcfcd233e59d1f98966f7209ca`.
- Target Perp JR proxy: `0x8cd04668292dC32F519972495C179E4f02C0e8AB`.
- Target Perp JR implementation: `0x8e9ed1138060434e56a5f7965017391c93631529`.
- Target Perp JR ABI SHA-256: `9c16aa2bc44b26ed05744a6cdff83c3753a8ab8f6c282b10840b3720abe38429`.
- Target Perp SR: `0x4be28E7597A928835245a10E9161E0c44687b70b`.
- Target Controller: `0x682F3a053B0260daD4EbEee3924B1618B330A200`.
- Target cbBTC: `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf`.
- Evidence is limited to public Base state, local fork calls and local clean-room tests. No target
  source, private endpoint, wallet, signature or broadcast transaction was used.

## Exact public surface

| Function | Selector | Mutability | Return |
|---|---|---|---|
| `primeApproval(address)` | `0x397e327f` | `nonpayable` | none |
| `revokeApproval(address)` | `0x484685b0` | `nonpayable` | none |

Both entries are Controller-only. An authorized prime sets the cbBTC allowance from Perp JR to the
spender to `uint256.max`; revoke sets it to zero. Each successful call emits exactly one cbBTC
`Approval(PerpJR, spender, amount)` event and returns empty data.

## Target matrix

| Case | Target result | Allowance / event |
|---|---|---|
| Controller exact prime | success, empty return | max; one `Approval(max)` |
| Controller prime with one trailing word | success, empty return | max; one `Approval(max)` |
| selector-only short calldata | empty revert | unchanged; no event |
| address word with nonzero high bits | empty revert | unchanged; no event |
| zero spender prime | `Error(string)` selector `0x08c379a0` | unchanged; no event |
| owner or unrelated caller | `UnauthorizedCall()` selector `0x7bf6a16f` | unchanged; no event |
| same selector on Perp SR | empty failure | unchanged; no event |
| revoke while allowance is zero | success, empty return | zero; one `Approval(0)` |
| revoke after prime | success, empty return | max to zero; one `Approval(0)` |
| repeated prime | success, empty return | remains max; one `Approval(max)` |

The zero-spender error originates in the underlying cbBTC approval. The local Junior contract uses
`SafeERC20.forceApprove`, so it propagates the selected underlying token's failure atomically rather
than inventing a protocol error.

## Clean-room implementation and verification

- `src/perp/PerpJuniorToken.sol` exposes only the two Junior approval entries and retains the shared
  `PerpToken` storage/asset logic.
- `script/DeployGenesisLocal.s.sol` deploys `PerpJuniorToken` for JR and keeps `PerpToken` for SR.
- `evidence/probe-tests/PerpJuniorApprovalTargetProbe.t.sol`: `3 passed / 0 failed` on the pinned
  target fork.
- `test/PerpJuniorApproval.t.sol`: `6 passed / 0 failed` locally, including exact allowance/event,
  authorization, repeated calls, trailing/short/dirty calldata, underlying failure and SR absence.
- Affected Genesis, Controller, rollover and reserve-cleanup integration suites: `97 passed / 0
  failed`; together with the focused suite, this change freshly ran `103 passed / 0 failed`.
- Runtime sizes: `PerpJuniorToken 13,255`, `PerpToken 12,994`, `PerpController 22,461` bytes.
- `PerpJuniorToken` adds no storage: inherited slots `0-9` have the same label, offset and type as
  `PerpToken`.

This closure is limited to these two public entries. Other previously disclosed Perp SR/JR ABI and
failure-surface differences remain independently classified in the public-function ledger.
