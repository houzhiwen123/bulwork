# Target Core Router compatibility closure

## Current local security differences

The parity results below describe the baseline through `144c064`. The hardened Router keeps the six user entry points and binds each deployment to one Controller at construction. It grants a downstream spender only the current operation amount and clears the allowance after the call. In `redeem3`, only assets delivered by the current basket can be paired or paid out. Pre-existing balances stay in the Router. The approval and full-balance observations below remain historical evidence of the target.

## Classification and version lock

- Target: Base `8453`, block `54,990,962`, Router `0xE0940da48d4E16469F348173af5089AFD83FfF79`.
- Target runtime codehash: `0x43c7c89c37805ec98093acec5c7b31acdcd6e5e07f80762fb53c2eef45beef06`.
- Target ABI: exact-match public Sourcify ABI, SHA-256 `cab92cbbe0e0976301dc1f14e1fcaa3054dbef4071a33d0673cec8432db18ecf`.
- Local implementation: `src/router/Router.sol`.
- Evidence method: calls to the pinned target Router with locally deployed recording Controller, tokens and BondsManager. No target storage mutation, `deal`, `store`, wallet, signature or broadcast transaction was used.

## Result

The six target public functions, their return tuples and the three target error signatures now exist in the local ABI exactly. Eleven target-fork probes and seven local regressions cover the user-fund paths and material failure boundaries below.

| Function | Target-observed behavior | Local status |
|---|---|---|
| `flashMint2` | Pulls the summed underlying amount, grants max Controller allowance when needed, calls Controller with original side amounts/minima, returns both Perps, then checks post-state DR | `EXACT_1_TO_1` |
| `flashRedeem2` | Pulls SR/JR Perps into Router, Controller burns them from Router, underlying is returned to caller, then DR is checked | `EXACT_1_TO_1` |
| `mint2` | Pulls both tranche inputs, grants max allowances, forwards exact tranche/minimum tuples, returns Perps, then checks DR | `EXACT_1_TO_1` |
| `redeem2` | Pulls Perps, forwards Controller's two reserve baskets and fee tuples, transfers every underlying/tranche output, then checks DR | `EXACT_1_TO_1` |
| `redeem3` | Executes Controller `redeem2`, visits every returned tranche row, validates it belongs to the Manager pair, calls `redeem` with the Router's full paired balances (including later `0/0` calls for duplicate Bond rows), returns actual underlying plus unmatched tranches, then checks DR | `EXACT_1_TO_1` |
| `trancheAndMint` | Pulls underlying; optionally calls upkeep; deposits into latest Bond; selectively passes tranche sides to Controller; returns unminted sides; both-false returns both tranches; Router does not add a pre-Controller returned-token validation | `EXACT_1_TO_1` |

## Exact observable rules

1. DR lower and upper bounds are inclusive. The check occurs after output transfers, but a failure reverts the whole transaction atomically with `SlippageExceededLimit()` (`0xbc3944e7`).
2. Input `0` is still forwarded through the target transfer/call path; it is not universally skipped.
3. Required allowances are raised to `type(uint256).max`, rather than to the exact operation amount.
4. `redeem3` validates each returned tranche against `manager.tranches(bondID)` and rejects an outside token with `UnexpectedAsset()` (`0x59102332`).
5. `redeem3` uses actual Router balances when pairing and returning assets. With two rows for the same Bond, the second Manager call is observably `redeem(bondID, 0, 0)` after the first consumed the pair.
6. `trancheAndMint` delegates unexpected deposit-token rejection to the downstream Controller; adding a Router-layer rejection would change the target's observable error priority.
7. The target declares and the local implementation inherits the OpenZeppelin `SafeERC20FailedOperation(address)` selector `0x5274afe7`.

## Tests

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path evidence/probe-tests/CoreRouterTargetProbe.t.sol -vv

forge test --offline --match-path test/Router.t.sol -vv
```

- Target fork: `11 passed / 0 failed`.
- Local regression: `7 passed / 0 failed` after the final residual-tranche case.
- Target/local function signatures, output tuples and mutability: exact.
- Target/local error signatures: exact (`3/3`).
- Local Router runtime: `7,968` bytes, below the EIP-170 `24,576`-byte limit.
- Router is stateless and introduces no proxy storage layout.

## Evidence limits

This closure establishes the Router's own stateless composition behavior against controlled dependencies and pinned target bytecode. Later PairRouter evidence closed the former recipient question by proving the target layout has no recipient word. Natural direct Controller `mint2` prevalence and the PairRouter's original Solidity signatures remain `UNKNOWN`.
