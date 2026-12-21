# Full-system local release rehearsal

## Classification and boundary

- Evidence class: `LOCAL-CLEANROOM/BNB-DESIGN/FULL-SYSTEM-REHEARSAL`.
- Baseline commit: `d9f4144adad34f0803e38db09107a02294703d48`, plus the uncommitted acceptance-harness
  changes reviewed in this report.
- Chain: one ephemeral loopback-only Anvil deployment, chain ID `31337`.
- No private key was read, no signature was requested, and no public-chain transaction was sent.
- This proves integration of the local clean-room system. It does not turn local-only behavior into target-confirmed
  2Factor evidence.

The rehearsal deliberately uses the isolated local chain ID. An initial attempt to combine Base chain ID `8453`
with Keeper's `local-unlocked` submission mode was rejected by the existing safety gate. The gate was preserved;
the rehearsal was moved to chain ID `31337` instead of weakening submission policy.

## What ran

The new `keeper.full_system_acceptance` entry point performs the following release drill:

```text
focused full-lifecycle and stateful tests
  -> start fresh local Anvil
  -> deploy all 24 protocol components
  -> verify proxy/code identities and write manifest
  -> execute 33 frontend wallet transactions against that deployment
  -> dry-run Keeper with one failed RPC endpoint
  -> submit and confirm rebalance
  -> advance to issue boundary and run upkeep
  -> advance to stale boundary and run upkeep + rollover
  -> verify no duplicate Controller task after confirmation
  -> stop the ephemeral chain
```

## Exact result

| Layer | Result |
|---|---:|
| Complete deployed-stack lifecycle | `3 passed / 0 failed` |
| Three-Vault funding, rollover and full exit | `1 passed / 0 failed` |
| Operational/stateful/attack suite | `13 passed / 0 failed` |
| Stateful invariant calls | `12,288`, zero invariant failures |
| Deployed components | `24`, all with runtime identity |
| Frontend protocol-wallet transactions | `4` |
| Frontend Router/DEX transactions | `15` |
| Frontend direct/Vault transactions | `14` |
| Total frontend state-changing transactions | `33` |
| Keeper submitted and confirmed transactions | `4` |
| Keeper bounded RPC failovers | `1` |
| Public transactions / signatures / private keys | `0 / 0 / 0` |
| Local-only Forge regression | `415 passed / 0 failed / 47 skipped` |

The Keeper task order was:

1. `controller_rebalance`;
2. `controller_upkeep` at the issue boundary;
3. `controller_upkeep` at the stale boundary;
4. `controller_rollover` after upkeep.

The same deployment passed Junior/Senior direct mint/redeem, Junior/Senior pair Vault deposit/redeem, USD and
underlying SingleAsset Router paths, PairRouter, DEX partial fill/refund, exact slippage failures, DEX-disabled
rollback and receipt-RPC recovery. Each frontend suite restores its Anvil snapshot before the Keeper phase.

The local regression count excludes eight target-fork-only contracts whose setup requires an archive Base RPC.
Those probes remain in the repository and in the target differential suite; they were not converted into local
passes. No local implementation assertion failed in the isolated offline run.

## Reproduction

```sh
python3 -m keeper.full_system_acceptance \
  --repo-root . \
  --output-dir .keeper/full-system-acceptance
```

The ignored output directory contains the full deployment manifest, 24 code identities, seven proxy implementation
identities, frontend machine reports/screenshots, Keeper events, transaction hashes and individual command logs.
The stable summary is `evidence/full-system-release-rehearsal.json`.

The opt-in regression form is:

```sh
RUN_FULL_SYSTEM_ACCEPTANCE=1 \
python3 -m unittest keeper_tests.test_full_system_acceptance -v
```

## Remaining release work

This closes the short deterministic release rehearsal. It does not replace:

- the planned long-duration soak with repeated price/epoch/failure transitions;
- a real WalletConnect device acceptance run;
- professional external security review;
- production signer, Safe/Timelock, monitoring and incident-response deployment.
