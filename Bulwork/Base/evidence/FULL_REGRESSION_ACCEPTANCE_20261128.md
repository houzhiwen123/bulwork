# Full regression acceptance — 2026-11-28

## Scope

- Repository commit: `003b40e74f072dc1be254c47769eccc085c62bea`
- Solidity: `0.8.24`, optimizer enabled, `via_ir = true`
- Forge: `1.6.0-v1.7.0` (`f83bad912a9dba7bf0371def1e70bb1896048356`)
- Public target endpoint: `https://mainnet.base.org`, read-only fork calls only
- Excluded from the committed baseline: the six pre-existing user-owned untracked files listed under **Workspace integrity**

No wallet, private key, signature, broadcast transaction, non-public API, or target-state mutation was used.

## Test acceptance

### Tracked full offline suite

Command:

```sh
forge test --offline --threads 1 --memory-limit 1073741824 \
  --summary --no-match-path test/JrExposureScenario.t.sol
```

Result:

- `404 passed`
- `0 failed`
- `48 skipped`

The skipped rows were RPC- or survey-gated target-differential tests. They were executed separately below; they were not counted as offline passes.

The stateful invariant suites ran with the repository configuration (`64` runs, depth `32`) and completed without a current failure. Foundry reported one stale persisted invariant failure record whose target settings no longer matched the current suite; Foundry ignored that stale cache record and executed the current invariants successfully.

### Public Base target differential

Command:

```sh
BASE_RPC_URL=https://mainnet.base.org forge test --threads 1 \
  --memory-limit 1073741824 --summary \
  --match-path 'test/differential/*.t.sol'
```

Result:

- `47 passed`
- `0 failed`
- `8 skipped` because `DIFF_SURVEY` was not enabled

Passing target groups:

- Controller: `10/10`
- Inventory callback boundaries: `9/9`
- Inventory nested-loan priority: `3/3`
- Inventory historical replay: `2/2`
- Planner ordinary/fuzz vectors: `18/18`
- Policy ordinary/fuzz vectors: `3/3`
- SingleAssetRouter health priority: `2/2`

### Differential surveys

Command:

```sh
BASE_RPC_URL=https://mainnet.base.org DIFF_SURVEY=1 forge test --threads 1 \
  --memory-limit 1073741824 --summary \
  --match-path 'test/differential/*.t.sol' --match-test 'testSurvey_.*'
```

Result:

- Planner surveys: `6/6 passed`
- Policy surveys: `2/2 passed`
- Total: `8 passed`, `0 failed`, `0 skipped`

## Static gates

All gates passed:

- `forge build --offline --sizes`
- `python3 script/check_runtime_sizes.py`
- `python3 script/check_controller_storage_layout.py`
- `python3 script/check_underlying_perp_vault_storage_layout.py`
- `python3 script/check_usd_vault_storage_layout.py`
- `python3 script/check_underlying_perp_vault_abi.py`
- `python3 script/build_target_function_coverage.py ... --check`
- `forge fmt --check`
- `git diff --check`

Key runtime sizes:

| Contract | Runtime bytes | Project ceiling | Result |
|---|---:|---:|---|
| `PerpController` | `22,461` | `22,500` | PASS, `39` bytes project headroom |
| `UsdVault` | `18,839` | `24,000` | PASS |
| `UnderlyingPerpVault` | `11,806` | `18,000` | PASS |
| `PerpJuniorToken` | `13,255` | `24,000` | PASS |
| `PerpToken` | `12,994` | `24,000` | PASS |
| `BondsManager` | `12,983` | `24,000` | PASS |
| `Inventory` | `8,377` | `24,000` | PASS |
| `PairRouter` | `7,165` | `24,000` | PASS |
| `SingleAssetRouter` | `6,341` | `24,000` | PASS |

Storage and ABI locks:

- `PerpController`: frozen `84/84` storage entries match.
- `UnderlyingPerpVault`: frozen phase-1 prefix and phase-2 slots `5-7` match.
- `UsdVault`: slots `0-7` remain preserved; later execution dependencies remain appended.
- `UnderlyingPerpVault` ABI: `83` entries, SHA-256 `c7eae5c0efe22100ea12ddf1c3148655548bdc8ba20c5bca30a02dba09362aea`.

Target-function coverage artifacts are current:

- `305 EXACT_1_TO_1`
- `71 UNKNOWN`
- `19 UNIMPLEMENTED`
- `11 LOCAL_ONLY`
- `395` target function rows

## Non-blocking warnings

The build passed with existing lint warnings. One production-source warning reports a shadowed local declaration named `oracleUsdValue` in `src/vault/UsdVault.sol`; the remaining displayed warnings are predominantly test/mock unchecked-transfer or bounded-cast warnings. This acceptance did not change production code to silence warnings.

## Workspace integrity

The following pre-existing user-owned files remained untracked and were not modified or staged:

1. `evidence/JR_133_EXPOSURE_MECHANISM_REPORT.md`
2. `evidence/TARGET_DIRECT_MINT2_PUBLIC_DISCOVERY.md`
3. `evidence/target-direct-mint2-public-discovery.json`
4. `script/scan_target_direct_mint2.py`
5. `script/scan_target_direct_mint2_transfers.py`
6. `test/JrExposureScenario.t.sol`

## Verdict

The tracked local regression suite, RPC-gated target differential, survey matrix, runtime-size limits, frozen storage layouts, frozen ABI, generated coverage ledger, formatting, and diff checks all pass at the pinned commit. This validates regression integrity; it does not convert the ledger's `UNKNOWN` or `UNIMPLEMENTED` target functions into compatibility claims, and it is not a production-security audit.
