# DEX Strategy P0 compatibility closure

## Scope and evidence labels

This phase closes the four remaining P0 public-function gaps for the target
`UniswapV3DexStrategy`: invalid-pair handling, zero-liquidity quoting, bounded
`maxFillable` search, and partial-fill execution/refunds. It used public Base state, a fixed
transaction-prestate fork, local mocks, and the independently written clean-room implementation.
No private key, signing, broadcast transaction, target storage write, `deal`, or `store` was used.

- **TARGET-CONFIRMED**: directly observed against the locked target bytecode.
- **TARGET/LOCAL-EXACT**: target and clean-room values or selectors matched exactly.
- **SYNTHETIC-FORK**: target bytecode ran on the fixed fork while a downstream pool response was
  locally mocked to isolate a branch. It is not represented as a natural historical trade.

## Version lock

| Field | Exact value |
|---|---|
| Chain | Base (`8453`) |
| Strategy | `0xE0fC0566ADCD6b83149874619A1FAFdF3345144f` |
| Strategy codehash | `0x5179730df56d2d569376affd12ff8014ac2c7d9940dca3b78cb9dc22db5d5302` |
| Pool | `0xfBB6Eed8e7aa03B138556eeDaF5D271A5E1e43ef` |
| Transaction prestate | `0xaf7d86860fa149f0fdddb186f74753dc2b912294c7e4f4b1b8930934fe7144ab` |
| Prestate block | `53,243,583` |
| Clean-room baseline | `36ce5219ce53b4b02c342c37e9bb9b4428215792` |

## Invalid-pair matrix — TARGET/LOCAL-EXACT

The four public entries `referencePrice`, `quote`, `maxFillable`, and `trade` were called for each
of seven invalid pairs:

1. USDC → USDC;
2. cbBTC → cbBTC;
3. zero address → USDC;
4. USDC → zero address;
5. unknown token → cbBTC;
6. cbBTC → unknown token;
7. unknown token → unknown token.

All `28/28` target calls reverted with `UnsupportedPair()` (`0x4617192b`). The clean-room `_pair`
guard returns the same selector for the same matrix. In particular, the target ABI's
`UnrecognizedAsset()` entry was **not** observed on these public paths; its presence in the ABI is
not evidence that invalid arguments to `referencePrice` use it.

## Quote and zero-liquidity behavior — TARGET/LOCAL-EXACT

Phase 2 already established `20/20` exact quote vectors, including values that mathematically move
past initialized ticks: the target extrapolates current active liquidity instead of traversing tick
liquidity for the read-only quote.

With the pool's `liquidity()` mocked to zero on the fixed target fork:

- `isHealthy()` returned `false`;
- `quote(USDC, cbBTC, 1_000_000)` returned `0`;
- `quote(USDC, cbBTC, 0)` returned `0`;
- `maxFillable(USDC, cbBTC, 1_000_000, 0)` returned `(1_000_000, 0)`;
- `maxFillable(USDC, cbBTC, 0, 1)` returned `(0, 0)`.

The clean-room implementation returns the same values. The target ABI error `NoLiquidity()` was
not emitted by these public quote/search paths. A zero-amount target `trade` also returned zero when
the downstream swap response was synthetically mocked to `(0, 0)`; this only proves the Strategy
does not add a separate zero-liquidity guard before that mocked response.

## `maxFillable` search — TARGET/LOCAL-EXACT

The previous 60-vector matrix established the exact ten-round bisection and upward-rounded
proportional minimum. This phase added 256 deterministic bidirectional vectors covering:

- zero minimum;
- exact full quote;
- full quote plus one;
- a positive deviation above the quote;
- twice the quote;
- small through very large reachable inputs.

All `256/256` target/local `(sellAmt, buyAmt)` pairs matched exactly. Combined evidence is
`316/316` exact vectors.

## Partial-fill execution — TARGET/LOCAL-EXACT, SYNTHETIC-FORK

The target and clean-room contracts were each given identical mocked pool deltas on the locked
fork, while using a public address's natural USDC balance and cbBTC acquired through a real target
trade. No balance or target storage was fabricated.

| Direction | Requested | Pool spent | Pool bought | User net sell | Result |
|---|---:|---:|---:|---:|---|
| USDC → cbBTC | `1,000,000` | `400,000` | `500` | `400,000` | exact target/local match |
| cbBTC → USDC | `1,000` | `400` | `320,000` | `400` | exact target/local match |

In both directions the Strategy first received the requested amount, paid only the positive pool
delta in the callback, and returned the unspent difference to the caller. The clean-room reverse
direction is additionally fixed as an offline regression; both directions preserve pre-existing
Strategy dust.

## Compatibility conclusion

No production-code change was required. The current clean-room Strategy already matches the four
target public functions for the closed branches:

| Public function | Closed behavior | Status |
|---|---|---|
| `referencePrice` | valid prices plus all seven invalid-pair classes | **EXACT_1_TO_1** |
| `quote` | normal, cross-tick-sized, zero-input and zero-liquidity values | **EXACT_1_TO_1** |
| `maxFillable` | exact ten-round search, proportional ceil threshold and zero-liquidity boundary | **EXACT_1_TO_1** |
| `trade` | natural real-pool path, invalid pairs and bidirectional partial-fill refunds | **EXACT_1_TO_1** |

`NoLiquidity()` and `UnrecognizedAsset()` remain target ABI entries whose other possible use sites
were not inferred. Their lack of observation here does not justify deleting or inventing behavior.

## Reproduction

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path evidence/probe-tests/DexStrategyP0ClosureProbe.t.sol -vv

forge test --match-contract 'UniswapV3DexStrategyTest|UsdVaultLocalDexLifecycleTest' -vv
```

Observed results:

- fixed target fork: `4 passed, 0 failed`;
- invalid-pair target observations: `28/28` exact selector matches;
- new deterministic `maxFillable`: `256/256` exact target/local vectors;
- focused offline Strategy/lifecycle regressions: `10 passed, 0 failed`.
- aggregate tracked regression accounting: frozen `377`-test baseline plus `2` new passing DEX
  regressions = `379 passed`, with no production-contract diff. A fresh one-process full-suite
  command was attempted but stopped while the resource-heavy optimizer remained in compilation;
  it did not produce a contradictory test failure and is not represented as a completed full run.
