# Long-duration local release soak

## Classification and boundary

- Evidence class: `LOCAL-CLEANROOM/BNB-DESIGN/LONG-DURATION-SOAK`.
- Tested baseline: `eb841d2246f05dcef978030fa8a0f7427938ef69`, plus the uncommitted soak harness
  described here.
- All state-changing integration work used ephemeral loopback Anvil chain ID `31337`.
- No private key was read, no signature was requested, and no public-chain transaction was sent.
- This is local implementation evidence, not `TARGET-CONFIRMED` 2Factor evidence.

## Campaign

`keeper.release_soak` combines four previously separate release gates into one resumable campaign:

1. Oracle/Controller, DEX/rebalance and PairRouter fault/atomicity suites.
2. Three deterministic full-protocol stateful-invariant seeds.
3. Three 10,000-cycle Keeper chaos sequences.
4. Two fresh 24-component deployments with frontend and Keeper execution.

The resume path accepts only Forge logs containing an explicit successful suite result, matching Keeper cycle
counts with every invariant true, and completed full-system acceptance JSON. It is intended to preserve expensive
completed work after a harness-level interruption; it cannot turn a failed artifact into a pass.

## Exact result

| Layer | Result |
|---|---:|
| Stateful seeds | `20261201`, `20261202`, `20261203` |
| Runs × depth per seed | `256 × 128` |
| Full-protocol state calls | `98,304` |
| Invariant failures / discards | `0 / 0` |
| PairRouter fault suite | `21 passed / 0 failed` |
| Underlying Vault real-component fault suite | `6 passed / 0 failed` |
| USD Vault rebalance/fault suite | `26 passed / 0 failed` |
| Keeper chaos cycles | `30,000` |
| Keeper send attempts | `2,483` |
| Keeper confirmed / reverted receipts | `2,129 / 354` |
| Keeper RPC failovers / process restarts | `14,215 / 312` |
| Ambiguous sends | exactly one attempt per seed, then persistent single-flight lock |
| Fresh full-system deployments | `2`, each with `24` components |
| Frontend state-changing transactions | `66` |
| Keeper maintenance transactions | `8` |
| Public transactions / signatures / private keys | `0 / 0 / 0` |

The invariant campaign covered pair and single-asset deposits/redemptions, direct USD Vault flows, price changes,
weekly issue transitions, Bond minting, Controller rollover, SR/JR Vault rebalances, USD Vault rebalance/upkeep,
DEX disabled/locked/no-fill states, donations and forced late failures. The checked invariants include exact token
supply accounting, locked minimum liquidity, Router dust, reserve uniqueness/value agreement and failed-operation
atomicity.

The Keeper campaign additionally exercised receipt delay, confirmed and reverted receipts, RPC transport failure,
engine restart while a transaction was pending, ambiguous submission, single-flight enforcement and proxy/codehash
attestation drift rejection.

## Reproduction

```sh
python3 -m keeper.release_soak \
  --repo-root . \
  --output-dir .keeper/release-soak \
  --invariant-runs 256 \
  --invariant-depth 128 \
  --keeper-cycles 10000 \
  --acceptance-repetitions 2
```

If a harness-level interruption occurs after successful expensive stages, repeat the same command with
`--reuse-existing`. Raw logs, individual Keeper results, manifests, frontend screenshots and transaction receipts
remain in the ignored `.keeper/release-soak/` directory. The stable machine summary is
`evidence/long-duration-release-soak.json`.

## What this does not close

- real WalletConnect relay, mobile-wallet and hardware-wallet acceptance;
- archive-RPC-only target differential probes;
- independent professional smart-contract and operational security review;
- production Safe/Timelock signer, monitoring and incident-response deployment;
- public Base deployment or real-funds readiness.
