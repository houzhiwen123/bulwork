# Audit-candidate baseline — PairRouter/Vault closure

**Classification:** `LOCAL-CLEANROOM` implementation plus `TARGET-CONFIRMED`
bounded public-chain evidence. This is a reproducibility record, not an audit
approval or a real-funds release declaration.

## Scope

- Parent: `c11e725a73ed5de54443c2d7d2434b7e5ce2b57d`
  (`chore: freeze cleanroom evidence baseline`).
- Candidate change: the PairRouter/UsdVault deposit-compatibility closure.
- Excluded and deliberately untracked: `evidence/JR_133_EXPOSURE_MECHANISM_REPORT.md`
  and `test/JrExposureScenario.t.sol`. They are not staged by this baseline
  because they are outside the closure scope; the report also is not eligible
  for clean-room evidence because it contains source-line citations.
- Evidence boundary: public Base data was used only through read-only local
  forks. No key, signing, wallet action, or broadcast is involved.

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
| `f5e187a9778e0cc9ccc437e51d11df29cde4f075458db8075165d7d6e01d1a1d` | `evidence/PAIR_ROUTER_PHASE1.md` |
| `f60ffee022cb3b3f6db35da9f1ae4c25ad3dab0a0342e1c749e05e7dcd0c2323` | `evidence/README.md` |
| `fdb63b0a78a537d33923bea6af837973456eef23291c5b9a45518f80fb9204f0` | `evidence/pair-router-phase1.json` |
| `b3f35f8181268bd4c640ad7a4936fe2797a3b6187e9e7b29b0af12c1877d7d7d` | `evidence/probe-tests/PairRouterTargetProbe.t.sol` |
| `11a6081c647ee4cf41a9970498d466e53a1debad8ed02a218d42227e4d8e6a18` | `evidence/PAIR_ROUTER_DEPOSIT_COMPATIBILITY_CLOSURE.md` |
| `9e902bce2ff381341086186ce1de95e2f8468c29d7a2022cca3887203dc059b0` | `evidence/pair-router-deposit-compatibility-closure.json` |
| `c2e41a426320493c71d9d014b91c9ac7fabe6fab157ffe95af16774a5055c38f` | `evidence/probe-tests/PairRouterDepositClosureProbe.t.sol` |
| `90cb8b0e22b06c6e012fe0311541cc66e594daa0b8bf07a63750a9faf13bdc28` | `src/router/PairRouter.sol` |
| `60704b1f14fb3cb2b83dbd449182929bf660449be21d6a2b14b3d62bcaa18bd5` | `src/vault/UsdVault.sol` |
| `18829673e7f11a37a21104925e6c240005688dea2ca194a36e63961ff850c6de` | `test/PairRouter.t.sol` |
| `d83aa8436412e38abfcdcb6b624412c1c94b536655776d745ab3aead68bb2b8b` | `test/UsdVaultDepositHealth.t.sol` |
| `c6584320b90625435ac37a8c6d554dd709d31c872edd3023ca19bf2465418508` | `test/UsdVaultGenesis.t.sol` |
| `b9f30be6f8ad9209375e7d5bbbd2f078e1c1ad21a05a9c9b7621ae74c9f5b635` | `frontend/fixtures/local-public-route-matrix.json` |
| `2224daa777c1a1599dd90e49cb56b2a96110a68857a3c60bd0b4f119b0cbfb03` | `frontend/fixtures/read-only-release-candidate.json` |

## Verification record

| check | command / scope | result |
| --- | --- | --- |
| PairRouter target fork evidence | `PairRouterTargetProbe.t.sol` | pass: 18 tests (recorded before this baseline) |
| deposit-closure target fork evidence | `PairRouterDepositClosureProbe.t.sol` | pass: 4 tests (recorded before this baseline) |
| PairRouter local regression | `test/PairRouter.t.sol` | pass: 20 tests (recorded before this baseline) |
| USD Vault health regression | `test/UsdVaultDepositHealth.t.sol` | pass: 1 test (recorded before this baseline) |
| USD Vault mint/deposit regression | `test/UsdVaultMintDeposit.t.sol` | pass: 8 tests (recorded before this baseline) |
| whitespace / candidate formatting | `git diff --check`; scoped `forge fmt --check` | pass |
| default offline full suite | `forge test --offline --threads 1 --summary` | pass: **326 passed, 0 failed, 0 skipped** across 41 suites |
| runtime size / storage / ABI guards | repository scripts | pass: Controller `21,519 / 22,500` bytes; Controller 84/84 layout; both Vault layouts; Underlying Vault ABI 83/83 |
| frontend RC | `npm run rc-check` with local deployment manifest | pass: 8 routes, 16 browser states, 6 quote states, 10 failure states; no signing/broadcast controls |
| full formatting / whitespace | `forge fmt --check`; `git diff --check` | pass |

The first default run exposed one stale Genesis fixture: it supplied a non-code
address as the configured execution strategy. The target-confirmed Vault health
guard correctly rejected that invalid dependency. `test/UsdVaultGenesis.t.sol`
now supplies a minimal healthy local strategy mock, and the repaired suite is
included in the 326/0 rerun. No production guard was weakened.

The frontend check regenerates its tracked local browser report and RC manifest.
This baseline includes those two generated files. Their only report-level changes
are the ephemeral loopback port and the parent revision recorded before the
candidate commit; neither adds wallet, signing, or broadcast capability.

## Superseded PairRouter evidence limit

This baseline originally treated calldata word 3 as a possible recipient. The
later natural dual-input replay at block `57,014,359` proved that word is the
USDC input amount and that the target deposit layout has no recipient argument;
notes and refunds settle to `msg.sender`. See
`PAIR_ROUTER_DEPOSIT_COMPATIBILITY_CLOSURE.md`. Only the original Solidity
function name/signature remains **UNKNOWN**.
