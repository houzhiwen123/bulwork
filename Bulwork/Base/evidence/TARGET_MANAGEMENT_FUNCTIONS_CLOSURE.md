# Target management-function closure

## Verdict

The 19 formerly missing public-function rows are now implemented and covered by fixed target probes plus local
regressions. This closure is about public behavior. It does **not** claim that the clean-room USD Vault can be used as
a drop-in implementation for the live target proxy: the older clean-room deployment froze `perpSr` and `underlying`
in the opposite application-slot order, so that pre-existing local storage order was deliberately preserved.

Evidence classes:

- `TARGET-CONFIRMED`: public Base state or a fresh proxy/runtime using the public target implementation.
- `LOCAL-CLEANROOM`: the independently written implementation and local proxy tests.
- `TARGET/LOCAL DIFFERENTIAL`: target public state was reconstructed with local mocks; no target storage or account
  balance was modified.

## Version lock

| Component | Proxy | Implementation | Runtime codehash |
|---|---|---|---|
| USD Vault | `0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3` | `0xF85EE52a320F2B8CF4E670cd40D8218519FDaACF` | `0x8154d40af93b7d547f9f706103bf7c5a794e8f19c24e04710b4e72d463d780a4` |
| Perp SR | `0x4be28E7597A928835245a10E9161E0c44687b70b` | `0x96fC14b136300f9136C0d589Ed7a787B66571574` | `0x8e01b75f6fea2f350c20251d68f1da319eb892dc96fcacdcc9c7700af40e82a0` |
| Perp JR | `0x8cd04668292dC32F519972495C179E4f02C0e8AB` | `0x8e9ED1138060434E56A5f7965017391C93631529` | `0x3c1c15d9fd1529b7c8045877a581eb564b0797bb1d2e21453c140b0338f023b0` |

Primary pinned block: Base `54,990,962`. Historical `maxAcceptableTerms()` vectors: `53,480,533` and
`53,491,334`.

## Closed entries

| Contract | Entries | Result |
|---|---|---|
| Perp SR / JR | `init(string,string,address,address)` on both variants | Metadata, owner, underlying, Controller, underlying decimals, zero dependencies and replay protection match the target runtime. |
| USD Vault initialization / ERC20 | `ONE`, `init`, `burn`, `burnFrom` | Defaults, dependency derivation, approval order, locked initializer, standard ERC20 burn/allowance behavior and empty metadata match. |
| USD Vault read surface | `keeper`, `paused`, `oracleDeviationPerc`, `maxAcceptableTerms` | Fresh defaults match; mint and redeem historical terms match exactly at the unit level. |
| USD Vault operations | `pause`, `unpause` | Keeper-only. Paused deposit/redeem/rebalance/upkeep return `EnforcedPause()`; burn and transfer remain available. |
| USD Vault setters | `updateDexStrategy`, `updateHealthCheckParams`, `updateKeeper`, `updateOpLimits`, `updateOracleDeviationPerc`, `updateSessionParams`, `updateTargetDR` | Owner-only authorization, zero-address behavior, percentage/range boundaries, DEX health error and allowance rotation match. |

## Exact target rules fixed in this round

- All seven configuration setters are owner-only. A non-owner receives
  `OwnableUnauthorizedAccount(address)` (`0x118cdaa7`).
- `pause()` and `unpause()` are keeper-only. An invalid caller receives `UnauthorizedCall()` (`0x7bf6a16f`).
- `updateKeeper(address(0))` is allowed.
- An unhealthy DEX is rejected with `OpUnavailable("strategy")`; a zero DEX fails as a call to a non-contract.
- Health-check deviation bounds allow exactly `1e18`; flash fee bounds require values strictly below `1e18`.
- Session frequency must be nonzero, offset must be below frequency, and deployment velocity may equal `1e18`.
- `targetDR` must be inside the inclusive range and the range must be ordered.
- Oracle deviation must be strictly between `-1e18` and `1e18`.
- The five-argument Vault initializer derives cbBTC and Perp SR from Controller, checks token decimals, approves
  Controller before checking/approving DEX, assigns owner and keeper to the caller, and cannot be replayed.
- Perp SR/JR initializers accept zero underlying or Controller exactly as observed; subsequent calls that depend on
  those addresses can still fail.
- Mint-direction acceptable terms use the executable underlying capacity as `minTokenInAmt`, then apply the signed
  oracle deviation to its USD value for `maxTokenOutAmt`. Redeem-direction terms net the maximum underlying by the
  flash-redeem fee before applying the lower oracle deviation. Both historical vectors match exactly.

## Errors and pause priority

| Condition | Target/local result |
|---|---|
| initializer replay | `InvalidInitialization()` / `0xf92ee8a9` |
| invalid owner caller | `OwnableUnauthorizedAccount(address)` / `0x118cdaa7` |
| invalid keeper caller | `UnauthorizedCall()` / `0x7bf6a16f` |
| invalid percentage | `InvalidPerc()` / `0xcdc62692` |
| invalid session definition | `InvalidParamDefn()` / `0xd126d255` |
| invalid DR range | `InvalidRange()` / `0x561ce9bb` |
| unhealthy DEX | `OpUnavailable("strategy")` / `0xf0b62b3b` |
| paused user/system operation | `EnforcedPause()` / `0xd93c0665` |
| repeated `initDeposit` while paused | `VaultInitialized()` / `0x13056cf1` |

## Reproduction

```sh
BASE_RPC_URL=<public Base archive RPC> forge test \
  --match-path test/differential/TargetManagementFunctionsProbe.t.sol -vv

BASE_RPC_URL=<public Base archive RPC> forge test \
  --match-path test/differential/UsdVaultManagementDifferential.t.sol -vv

forge test --offline --match-path test/UsdVaultManagement.t.sol -vv
```

Source evidence and regressions:

- `evidence/probe-tests/TargetManagementFunctionsProbe.t.sol`
- `test/differential/TargetManagementFunctionsProbe.t.sol`
- `test/differential/UsdVaultManagementDifferential.t.sol`
- `test/UsdVaultManagement.t.sol`

Final verification:

- Target runtime probes: `5/5` passed.
- Local initializer, authorization, parameter, pause and burn regressions: `8/8` passed.
- Historical target/local `maxAcceptableTerms()` differentials: `2/2` passed exactly.
- Affected pre-existing USD Vault, PairRouter, Inventory and Perp regressions: `101/101` passed.
- Targeted runtime sizes: USD Vault `22,716` bytes; PerpToken `14,594` bytes; PerpJuniorToken `14,746` bytes.
- The Controller source was not changed; its tracked runtime remains `22,461` bytes.
- USD Vault frozen application slots `0-10` are unchanged; keeper and oracle-deviation state are appended in slot `11`.

No wallet, private key, signature or broadcast transaction was used.
