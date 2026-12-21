# Audit readiness handoff

## Candidate scope

The smart-contract audit candidate is the local clean-room protocol under `src/`, with deployment and lifecycle
construction under `script/`. Keeper and frontend are separate operational review scopes; their tests support the
system handoff but do not replace a contract audit.

Current tested baseline before this handoff is
`eb841d2246f05dcef978030fa8a0f7427938ef69`, plus the focused long-duration soak harness and evidence commit that
will follow this document.

## Reproducible gates

- local-only Forge regression, excluding explicitly archive-RPC-only target probes;
- `forge fmt --check` and `git diff --check`;
- `forge build --sizes` plus `script/check_runtime_sizes.py`;
- Controller, Underlying Vault and USD Vault storage-layout checks;
- frozen Underlying Vault ABI check;
- frontend release-candidate checks;
- Keeper unit tests and opt-in local Anvil acceptance;
- `keeper.release_soak` multi-seed protocol/Keeper/full-deployment campaign.

The durable results are indexed by `evidence/README.md`, including:

- `FULL_SYSTEM_RELEASE_REHEARSAL.md`;
- `LONG_DURATION_RELEASE_SOAK.md`;
- `RELEASE_CANDIDATE_HARDENING_PHASE1.md`;
- `RELEASE_CANDIDATE_HARDENING_PHASE2.md`;
- the target/local behavior classification and function-coverage reports.

## Known boundaries reviewers must not miss

1. Local evidence is not target-confirmed evidence. Archive-RPC target probes remain a distinct suite.
2. `PerpController` is `22,461` runtime bytes against the project's `22,500` internal ceiling, leaving only
   `39` bytes. Functional fixes must not be added there without a measured split or external module.
3. Real WalletConnect relay/mobile/hardware-wallet acceptance remains `NOT_ACCEPTED`; synthetic and injected
   EIP-1193 providers are not a substitute.
4. Local Safe/Timelock, Keeper, monitoring and fault-injection drills exist and are indexed in
   `evidence/GOVERNANCE_MONITORING_REHEARSAL_20261201.md`. No public Base deployment, production Safe,
   production signer, real alert channel or production incident drill is claimed.
5. Intentional clean-room safety deviations and target `UNKNOWN` branches must stay visible in the target/local
   classification table; they must not be relabelled as exact compatibility.
6. The untracked `docs/diagrams/` directory is user-owned and outside this audit handoff commit.

## Release decision

Passing the local and long-duration gates makes this code suitable for independent professional review. It does not
make it suitable for real funds. A production release still requires audit findings to be remediated and retested,
real-device wallet acceptance, production governance/signing/monitoring deployment, and a capped canary rollout with
an explicit emergency-stop plan.
