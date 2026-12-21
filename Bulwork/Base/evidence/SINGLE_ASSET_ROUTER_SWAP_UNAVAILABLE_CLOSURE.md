# USD SingleAssetRouter `SwapUnavailable` closure

## Scope and evidence labels

This closure uses the target public ABI, public Base state at a fixed block, local Foundry forks,
and this repository's clean-room implementation. It does not read target implementation source,
modify target state, manufacture target balances, sign, or broadcast a transaction.

- **TARGET-CONFIRMED**: observed against the locked target runtime on a local fork.
- **LOCAL-CLEANROOM**: independently implemented and regression-tested here.

## Version lock

| Field | Value |
|---|---|
| Chain | Base (`8453`) |
| Fork block | `54,990,962` |
| Target router | `0x8e868c1f8f82b84a6b0d19d235d50c47b253559f` |
| Target runtime codehash | `0x33f265f8c51da59240326566d89a19548bf6ebeb9bb225cb1ab8079d701d71bf` |
| Target error | `SwapUnavailable()` |
| Error selector | `0xc9f488c6` |
| Deposit selector | `0xce999bb0` |
| Redeem selector | `0xbc944eae` |

## TARGET-CONFIRMED failure priority

The focused fork probe supplies an unhealthy local strategy and an intentionally unusable Vault
address. With `healthCheck = true`:

| Entry | Input needed to reach the guard | Exact returndata | Result |
|---|---:|---|---|
| `depositUsd(...)` | `usdMax = 1` | `0xc9f488c6` | Reverted before a Vault call |
| `redeemUsd(...)` | `notesIn = 1`, `runUpkeep = true` | `0xc9f488c6` | Reverted before `upkeep()` or another Vault call |

The unusable Vault makes the priority discriminating: a Vault-first implementation would return a
different downstream error. Both target calls instead return the four-byte
`SwapUnavailable()` selector exactly.

The fork tests are archived in
`evidence/probe-tests/SingleAssetRouterHealthTargetProbe.t.sol` and executed through
`test/differential/SingleAssetRouterHealthTarget.t.sol`.

## LOCAL-CLEANROOM alignment

Before this closure, the local runtime already reverted with `0xc9f488c6`, but it used a raw
assembly selector and omitted `SwapUnavailable()` from the public ABI. The minimal change:

1. declares `error SwapUnavailable();` in `ISingleAssetRouter`;
2. uses the typed error in the existing pre-Vault health guard;
3. preserves the successful deposit and redeem paths;
4. adds local deposit and redeem rollback checks, including an unchanged note balance.

The target and local Router error sets now both include `SafeERC20FailedOperation`,
`SlippageTooHigh`, and `SwapUnavailable`.

## Reproduction

```sh
forge test --match-path test/SingleAssetRouter.t.sol -vv
forge test --match-path test/differential/SingleAssetRouterHealthTarget.t.sol -vv
```

Expected result: local Router `7/7` and target fork `2/2` pass.
