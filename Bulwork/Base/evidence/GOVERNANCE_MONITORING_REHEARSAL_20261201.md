# Governance and monitoring rehearsal — 2026-12-01

## Scope

Classification: **LOCAL-CLEANROOM / BNB-DESIGN**.

This rehearsal used only repository-owned contracts, mocks, an ephemeral loopback Anvil and the local Keeper. It used no wallet, private key, signature, public-chain broadcast or real asset.

Production Solidity remained unchanged. The purpose was to validate the audit handoff's governance, Keeper, failure-handling and observability claims.

## Results

| Gate | Result |
|---|---:|
| Governance Timelock tests | 3 passed, 0 failed |
| Full governance deployment drill | 5 passed, 0 failed |
| Keeper offline unit tests | 41 passed, 0 failed, 2 opt-in integrations skipped |
| Divergence decision integrity | 19 divergences + 3 UNKNOWN consistent |
| 1000-cycle Keeper fault injection | passed |
| Opt-in loopback Anvil Keeper integration | passed |
| Preserved loopback Anvil deployment run | completed |

The first opt-in integration invocation inside the restricted sandbox could not bind a loopback port and failed with `PermissionError`. The identical test passed after granting loopback-only execution. This was an environment restriction, not a protocol or Keeper failure.

## Governance drill

The eight focused tests reconfirmed:

- only the configured Safe may propose/cancel;
- execution is permissionless only after the full delay;
- the Timelock is its own administrator;
- the one-day minimum delay cannot be bypassed through a scheduled self-call or batch;
- ownership acceptance and ProxyAdmin upgrades cannot bypass the delay;
- nine contract owners and seven ProxyAdmin owners transfer to Timelock control in the local full-stack drill;
- the emergency Keeper can pause/unpause Controller and both Underlying Vaults immediately, but cannot exercise governance powers;
- a cancelled operation cannot execute.

This proves the local design and tests, not a production Safe deployment.

## Keeper fault injection

The 1000-cycle deterministic run used seed `20261201` and passed every invariant.

| Observation | Value |
|---|---:|
| Send attempts / unique hashes | 76 / 76 |
| Confirmed receipts | 66 |
| Reverted receipts, reconciled | 10 |
| RPC failovers | 485 |
| Simulations | 2,316 |
| Process restarts | 11 |
| Ambiguous-send attempts | 1 |
| Blocked-after-ambiguous events | 20 |

Verified properties include no concurrent or duplicate send, complete receipt reconciliation, persistent ambiguous-send locking, restart safety, bounded RPC failover, and no simulation/send after deployment-attestation drift.

## Local deployment and maintenance lifecycle

The preserved Anvil run deployed 24 clean-room components on chain ID `31337`, pinned proxy and implementation codehashes, then executed and confirmed exactly four maintenance transactions:

1. Controller `rebalance()`;
2. Controller `upkeep()` for issuance;
3. Controller `upkeep()` at the stale/maturity boundary;
4. Controller `rollover()`.

The Keeper submitted one transaction at a time, confirmed each receipt, rescanned fresh state, observed one read-RPC failover and reached idle after the first rebalance. The run did not read a private key.

## Monitoring result and open item

Monitoring files were created with the expected health, Prometheus and append-only alert formats. Final state:

- pending submission: false;
- confirmed maintenance receipts: 4;
- last successful action: receipt confirmed;
- warning alerts: 4;
- final health: **degraded**, not healthy or critical.

The warnings are repeated simulations of USD Vault `upkeep()` reverting with `OpUnavailable("min size")`, selector `0xf0b62b3b`, in this local Genesis/DEX state. The Keeper currently treats only `NoOp()` as benign for USD Vault `upkeep()`. This is intentional conservatism: public evidence proves `upkeep()` reachability and some state-changing target behavior, but does not prove that every `OpUnavailable` reason is a benign no-work result.

Therefore this rehearsal does **not** add `0xf0b62b3b` to the USD upkeep allowlist. Before production, operators must choose one evidence-backed action:

1. produce target evidence that the exact `min size` branch is a normal no-work outcome, then add a reason-aware regression and classification; or
2. disable USD Vault upkeep in the production task catalog/configuration until its DEX minimum-size prerequisites are guaranteed.

Silencing the alert without evidence is not acceptable.

### Follow-up resolution

The first option was completed later on 2026-12-01. A fixed-block public Base fork probe proved
that target USD Vault `upkeep()` returns exact `NoOp()` at block `53,526,143`, while target
`rebalance()` in the same state returns `OpUnavailable("min size")`. The local Vault was corrected
at the error-priority boundary; Keeper's selector allowlist was deliberately not widened.

The repeated full local Anvil lifecycle then ended `healthy`, with zero hard errors, zero alerts,
no pending submission and the same four confirmed maintenance transactions. The replacement
evidence and exact hashes are recorded in `USD_VAULT_UPKEEP_MIN_SIZE_CLOSURE_ZH.md` and
`audit-drill-20261201-upkeep-fix/`. The original degraded artifacts below remain preserved as the
before-fix observation.

## Preserved artifacts

| Artifact | SHA-256 |
|---|---|
| `audit-drill-20261201/keeper-soak-result.json` | `4dbf8384ed5e1c7073634da66155cabcec9b1a1c32c45579ba9141750027b7b8` |
| `audit-drill-20261201/anvil-result.json` | `76cee2a7817a47c6db96a77d788123501cb9b1aafb8ffe56516bf994e8ba75ba` |
| `audit-drill-20261201/anvil-deployment.json` | `9210e363c88d4a2041ae112abc885f6ebecd5a231707f4871642a71c8848a090` |
| `audit-drill-20261201/keeper-health.json` | `969748cb218dcaf1e4206db66527effcfc04e85b36d034ef9e6a0ed4f226cc12` |
| `audit-drill-20261201/keeper-metrics.prom` | `6b5998559562e8b0d64f560550dec8cb1bc55530df53c683135e20f5c2b3437f` |
| `audit-drill-20261201/keeper-alerts.jsonl` | `d3f9192d2e37d37eaf8010d328b5235740818a1b44ec731d45a4afdddad561d7` |

The deployment addresses are ephemeral local addresses and must never be reused as a production manifest.

## Verdict

The local governance delay, authority separation, Keeper single-flight rules, RPC failover, receipt reconciliation, deployment attestation and observability behave as designed. The rehearsal is suitable audit evidence.

Production activation remains blocked by real Safe/signer/RPC/alert-channel provisioning,
independent signer review, deployment-specific attestation and an incident tabletop exercise. The
USD upkeep degraded-health item above is resolved by the separately recorded follow-up closure.
