# Target Perp/USD Swap Router compatibility closure

## Classification and version lock

- Target: Base `8453`, block `54,990,962`, Router `0x1825A3df923A162fC57EE60A4CdE135157a26e06`.
- Target runtime codehash: `0xfb000f67f159a082a0adfdb81b13cf80cbf05dfb4bc14594b5060d3f2b344452`.
- Target ABI: exact-match public Sourcify ABI, SHA-256 `2bb1276074c6e1f9b30eb8342eed52c5d90a5dbb2fb3d1b85aa8bf98e156448a`.
- Local implementation: `src/router/PerpUsdSwapRouter.sol`.
- Evidence method: calls to pinned target bytecode with locally deployed recording tokens, Controller and DEX strategy. No target storage mutation, `deal`, `store`, wallet, signature or broadcast transaction was used.

## Result

The two target functions, their return values and all three target error signatures now exist in the local ABI exactly. Ten target-fork probes and six local regressions cover both directions, SR/JR routing, health checks, slippage, zero inputs, allowance behavior and DEX partial fills.

| Function | Target-observed behavior | Local status |
|---|---|---|
| `swapUsdToPerp` | Optional DEX health check; pull USD; grant max USD→DEX and underlying→Controller allowances as required; trade the full requested USD amount; mint only the selected SR/JR side with Controller minima fixed at zero; check returned Perp against `minPerpOut`; transfer the exact returned Perp amount | `EXACT_1_TO_1` |
| `swapPerpToUsd` | Optional DEX health check; pull the supplied Perp; grant max Perp→Controller and underlying→DEX allowances as required; redeem only the selected SR/JR side with Controller minimum fixed at zero; trade all Controller-returned underlying; check returned USD against `minUsdOut`; transfer the exact returned USD amount | `EXACT_1_TO_1` |

## Exact observable rules

1. If `healthCheck=true`, `strategy.isHealthy()` is the first external dependency call. `false` returns `SwapUnavailable()` (`0xc9f488c6`) before input transfer. If the flag is false, `isHealthy()` is not called.
2. The Router calls `trade`; it does not call `quote` or `maxFillable`.
3. `isPerpSrVault=true` selects Controller SR input and `false` selects JR input. Controller-side minimum outputs are always zero; the Router enforces the final minimum itself.
4. Final minimums are inclusive. Exact output succeeds; output below the requested minimum by one unit reverts atomically with `SlippageTooHigh()` (`0x850c6f76`). This check precedes the output-token transfer.
5. Required allowances are raised to `type(uint256).max`. The unknown-sized output leg (underlying→Controller or underlying→DEX) is approved to max even when the operation input is zero.
6. Zero inputs are not short-circuited: zero `transferFrom`, DEX `trade`, Controller mint/redeem and zero output `transfer` are all observed.
7. **Target-compatibility risk:** if the supplied DEX spends less than the requested sell amount, the residual USD or underlying stays on the Router. The target does not refund it to the current caller. The clean-room compatibility implementation intentionally preserves this behavior; a safer product variant must be separately specified and must not be presented as target 1:1.
8. The target declares and the local implementation inherits `SafeERC20FailedOperation(address)` (`0x5274afe7`).

## Tests

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path evidence/probe-tests/PerpUsdSwapRouterTargetProbe.t.sol -vv

forge test --offline --match-path test/PerpUsdSwapRouter.t.sol -vv
```

- Target fork: `10 passed / 0 failed`.
- Local regression: `6 passed / 0 failed`.
- Target/local functions: exact `2/2` signatures, return values and mutability.
- Target/local errors: exact `3/3`; events: `0/0`.
- Local runtime: `2,202` bytes; the Router is stateless and adds no proxy storage layout.

## Evidence limits

The closure proves this stateless Router's composition behavior against controlled dependencies and pinned target bytecode. It does not claim that an arbitrary caller-supplied Controller, token or DEX is safe. Later PairRouter evidence closed the former recipient question by proving the target layout has no recipient word; natural direct-`mint2` use and the PairRouter's original Solidity signatures remain unknown.
