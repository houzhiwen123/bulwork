# Round 19 — Inventory black-box probes

Step 1 of `INVENTORY_SPEC.md`. Probes use public Base state through
`https://mainnet.base.org`; they do not read target source, broadcast transactions, or use keys.
The probe harness is `evidence/round19-probes/Round19InventoryProbe.t.sol`.

Reproduction:

```sh
BASE_RPC_URL=https://mainnet.base.org \
FOUNDRY_TEST=evidence/round19-probes \
forge test --match-path Round19InventoryProbe.t.sol --threads 1 -vv
```

Raw outputs are in:

- `evidence/round19-probes/round19_inventory_probe.log` — first run; its signature test had a
  probe-only GPv2 type-hash mismatch and is not evidence for that test.
- `evidence/round19-probes/round19_signature_probe.log` — corrected EIP-712 signature probes.
- `evidence/round19-probes/round19_getTradeable_probe.log` — full `getTradeableOrder` matrix.
- `evidence/round19-probes/round19_acceptance_bisect.log` — acceptance boundary bisections.
- `evidence/round19-probes/round19_extended_bisect.log` — multi-input quote curves and the
  `validTo` upper-bound probe.
- `evidence/round19-probes/round19_quote_boundaries_30.log` — 30 additional target boundaries
  across both directions and all three historical states.
- `evidence/round19-probes/round19_quote_boundary_table.md` — 34 unique boundary points, including
  the earlier 12 points.
- `evidence/round19-probes/round19_quote_oracle_getters.log` — Vault/oracle getters and raw feed
  answers at the three quote states.
- `evidence/round19-probes/round19_quote_formula_search.log` and
  `evidence/round19-probes/search_quote_formula_variants.py` — rounding/order candidate comparison.
- `evidence/round19-probes/round19_vault_state.log` — public Vault deviation, session, and capacity
  getters used to contextualize the acceptance results.
- `evidence/round19-probes/target_receipt_control_377_compare.log` and
  `evidence/round19-probes/inventory_replay_377_trace_excerpt.log` — target receipt control and
  target/local replay trace excerpt for the remaining transfer difference.

All eight current probe methods passed across the scoped runs: input boundaries, bisection,
multi-input quote curves, 30 additional quote boundaries, `getTradeableOrder`, signature mutations,
`validTo` upper bound, and `settleToVault`. The first four-method run had three passes and the
probe-only type-hash failure described below; the corrected signature and expanded order-input
tests then each passed.

The corrected signature test uses the published CoW GPv2Order type hash (`kind` and token-balance
markers are EIP-712 `string` fields) and verifies the reconstructed digest equals the historical
Settlement hash. The first-run hash mismatch was in the probe's type string, not the target.

## 1. Vault `isAcceptable((address,address,uint256,uint256))`

The target selector is `0x4ef8e2d2`. Arguments below are
`(tokenIn, tokenOut, tokenInAmt, tokenOutAmt)`. A successful call returns ABI `true` or `false`;
the wrong-token example reverts with `UnrecognizedAsset()` (`0x14bc2cd9`).

| State | Probe and target result |
|---|---|
| Redeem tx pre-state, block `53,480,533` | `(USDC, cbBTC, 731,851,567, 955,487)` → true. Holding output fixed, the minimum accepted input is exactly `731,851,567`; holding input fixed, maximum accepted output is exactly `955,487`. |
| Mint tx pre-state, block `53,491,334` | `(cbBTC, USDC, 4,316,589, 3,390,111,185)` → true. Holding output fixed, minimum accepted input is exactly `4,316,589`; holding input fixed, maximum accepted output is exactly `3,390,111,185`. |
| Zero and token-order checks | For both pre-states, input `0` with the observed output → false; output `0` with the observed input → true; swapping token order and the two amounts → true; replacing a pair token with `address(0)` → `UnrecognizedAsset()`. |
| Transaction-block exact values | The redeem pair remains true at block `53,480,534`; the mint pair remains true at block `53,491,335`. |
| Pinned block `54,990,962` | Redeem pair → true; mint pair → false. At this block the Vault reports `rebalanceCapacity.maxRebalanceUnderlying = 0`. |

