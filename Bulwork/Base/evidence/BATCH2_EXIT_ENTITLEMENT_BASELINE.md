# Batch 2 baseline — local exit entitlement stress

**Classification:** `LOCAL-CLEANROOM`. This is a reproducibility record, not a
target-compatibility assertion, audit approval, or real-funds release approval.

## Scope

- Parent: `63fceb8b44db4dd4c0bed3b077ea7400e4c88adf`
  (`chore: freeze PairRouter vault compatibility baseline`).
- Candidate change: a two-user mixed-order direct-Vault basket-exit regression,
  its local-only evidence matrix and the evidence index entry.
- No production Solidity contract, FeePolicy curve, storage layout, ABI, target
  fork data, deployment, wallet, private key, signing or broadcast was changed
  or used.
- Pre-existing untracked work outside this batch remains unmodified and is not
  included in this baseline or commit.

## Toolchain

| item | value |
| --- | --- |
| Forge | `1.6.0-v1.7.0` (`f83bad912a9dba7bf0371def1e70bb1896048356`) |
| solc | `0.8.24` |
| EVM | `cancun` |
| optimizer | enabled, runs `1` |
| via IR | enabled |

## Candidate file hashes

| SHA-256 | path |
| --- | --- |
| `c0378eafc02783d39792215de51b3b26c2ad94712df52a264eeade4c9b32f17b` | `test/OperationalStatefulInvariant.t.sol` |
| `fab5aba5ef992993b8cb219cdf5969234ffd40f3e96ec9e680eb635bb789ccac` | `evidence/LOCAL_EXIT_ENTITLEMENT_STRESS.md` |
| `e137adfb69ae6cbd35281a065086bd055bdf7e6fb62f09751c4b534dcc1370f2` | `evidence/local-exit-entitlement-stress.json` |
| `164a3a48b0c9d310cba3a7315daa6c5bd47f7d9cfe5bf87ee212ab448cab7007` | `evidence/README.md` |

## Validation record

| check | result |
| --- | --- |
| focused exit-entitlement matrix | pass: 10 tests, 0 failed, 0 skipped |
| local operational hardening | pass: 4 tests, 0 failed, 0 skipped |
| full protocol state-machine invariants | pass: 5 invariants; 64 runs × 2,048 calls each |
| PairRouter exit/refund boundaries | pass: 20 tests, 0 failed, 0 skipped |
| underlying single-asset Router boundaries | pass: 5 tests, 0 failed, 0 skipped |
| default offline workspace suite | pass: no failures, no skips |
| runtime sizes | pass: Controller `21,519 / 22,500` bytes; no production runtime changed |
| frozen layouts and ABI | pass: Controller 84/84; both Vault layouts; Underlying Vault ABI 83/83 |
| format, diff and JSON | pass: `forge fmt --check`; `git diff --check`; `jq empty` |

## Explicit limitations

- The two-user ordering result covers only the local fixture and bounded
  eight-price sequence; it is not target historical evidence.
- A single-sided SR exit at or below a 10% per-stage fee ceiling is still not
  demonstrated by the bounded local survey.
- Returned tranche market liquidity and the economics of a cash/flash exit are
  outside the success claim.

## Finalization

```sh
shasum -a 256 \
  test/OperationalStatefulInvariant.t.sol \
  evidence/LOCAL_EXIT_ENTITLEMENT_STRESS.md \
  evidence/local-exit-entitlement-stress.json \
  evidence/README.md
```
