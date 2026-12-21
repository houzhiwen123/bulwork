# FeePolicy production profile decision

Date: 2026-11-29

Decision: use the target's later operating profile observed at Base block `54,990,962`, not the target initializer defaults.

## Approved values

- SR and JR ordinary base fee: `0`.
- SR and JR flash base fee: `0`.
- SR/JR fee configuration hash: `0xc7a784edb4669a4107c6f7110cb5504c4eecb13a75ec19af1c44a97396920b4a`.
- SR Funding: lag `168`, TVL bounds `[13689300000000, 1642710500000000]` WAD.
- JR Funding: lag `168`, TVL bounds `[4544800000000, 547570200000000]` WAD.
- SR/JR AUM fee: `0`.
- Protocol max operation fee: `0`.
- Protocol collector: the production governance Safe role, applied through the Timelock during deployment.

The complete curve coordinates and version lock are in `config/fee-policy-2factor-live-54990962.json`. The manifest is historical and pinned; it is not a claim about the target's current live configuration.

## Implementation result

The production `FeePolicy` already initialized to the approved later operating profile. No production Solidity change was required. A new regression test reads both fee structs and both Funding structs from a fresh proxy and locks:

- exact SR/JR configuration hash;
- zero ordinary and flash base fees;
- exact lag and TVL bounds;
- zero AUM and protocol percentages.

Focused verification:

```text
FeePolicyTest: 9 passed, 0 failed, 0 skipped
testDefaultConfigurationMatchesPinnedTargetLiveProfile: PASS
```

The target initializer itself remains a documented `CONFIRMED_DIVERGENCE`: it starts with a different temporary profile. The chosen production outcome matches the target's later operating configuration, while deployment remains independent and guarded.
