# Round 21 — Inventory callback boundaries

## Scope

This round used only public Base state, local Foundry forks and the clean-room implementation. It
did not use a wallet, private key, signature, broadcast transaction, target storage mutation or
fabricated target balances.

Version lock:

- Base block: `54,990,962`;
- target Inventory: `0x7f3D9cA062371429666018E949FbCB39fa602e25`;
- clean-room baseline: `1819678cc625a61a71e49074c3a8535ce60dc6c3`;
- focused probe: `evidence/round19-probes/Round21InventoryCallbackBoundaryProbe.t.sol`;
- permanent RPC-gated differential: `test/differential/InventoryCallbackBoundaryDiff.t.sol`.

## Target/local boundary matrix

Each row was executed independently from the same fixed fork state. The target and a freshly
deployed local Inventory received identical caller and calldata. Success and complete returndata
were compared byte-for-byte.

| Case | Caller | Target result | Local result after fix |
|---|---|---|---|
| `flashLoanAndCallBack`, random caller | random EOA | `UnauthorizedCall()` / `0x7bf6a16f` | exact match |
| `flashLoanAndCallBack`, wrong lender | CoW router | `UnauthorizedCall()` / `0x7bf6a16f` | exact match |
| `flashLoanAndCallBack`, zero amount | CoW router | Morpho `Error("zero assets")` | exact match |
| `flashLoanAndCallBack`, unsupported no-code asset | CoW router | external `Error("no code")` | exact match |
| `onMorphoFlashLoan`, random caller | random EOA | `UnauthorizedCall()` / `0x7bf6a16f` | exact match |
| `onMorphoFlashLoan(1)`, no live loan | Morpho | `UnexpectedLoanAmount()` / `0x5abc12e2` | exact match |
| `onMorphoFlashLoan(0)`, no live loan | Morpho | CoW router `Error("Not the pending borrower")` | exact match |
| `provideInventory`, random caller | random EOA | `UnauthorizedCall()` / `0x7bf6a16f` | exact match |
| `provideInventory`, no live loan | Hooks trampoline | `NoLoanInFlight()` / `0x2b24eef8` | exact match |

Before the fix, six rows matched and three did not. The local Inventory prematurely rejected the
zero-amount request, unsupported asset and zero-amount Morpho callback with
`NoLoanInFlight()`. The minimal compatibility fix removes those three early checks while retaining
the observed caller, lender, active-loan and amount guards.

## Normal-flow regression

`InventoryReplayDiff.t.sol` was rerun after the fix. All five archived transactions matched target
and local execution for success, compared event sequence and tracked token balance deltas:

- `0x9000733b…0120d9c`;
- `0xf49ebfa4…17c7568e`;
- `0x4adb0572…e5b80276`;
- `0x9a9970e7…b6583546`;
- `0x377dbd98…a58783dc`.

The independent receipt control for the fifth transaction still matched all `39/39` logs. The
local Inventory/UsdVault focused suites passed `13/13`.

## Evidence boundary

This closes the observed successful mint/redeem callback flows and the nine direct failure
boundaries above. The deliberately reentrant nested flash-loan boundary was still `UNKNOWN` in
Round 21; it is now superseded and closed by `INVENTORY_NESTED_LOAN_CLOSURE.md`. Non-standard ERC-20
implementations and other callback states not produced through the public CoW/Morpho path remain
outside this evidence boundary and must not be inferred.

## Reproduction

```sh
BASE_RPC_URL=https://mainnet.base.org forge test \
  --match-path test/differential/InventoryCallbackBoundaryDiff.t.sol -vv

BASE_RPC_URL=https://mainnet.base.org forge test \
  --match-path test/differential/InventoryReplayDiff.t.sol -vv

forge test --match-path 'test/inventory/*.t.sol' -vv
```