Public state from `round19_vault_state.log`: `maxUnderlyingDeviationPerc = 5e16` and
`maxUsdDeviationPerc = 5e15` in all three sampled states. `rebalanceCapacity` reports:

| Block | Max underlying | Underlying price | `isMintingPerp` | `sessionCapacity.active` |
|---:|---:|---:|---|---|
| 53,480,533 | 960,289 | 77,368.29571666 USD/BTC | false | false |
| 53,491,334 | 4,316,589 | 77,759.21517277 USD/BTC | true | false |
| 54,990,962 | 0 | 74,829.40645796 USD/BTC | false | false |

The direct getter and raw-feed results are:

| Block | Underlying feed answer (8 decimals) | `getValidPrice()` | USD feed answer (8 decimals) | USD `getValidPrice()` |
|---:|---:|---:|---:|---:|
| 53,480,533 | 7,736,829,571,666 | 77,368,295,716,660,000,000,000 | 99,962,829 | 999,628,290,000,000,000 |
| 53,491,334 | 7,775,921,517,277 | 77,759,215,172,770,000,000,000 | 99,962,829 | 999,628,290,000,000,000 |
| 54,990,962 | 7,482,940,645,796 | 74,829,406,457,960,000,000,000 | 99,976,765 | 999,767,650,000,000,000 |

The underlying oracle is `0x636AF09C85A5B6C939a2BDa70F7f2f5ac3D1682a` with feed
`0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D`; the USD oracle is
`0xA4203f5ABec9Ff9383529577d009036382c2aA64` with feed
`0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`. Both feeds report 8 decimals; the underlying
oracle's `STALE_AFTER` is 3,600 seconds and the USD oracle's is 172,800 seconds. In all three
states, the Vault reports `maxUnderlyingDeviationPerc = 5e16` and
`maxUsdDeviationPerc = 5e15`. The queried public getter surface did not expose a separate quote
discount/margin value. The raw underlying feed answer multiplied by `1e10` equals the returned
underlying `getValidPrice()` at each state.

Thirty additional `tokenOut` bisections covered five inputs per direction at each of the three
states, including inputs `1`, `7`, and `123,457`. Combined with the earlier curves they yield 34
unique points: 17 USDC→cbBTC and 17 cbBTC→USDC. Every reported maximum was accepted and the next
unit was rejected. Full values are in `round19_quote_boundary_table.md`. The earlier 12 points are:

| State / pair | tokenIn amount | Maximum tokenOut | First rejected tokenOut |
|---|---:|---:|---:|
| Redeem pre-state, USDC→cbBTC | 365,925,783 | 477,743 | 477,744 |
| Redeem pre-state, USDC→cbBTC | 731,851,567 | 955,487 | 955,488 |
| Redeem pre-state, USDC→cbBTC | 1,097,777,350 | 1,433,230 | 1,433,231 |
| Mint pre-state, cbBTC→USDC | 2,158,294 | 1,695,055,199 | 1,695,055,200 |
| Mint pre-state, cbBTC→USDC | 4,316,589 | 3,390,111,185 | 3,390,111,186 |
| Mint pre-state, cbBTC→USDC | 6,474,883 | 5,085,166,386 | 5,085,166,387 |
| Pinned, USDC→cbBTC | 365,925,783 | 493,952 | 493,953 |
| Pinned, USDC→cbBTC | 731,851,567 | 987,905 | 987,906 |
| Pinned, USDC→cbBTC | 1,097,777,350 | 1,481,858 | 1,481,859 |
| Pinned, cbBTC→USDC | 2,158,294 | 1,631,188,974 | 1,631,188,975 |
| Pinned, cbBTC→USDC | 4,316,589 | 3,262,378,706 | 3,262,378,707 |
| Pinned, cbBTC→USDC | 6,474,883 | 4,893,567,682 | 4,893,567,683 |

**Best-fit quote rule:** both directions follow a one-sided 1% margin around the underlying price,
not the public `maxUnderlyingDeviationPerc` (5%) or `maxUsdDeviationPerc` (0.5%):

