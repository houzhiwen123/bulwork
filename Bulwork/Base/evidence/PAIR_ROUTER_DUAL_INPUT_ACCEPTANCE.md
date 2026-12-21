# PairRouter dual-input target compatibility acceptance

## Outcome

The deployed target selector `0x0176cb45` is no longer decoded as the local convenience
`DepositParams` struct. Public natural transaction
`0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac`
proved the fourth calldata word is `usdIn=14,290,000`, not a recipient address, and the sixth word
is `usdToTrade=13,646,177`, not a minimum output. The corrected target layout is:

```text
address usdVault
address underlyingVault
address strategy
uint256 usdIn
uint256 underlyingIn
uint256 usdToTrade
uint256 underlyingToTrade
uint256 srUnderlyingIn
uint256 jrUnderlyingIn
uint256 minUsdNotes
uint256 minUnderlyingNotes
uint256 minSubDr
uint256 maxSubDr
uint256 minVmDr
uint256 maxVmDr
bool healthCheck
```

The target has no deposit recipient field. Both Notes and all residual balances settle to
`msg.sender`.

## Production correction

`PairRouter` now has a selector-only `TargetDepositParams` decoder and target execution path that:

1. validates dependencies and health before pulling assets;
2. supports direct USD and/or underlying input;
3. supports USD→underlying and underlying→USD Strategy trades;
4. uses actual post-trade balances as Vault maxima;
5. transfers the Router's actual Notes and residual balances to the caller;
6. performs the post-DR check after settlement, preserving atomic rollback.

The typed `deposit(DepositParams)` remains an explicitly LOCAL-ONLY convenience API. Its public ABI
was not changed.

## Evidence and verification

| Gate | Result |
|---|---|
| Bounded natural deposit vectors | `5`, including one nonzero direct-USD vector |
| Exact transaction-index target replay | `1/1 PASS` with exact six returns and user deltas |
| PairRouter target fork probe matrix | `5/5 PASS` |
| Local PairRouter / Genesis / real-component lifecycle | `27/27 PASS` |
| Controller storage layout | `84/84 PASS` |
| USD Vault storage prefix | `PASS` |
| Underlying Vault storage / ABI | `PASS / 83 entries PASS` |
| PairRouter runtime | `10,106 bytes`, below EIP-170 `24,576` |
| Controller runtime | unchanged at `22,461 bytes`, below project ceiling `22,500` |
| `forge fmt --check` / `git diff --check` | `PASS / PASS` |

Three attempts to recompile the entire repository in one run exceeded the practical local compile
window while producing no Solidity error. The changed target path and every PairRouter-dependent
local suite passed `27/27`; unchanged modules retain the prior grouped `508 passed / 0 failed`
baseline. These figures are reported separately and are not represented as a new one-process
full-suite pass.

## Remaining bounded unknowns

- original Solidity name and tuple-vs-flat signature for selector `0x0176cb45`;
- original Solidity name and signature for selector `0xb2a72016`;
- natural top-level Controller `mint2` use. A 50,000-block single-tranche-batch transfer sample
  completed with no candidate, but the full 15-tranche fixed range remains blocked by public RPC
  batch/rate limits and stays UNKNOWN.

No wallet, private key, signature, broadcast transaction, target storage mutation or manufactured
target balance was used.
