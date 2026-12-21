# Research-only compatibility artifacts

This directory contains isolated clean-room artifacts that reproduce target-observed behavior
which is intentionally unsuitable for the hardened product contracts under `src/`.

## Target-compatible Perp reserve surface

`contracts/TargetCompatiblePerpReserveResearch.sol` reproduces the closed target reserve-management
matrix for arbitrary reserve registration, target-style manager trust, downstream token/manager
failures, and atomic rollback. It carries the on-chain marker:

```text
DEPLOYMENT_CLASS = RESEARCH_ONLY_TARGET_COMPATIBILITY
```

The artifact is deliberately outside `src/`, is not referenced by any deployment script, and must
not replace `src/perp/PerpToken.sol`. The production Perp keeps its canonical tranche/manager checks
as an explicit hardened divergence.

Reproduce the local research matrix with:

```sh
forge test --match-path test/TargetCompatiblePerpReserveResearch.t.sol -vv
```

The pinned target and hardened-product comparison commands are documented in
`evidence/TARGET_PERP_ASSET_FAILURE_COMPATIBILITY.md`.