- cbBTC→USDC: first convert the oracle USD value to raw USDC units with floor division, then
  increase that integer amount by 1% with floor division. This matches all 17/17 probed points.
- USDC→cbBTC: the Round 19 discounted-price candidate matched 16/17 points. Round 20 supersedes
  that candidate with the output-side valuation rule in section 8, which matches 17/17.

The formula search compared floor/ceil at nested divisions, single versus nested conversion,
margin applied to price, input amount, converted value, or final raw output, normalized versus raw
8-decimal feed prices, and both directions of the USD-oracle adjustment. The raw-feed and normalized
price forms are equivalent at the probed states. No tested variant matched all 17 USDC→cbBTC points;
the best fit remains the discounted-price form. Its only mismatch is redeem pre-state block
`53,480,533`, `731,851,567 USDC`: local predicts `955,486 cbBTC`, target accepts `955,487` (one
unit). This was **UNKNOWN in Round 19** and no difference was concealed by an allowlist. Round 20
shows that the mismatch came from using the wrong semantic model, not a one-unit exception.

The observed predicate is not a preflight for `UsdVault.swap`: it returns true for zero output and
for the reverse token order, and the pinned redeem quote is true while reported capacity is zero.
Do not infer capacity, active-direction, or minimum-size checks from `isAcceptable` alone.

Before Step 2, local `IUsdVault` had no `isAcceptable`; the clean-room implementation is described
in section 6. `UsdVault.swap(address,address,uint256,uint256)` first checks swapper authorization,
supported token pair, and the active session direction. Its
mint/redeem path also checks underlying-price deviation and `_validateActualRebalance` capacity and
minimum operation size (`src/vault/UsdVault.sol:472-524,628-646`). In particular, zero output passes
the observed target `isAcceptable` probe but cannot satisfy the local nonzero minimum operation
value. The new target results therefore contradict the spec's assumption that `isAcceptable` is
equivalent to “the same `swap` would succeed.”

## 2. `isValidSignature(bytes32,bytes)`

The exact order from `trace_900073_drpc.txt:662-665` was called from Settlement at the pre-state
block `61,362,193` and at transaction-block state `61,362,194`. Its order hash is
`0x652ec8f5cd7ddd19efa0930b341f69c28879c39ea7a0d8336026876c9b1765d1`; order fields are sell
cbBTC `1,263,704`, buy USDC `762,896,373`, receiver Inventory, `validTo = 0x6b0497c0` (pre-state
timestamp + 290 seconds), zero fee, SELL, not partially fillable, and ERC-20 balance modes.

Both exact calls return EIP-1271 magic `0x1626ba7e`. Inventory's cbBTC and USDC balances at the
pre-state block were both zero. Further local `deal` probes setting the sell-token balance to zero,
below the sell amount, or exactly the sell amount, and the buy-token balance to zero or exactly the
buy amount all return the same magic value.

Each order-field variation below was re-hashed with the public CoW GPv2 EIP-712 type hash and
Settlement domain, so the result is not simply a stale-hash failure:

| One-field mutation | Target result |
|---|---|
| Hash only | `InvalidOrder("hash")` |
| Receiver | `InvalidOrder("receiver")` |
| `validTo = now - 1` | `InvalidOrder("expired")` |
| `validTo = now`, `now + 1,800`, `now + 1,801` | EIP-1271 magic for all three |
| Nonzero fee | `InvalidOrder("fee")` |
| Kind BUY | `InvalidOrder("kind")` |
| Partially fillable | `InvalidOrder("partial")` |
| Sell or buy token balance mode set to INTERNAL | `InvalidOrder("balance")` |
| Changed `appData` | EIP-1271 magic |
| Sell amount + 1 | `InvalidOrder("price")` |
| Buy amount + 1 | EIP-1271 magic |
| Token pair and amounts swapped | `InvalidOrder("kind")` |

All `InvalidOrder` results use selector `0x0a329394`; raw revert payloads are in
`round19_signature_probe.log`. Direct pre-state and transaction-block calls succeed without
replaying a loan or settlement transaction; this order did not require an in-flight loan in these
read-only calls. Further probes at block `61,362,193` show `validTo=0` and `now-1` both revert
`InvalidOrder("expired")`, while `validTo=now`, `now+1,801`, and `type(uint32).max` all return
EIP-1271 magic. No upper bound exists within the uint32 range tested.

