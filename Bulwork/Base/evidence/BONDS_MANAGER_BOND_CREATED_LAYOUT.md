# BondsManager `BondCreated` event-layout closure

## Scope

This closes only the event ABI/layout difference for
`BondsManager.createBond(address,uint64,uint64)`. It uses the target's public ABI
artifact plus an event recorded while executing the target on a local fork of Base
at block `54,990,962`. It does not use target source, a wallet, a signature, a
broadcast transaction, storage cheatcodes, or a target-account balance override.

## Target observation

The public target ABI at
`/private/tmp/twofactor-target-abis-20261127/bonds_manager.json` declares:

```text
BondCreated(bytes32 indexed bondID, address underlying_, uint64 srTrancheRatio_,
            uint64 maturityDate_, address senior, address junior, uint256 openPrice)
```

The fixed-fork target execution recorded in
`evidence/round6_lazy_issue_probes.log:75` emitted:

| Field | Observed value |
|---|---|
| emitter | `0xe8c13955caED9c009fd2b335A10986407958fde3` |
| topic 0 | `0xfac2dd8c87748a58b4fff414cd12defff6d76fc0dfca0af352480a0c5a8190c9` |
| topic 1 | `0xff73192993e9aaaf7db24d86d5156c9c9eac5bfeadff2a6ffc2fd3bd8e74181b` (bond ID) |
| topic count | `2` |
| data words | `6`: `underlying`, `srTrancheRatio`, `maturityDate`, `senior`, `junior`, `openPrice` |

The raw data decodes exactly as:

```text
(
  0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf,
  500000000000000000,
  1796929200,
  0x1b33Fea0a5f8685Cba207A2aC06426427FE2d2B1,
  0xe027B0A154347546cfFDa5cbcb71A61038738538,
  74829406457960000000000
)
```

The event signature hash is unchanged regardless of indexed flags. The decisive
layout evidence is therefore the one indexed argument (`bondID`) and the six
ABI-encoded words in data.

## Clean-room correction

The local event previously indexed both `bondID` and `underlying_`, yielding three
topics and only five data words. The local declaration now indexes only `bondID`.
`testCreateBondEmitsTargetBondCreatedLayout` records the local log and asserts the
two-topic / six-word layout and every decoded value.

## Evidence level and bounded public-RPC check

Status: **TARGET-CONFIRMED on fixed local Base fork, ABI-confirmed**.

During this closure, bounded public Base log requests were also attempted against
the target address and signature topic. The official public endpoint rate-limited
the broad request; the fallback provider returned no event in its newest
40,000-block window. No natural historical transaction hash is claimed here. That
absence does not weaken the fork observation, but it means this report does not
mislabel the result as a historical-receipt replay.

## What this does and does not close

- Closed: target event signature, indexed fields, data-field order, and local ABI
  encoding for successful `createBond`.
- Already covered elsewhere: return shape and bond-ID construction.
- Not newly inferred: authorization, invalid parameters, oracle failures, clone
  failure behavior, or all deployment-era initializer behavior.
