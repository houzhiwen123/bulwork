# Inventory

`Inventory` is a direct, constructor-configured contract. It has no proxy, owner, or role system.
It holds standing approvals for USD and underlying to the USD Vault and CoW relayer. Loan state is
stored transiently so it does not alter persistent storage.

## Call flow

1. CoW's flash-loan router calls `flashLoanAndCallBack(lender, asset, amount, data)`.
2. Inventory records the loan transiently and requests a Morpho flash loan.
3. Morpho calls `onMorphoFlashLoan`; Inventory invokes the CoW router callback.
4. The HooksTrampoline calls `provideInventory`, which forwards the observed token pair and
   amounts to `UsdVault.swap`.
5. Inventory approves Morpho for repayment. Once the loan returns, remaining USD and underlying
   balances are swept to the Vault.
6. `settleToVault(token)` permissionlessly sweeps only that token; passing the Vault itself is a
   no-op.

`getTradeableOrder` reads Vault capacity and the underlying oracle price. It accepts
`staticInput = abi.encode(tokenIn)`, emits the observed SELL redeem or BUY mint order, and reverts
`InvalidOrder("no capacity")` when capacity is zero. `isValidSignature` checks the CoW EIP-712
order hash, receiver, expiry, fee, kind/direction, partial-fill and ERC-20 balance-mode markers,
then asks `UsdVault.isAcceptable` to validate the quote. Actual Inventory token balances are not a
signature precondition.

## Evidence status

- **TARGET-CONFIRMED:** Constructor getter surface and Base addresses; ERC-1271 order checks and
  revert reasons in `evidence/ROUND19_INVENTORY.md`; permissionless token sweeps; observed CoW,
  Morpho, HooksTrampoline and Vault call sequence in `/home/ubuntu/notes/INVENTORY_RECON2.md`.
- **TARGET-CONFIRMED:** `validTo < block.timestamp` is expired; `uint32.max` succeeds in the tested
  historical state. No upper bound is implemented.
- **TARGET-CONFIRMED:** `verify` returns empty success for an exact valid order. Its first five
  metadata arguments and `offchainInput` do not affect the observed result. `staticInput` selects
  direction (`abi.encode(USDC)` for redeem, `abi.encode(cbBTC)` for mint), while the proposed order
  is checked for direction, receiver, expiry, fee, kind, partial-fill marker, ERC-20 balance-mode
  markers, and minimum price. `appData` is ignored. The exact matrix is in the Round 20 probe.
- **TARGET-CONFIRMED:** cbBTC→USDC applies the 1% margin after converting the oracle value to raw
  USDC units; this matches all 17 probed boundaries. USDC→cbBTC values the requested cbBTC output
  first, floors its oracle USD value, applies the 1% discount, converts that discounted value to
  raw USDC, and accepts when the offered USDC is at least that amount. This output-side rule also
  matches all 17/17 boundaries, including block 53,480,533 and input 731,851,567 USDC.
- **TARGET-CONFIRMED:** the complete callback path in five historical transactions matches the local
  Inventory for transaction success, event order and tracked balance deltas. A fixed-block boundary
  matrix additionally matches 9/9 direct failure cases. In particular, zero-amount and unsupported-
  asset flash-loan requests are forwarded to Morpho instead of being rejected by Inventory, and a
  zero-amount Morpho callback without a live loan reaches the CoW router before reverting. See
  `evidence/ROUND21_INVENTORY_CALLBACK_BOUNDARIES.md`.
- **BNB-DESIGN:** Constructor rejects zero addresses; unsupported sweep tokens and nested/reentrant
  loan attempts use strict failure behavior where the target has not been fully characterized.

## Deployment and handover

Run `forge script script/DeployInventory.s.sol:DeployInventory --rpc-url <base-rpc> --account <account>`
for a simulation. Add `--broadcast` only when an operator explicitly approves deployment. The
script accepts `INVENTORY_VAULT`, `INVENTORY_USD`, `INVENTORY_UNDERLYING`, `INVENTORY_COW_ROUTER`,
`INVENTORY_SETTLEMENT`, `INVENTORY_LENDER`, `INVENTORY_HOOKS_TRAMPOLINE`,
`INVENTORY_COW_RELAYER`, and `INVENTORY_COMPOSABLE_COW`; Base defaults are provided. It prints the
`updateSwapper(inventory,true)` calldata for governance execution. Do not grant the swapper role
until the deployed bytecode and constructor arguments have been reviewed.

The fork differential tests require `BASE_RPC_URL`; they are skipped when it is unset. No deployment
or broadcast is part of this repository's verification.

## Historical replay result

At the five transaction block-prestates, `vm.transact(txHash)` replayed the original transaction
against target runtime, then against the locally deployed runtime etched at the same Inventory
address. After the mint-direction signature correction and the exact output-side USDC→cbBTC quote
rule, all five cases match the compared event sequence and token balances:

| Transaction | Result | First difference |
|---|---|---|
| `0x9000733b…0120d9c` | Match | — |
| `0xf49ebfa4…17c7568e` | Match | — |
| `0x4adb0572…e5b80276` | Match | — |
| `0x9a9970e7…b6583546` | Match | — |
| `0x377dbd98…a58783dc` | Match | — |

The unmodified target replay control for `0x377…` matches the on-chain receipt exactly: status
`0x1`, block `53,481,734`, gas used `1,856,894`, and all 39 logs match emitter, topics, and data.
The earlier target/local quote divergence recorded during Round 19 is historical evidence; the
five-match result in `evidence/inventory_replay_diff_closure.log` supersedes it.

Round 19's full traces captured a downstream quote and Settlement-transfer difference before the
exact output-side predicate was known. Those raw traces remain under `evidence/round19-probes/` as
historical debugging evidence; they are not the current compatibility verdict. The fixed-hash
replay log is the final result for these five transactions.

## Verification snapshot

- Inventory unit tests: 10 passed. The focused `isAcceptable` suite passed 3/3.
- Other tests touching `UsdVault`: 105 passed across 14 test files. The scoped offline set totaled
  116 passed, 0 failed, 0 skipped across 16 suites.
- `InventoryReplayDiff`: all five historical transactions match; 2/2 replay/control tests pass.
  The target receipt-control test independently matches all 39 logs.
- Runtime-size guard passed: Inventory 8,534 bytes, UsdVault 18,839 bytes, PerpController 22,224
  bytes. UsdVault storage-layout guard passed.
- `forge fmt --check` for the edited Solidity files and `git diff --check` passed after the final
  formatting adjustment. The full offline suite was not rerun for this quote change.