The spec's “ERC20 balances” requirement refers to the GPv2 ERC-20 balance-mode markers, not actual
Inventory balances. The probes support the marker check and show no actual-balance precondition.
The spec's guessed `validTo` upper bound is not target behavior: enforce only `validTo >= now`.

## 3. `getTradeableOrder`

The probe varied `staticInput` over empty bytes, `abi.encode(false/true)`,
`abi.encode(uint8(0/1))`, `abi.encode(SALT_USD_IN)`, and encoded USDC/cbBTC addresses, with
`ctx = 0`, `SALT_USD_IN`, or `SALT_UNDERLYING_IN` and empty `offchainInput`.

| Pre-state | First successful input and result |
|---|---|
| Redeem, block `53,480,533` | `staticInput = abi.encode(USDC)` succeeds for each tested `ctx`. Returns SELL: sell cbBTC `955,487`, buy USDC `731,851,567`, receiver Inventory, fee zero, not partially fillable, ERC-20 balances. |
| Mint, block `53,491,334` | `staticInput = abi.encode(cbBTC)` succeeds for each tested `ctx`. Returns BUY: sell USDC `3,390,111,185`, buy cbBTC `4,316,589`, receiver Inventory, fee zero, not partially fillable, ERC-20 balances. |
| Pinned, block `54,990,962` | Both encoded token addresses revert `InvalidOrder("no capacity")`. |

The bool and uint8 variants generally revert `InvalidOrder("direction")`; encoding the bytes32 salt
as `staticInput` empty-reverts. Both salts as `ctx` produced the same successful orders as zero
context for the two pre-states above. These are observed examples for `getTradeableOrder`. Round 20
separately closes the public `verify` behavior used by the target integration.

## 4. `settleToVault(address)`

The argument behaves as a token to sweep, not a recipient. In a pinned-block local fork,
`0xBEEF` called it with balances set independently to zero, 1,000 USDC (`1,000e6`), 1,000 cbBTC
raw units, or both. Each case was isolated with a state snapshot.

| Inventory balance | Argument | Result |
|---|---|---|
| Neither | Vault, USDC, cbBTC | Empty success, no events |
| USDC only | USDC | Transfers all `1,000,000,000` USDC from Inventory to Vault; Inventory USDC becomes zero |
| cbBTC only | cbBTC | Transfers all `1,000` cbBTC raw units from Inventory to Vault; Inventory cbBTC becomes zero |
| Both | USDC / cbBTC | Transfers only the named token to Vault; the other token remains in Inventory |
| Any tested balance case | Vault | Empty success, no events |
| Any tested balance case | Morpho | Empty revert, no events |
| Zero balances | `address(0)` | Reverts in the local probe; public `cast call` at the pinned block also reported EVM revert, without decoded revert bytes. Balanceful local calls to zero additionally hit Foundry's missing-persistent-address diagnostic, so those particular revert bytes are harness artifacts. |

The raw ERC-20 `Transfer` logs and balance deltas are in
`round19_inventory_probe.log`. No historical active-flow call to this selector was replayed in
this step. Prior caller-matrix evidence found `settleToVault(Vault)` empty-success for all tested
senders (`/home/ubuntu/notes/INVENTORY_RECON2.md:117`); the new probes explain that result as a
non-token argument/no-op, not evidence that the argument is a destination.

## 5. Remaining unknowns

Per the spec, `provideInventory`, `flashLoanAndCallBack`, and `onMorphoFlashLoan` were not subjected
to a new etch-replay in Step 1. Existing caller/state evidence is summarized in
`/home/ubuntu/notes/INVENTORY_RECON2.md:108-120`; loan-flow invariants beyond those probes remain
**UNKNOWN** until the replay harness.

Lead clarification: target observations win over conflicting spec guesses. No production source
was changed in Step 1.

## 6. Quote implementation and replay follow-up

