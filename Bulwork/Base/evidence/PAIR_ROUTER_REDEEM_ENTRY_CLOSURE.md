# PairRouter redeem entry closure

## Outcome

The target behavior behind selector `0xb2a72016` is closed at the locked runtime for the observed
15-word calldata layout, including a successful state-changing `runUpkeep` branch. The original
human-readable Solidity function name/signature is still **UNKNOWN** because it is not published
in the public ABI or selector registries and cannot be uniquely recovered from a four-byte hash.

This is a naming/ABI-metadata boundary, not an unresolved asset-flow boundary. The clean-room
Router preserves the target selector through its compatibility fallback and exposes the decoded
layout as the typed convenience API `redeem(RedeemParams)`.

## Version lock

| Field | Value |
|---|---|
| Chain / block | Base `8453` / `57,015,384` |
| Target Router | `0x97c521D21468022E205d8A57b2fcaeE33d6714d6` |
| Runtime codehash | `0x487610478a620be27092ff42bf2dea6bfc08275af635abdc27245329f9801218` |
| Target selector | `0xb2a72016` |
| Calldata payload | 15 static ABI words |
| Return payload | 2 ABI words: USD out, underlying out |

## Decoded target entry layout

The natural transaction and one-word mutation matrix establish the payload semantics in order:

```text
usdVault, underlyingVault, strategy,
usdNotes, underlyingNotes,
maxUsdRetained, underlyingToTrade, runUpkeep,
minUsdOut, minUnderlyingOut,
minSubDr, maxSubDr, minVmDr, maxVmDr,
healthCheck
```

Boolean words reject non-boolean encodings during ABI decoding. Exact and plus-one output/DR
boundaries, both trade directions, dependency validation, partial fills, and atomic rollback are
covered by the Phase 2–4 evidence and local regressions.

## State-changing `runUpkeep=true`

The fixed target runtime was called with local recording dependencies on the Base fork. A
successful upkeep branch executes exactly once and before any notes move:

```text
USD Vault upkeep
  -> USD Vault redeem
  -> JR Vault redeem
  -> Controller flashRedeem2
  -> Strategy trade
```

The discriminating target/local vector returns exactly `420` USD and `20` underlying. Target and
clean-room return data, user balances, call order, and zero Router dust match without tolerance.
The complementary target branch where upkeep reverts `NoOp()` does so before notes move.

This proves target implementation behavior. A naturally occurring production transaction with
`runUpkeep=true` and successful upkeep was not found, so natural reachability remains **UNKNOWN**.

## Bounded public signature search

On 2026-11-27, exact-selector lookups were made against two public registries:

| Registry | Result for `0xb2a72016` |
|---|---|
| 4byte.directory | `count: 0` |
| OpenChain signature database | `null` |

The obvious typed candidates also do not hash to the target selector:

| Candidate | Selector |
|---|---|
| `redeem((address,address,address,uint256,uint256,uint256,uint256,bool,uint256,uint256,uint256,uint256,uint256,uint256,bool))` | `0x1666f5e8` |
| `redeem(address,address,address,uint256,uint256,uint256,uint256,bool,uint256,uint256,uint256,uint256,uint256,uint256,bool)` | `0xaa9ddf32` |

No finite selector search can prove a unique original name because four-byte selectors collide.
Closing that metadata field requires a naturally published ABI, verified metadata, or public
client source declaring the entry; none is used here.

## Verification

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL="$BASE_RPC_URL" \
  forge test --offline --threads 1 \
  --match-path evidence/probe-tests/PairRouterPhase3TargetProbe.t.sol -vv

forge test --match-path test/PairRouter.t.sol -vv
```

Current result: target/differential `6/6`; local PairRouter `20/20`.

## Classification

- Selector, 15-word layout, two-word return, state-changing upkeep order and asset accounting:
  **TARGET-CONFIRMED / LOCAL-CLEANROOM MATCH**.
- Original Solidity function name/signature: **UNKNOWN**.
- Natural successful `runUpkeep=true` production reachability: **UNKNOWN**.
- Production code change required by this closure: **none**.
