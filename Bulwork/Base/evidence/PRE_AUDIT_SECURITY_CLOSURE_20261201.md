# Pre-audit security closure — 2026-12-01

## Scope and version

- Accepted working commit: `1f9cf4ff1143dce8ae490bff421d148a3b49dcac`
- Branch: `codex/target-admin-abi-closure`
- Production Solidity source is byte-for-byte unchanged from the previously accepted audit-candidate commit `20a776dc877ee21c234d6e2e8246a63a9e5d2c65` (`git diff --name-only 20a776d..HEAD -- src` is empty).
- Forge: `1.6.0-v1.7.0`, commit `f83bad912a9dba7bf0371def1e70bb1896048356`
- Solidity: `0.8.24`, optimizer and `via_ir` enabled
- Public-chain work used Base read-only RPC only. No wallet, private key, signature, broadcast transaction or target-state mutation was used.

This pass strengthens the evidence around the existing audit candidate. It does not replace an independent professional audit and it does not claim source-code, bytecode or every-branch identity with 2Factor.

## High-intensity stateful invariants

Both stateful suites were rerun with `256` runs and depth `64`, four times the repository's default run count and twice its default depth.

| Suite | Test results | Stateful calls | Reverts | Discards |
|---|---:|---:|---:|---:|
| `FullProtocolStatefulInvariant.t.sol` | 5 passed | 81,920 | 0 | 0 |
| `OperationalStatefulInvariant.t.sol` | 13 passed | 98,304 | 0 | 0 |
| **Total** | **18 passed** | **180,224** | **0** | **0** |

The exercised state transitions included deposits, redemptions, price changes, time/epoch advancement, Bond minting, rebalance, rollover, upkeep, donations, pause changes, fee stress, deliberately failing minimum-output paths and Router paths.

The checked invariants and economic scenarios covered:

- all fixed-supply assets remain accounted for;
- Perp supplies equal tracked balances;
- Vault supplies and locked seed liquidity remain intact;
- Router contracts retain no user assets;
- reserve arrays remain unique and agree with Controller valuation;
- forced failures are atomic;
- donation round trips cannot profit against the Junior Vault;
- extreme price shocks retain a pro-rata basket exit;
- repeated tiny Router round trips cannot create underlying value;
- alternating shocks, eight-epoch rollover/rebalance, 100% fee failure recovery and two-user mixed-order quotes remain executable and consistent.

Commands:

```sh
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --offline --match-path test/FullProtocolStatefulInvariant.t.sol -vv
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --offline --match-path test/OperationalStatefulInvariant.t.sol -vv
```

## Focused security suites

| Area | File | Result |
|---|---|---:|
| Malicious/invalid rollover plans | `test/RolloverPlanGuard.t.sol` | 9 passed |
| Router cross-entry reentrancy and rollback | `test/RouterReentrancyHardening.t.sol` | 3 passed |
| Timelock authorization and delay floor | `test/GovernanceTimelock.t.sol` | 3 passed |
| Full-stack governance deployment drill | `test/GovernanceDeploymentDrill.t.sol` | 5 passed |
| **Total** |  | **20 passed, 0 failed** |

These tests reject reserve overdraw, duplicate stale tranches, mismatched fresh mint amounts, foreign Managers, insufficient counterpart/JR liquidity, Router cross-entry reentrancy, unauthorized scheduling, delay bypasses and invalid ownership/keeper authority separation. Failure paths roll back user input and protocol state.

## Local full-tree and RPC-gated checks

An initial no-RPC full-tree run produced:

- 419 passed;
- 7 failed only because `BASE_RPC_URL` was absent;
- 47 intentionally skipped RPC/survey-gated cases.

The seven environment-gated failures were then rerun separately with `https://mainnet.base.org`:

- USD Vault historical management differential: 2 passed;
- target initializer/admin/ownership/management probe invocation: 17 passed;
- local differential copy of target management probes: 5 passed.

That is 24 successful RPC-gated invocations and no remaining failure in the rerun set. Some of the 24 invocations intentionally cover duplicate probe logic in separate evidence and differential locations; the count is an execution count, not a count of unique behaviors.

The remaining ordinary-run skips were not all freshly rerun in this closure. They retain the pinned acceptance evidence in `AUDIT_CANDIDATE_ACCEPTANCE_20261129.md`; this closure does not mislabel them as freshly executed. Because `src/` is unchanged from that acceptance commit, the earlier target-differential evidence remains applicable to the same production Solidity.

## Public PairRouter natural vectors

`script/check_pair_router_recipient_vectors.py` revalidated five naturally successful Base transactions:

- selector `0x0176cb45`;
- static layout `address,address,address,uint256[12],bool`;
- one vector with direct USD input `14,290,000` and USD-to-trade `13,646,177`;
- settlement remains `msg.sender`;
- no independent recipient word exists in the observed target selector layout.

Result: 5/5 natural vectors passed.

## Static gates

All local static gates passed:

- `forge build --offline --sizes`;
- `script/check_runtime_sizes.py`;
- Controller frozen storage layout;
- USD Vault frozen-prefix/append-only layout;
- Underlying Vault frozen layout;
- Underlying Vault frozen ABI;
- `forge fmt --check`;
- `git diff --check`.

Key runtime sizes remain unchanged:

| Contract | Runtime bytes | Project ceiling | Headroom |
|---|---:|---:|---:|
| `PerpController` | 22,461 | 22,500 | 39 |
| `UsdVault` | 22,673 | 24,000 | 1,327 |
| `UnderlyingPerpVault` | 11,806 | 18,000 | 6,194 |
| `PerpJuniorToken` | 14,746 | 24,000 | 9,254 |
| `PerpToken` | 14,594 | 24,000 | 9,406 |
| `BondsManager` | 13,325 | 24,000 | 10,675 |
| `PairRouter` | 10,106 | 24,000 | 13,894 |
| `Inventory` | 8,377 | 24,000 | 15,623 |

Storage and ABI locks:

- `PerpController`: frozen 84/84 entries match;
- `UsdVault`: slots 0-10 preserved, management state appended in slot 11;
- `UnderlyingPerpVault`: phase-1 prefix and phase-2 slots 5-7 match;
- `UnderlyingPerpVault` ABI: 83 entries, SHA-256 `c7eae5c0efe22100ea12ddf1c3148655548bdc8ba20c5bca30a02dba09362aea`.

## Result and remaining blockers

No new production-contract defect was found in this closure, so no `src/` modification was made.

The current code remains an audit candidate, not production-ready for unrestricted real funds. The remaining release blockers are external or decision-driven:

1. independent professional smart-contract audit;
2. formal product/security acceptance or resolution of the 19 recorded target divergences;
3. continued explicit treatment of the 3 target-public-function `UNKNOWN` rows;
4. deployment-specific Safe/Timelock/signer/Keeper/monitoring rehearsal;
5. audit remediation followed by the same full regression, high-intensity invariants, size, storage and ABI gates.

The `PerpController` has only 39 bytes of project-policy headroom. Any future production change affecting it must be accompanied by code extraction or equivalent size reduction, not an unchecked feature addition.