The 34-point search is summarized in section 1 and the full point table is
`round19_quote_boundary_table.md`. The clean-room `UsdVault.isAcceptable` mint-side formula now
converts oracle value to raw USDC units before applying the 1% margin; it matches all 17 observed
cbBTC→USDC boundaries. The Round 19 redeem-side discounted-price formula matched 16/17. Its only
known mismatch was block `53,480,533`, input `731,851,567 USDC`: target maximum `955,487 cbBTC`,
local maximum `955,486`. The formula search and exact mismatch remain recorded in
`round19_quote_formula_search.log`; section 8 supersedes this old model.

For transaction `0x377dbd980f5138bef9c69b200515a3627c28d260a2380e3546d2b0d3a58783dc`, the
unmodified target replay matches the receipt exactly: status `0x1`, block `53,481,734`, gas used
`1,856,894`, and all 39 log tuples match. See `target_receipt_control_377_compare.log`.

The target/local full trace has the same `provideInventory(USDC, cbBTC, 831,001,976, 1,091,850)`
inputs, Vault `swap` result, `isAcceptable` inputs/result, and EIP-1271 signature inputs/result.
HooksTrampoline `execute` receives a 2,000,000 gas cap and succeeds on both sides; target/local gas
use is 1,019,582/1,020,034 for `execute`, 1,018,214/1,018,666 for `provideInventory`. The
`provideInventory` frame exits with empty `RETURN` on target and empty `STOP` locally. Later, the
same-calldata external staticcall `0xFFFF…::561fa97d` returns the differing quote:
839,528,420 target vs 839,864,372 local (97,603 vs 97,584 gas used). The resulting Settlement
USDC `Transfer` is the first differing event, at log 29. Neither Hook execution reverts; the trace
shows no try/catch divergence. The gas/return-mode difference is observed, but its causal link to
the external quote is not established. The replay mechanism remains **UNKNOWN**, so no speculative
Inventory code change was made. See `inventory_replay_fulltrace_5tx.log` and the compact
`inventory_replay_377_trace_excerpt.log`.

## 7. Verification

- Inventory unit tests: 10 passed. The focused Vault acceptance suite passed 3/3.
- Other `UsdVault`-touching tests: 105 passed across 14 test files; the scoped offline run totaled
  116 passed, 0 failed, 0 skipped across 16 suites.
- The final five-transaction fork differential reports five matches; 2/2 replay/control tests pass.
  The separate target receipt-control test matches 39/39 log tuples.
- Runtime-size guard passed after Round 20: Inventory 8,534 bytes, UsdVault 18,839 bytes,
  PerpController 22,224
  bytes. UsdVault storage-layout guard passed.
- `forge fmt --check` on the edited Solidity files and `git diff --check` passed after the final
  formatting adjustment. The replay and scoped offline output is in
  `round19-probes/final_inventory_verification.log`.

## 8. Round 20 closure (supersedes the two Round 19 UNKNOWN items)

The focused public-fork probe is
`evidence/round19-probes/Round20InventoryClosureProbe.t.sol`. It uses fixed public Base historical
states and does not modify target storage or target account balances.

For USDC→cbBTC the target validates the requested output, not an inverse discounted price:

1. `oracleUsdValue = floor(underlyingOut * price / 1e8)`;
2. `discountedUsdValue = floor(oracleUsdValue * 99% / 1e18)`;
3. `minUsdIn = floor(discountedUsdValue / 1e12)`;
4. accept iff `tokenInAmt >= minUsdIn`.

This matches all 17/17 historical boundary points. At the former mismatch, output `955,487`
requires exactly `731,851,567` USDC and succeeds; output `955,488` requires `731,852,333` and the
same input fails.

The same probe establishes a positive `verify` path for both directions. The first five metadata
arguments and `offchainInput` are ignored in the observed calls. `staticInput` locks direction;
the proposed order is then checked for direction, receiver, expiry, fee, kind, partial-fill and
balance-mode markers, and price. `appData` and a higher buy amount do not invalidate the order.
Exact valid redeem and mint orders return empty success. Invalid variants use
`InvalidOrder(string)` with the observed reason.

These conclusions supersede only the two explicit Round 19 UNKNOWN items. Callback behavior outside
the replayed flows and unusual token behavior remain outside the evidence boundary.
