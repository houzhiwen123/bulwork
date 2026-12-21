# Target Perp asset-failure compatibility

## Verdict

The target behavior is now closed for the tested invalid-asset matrix, but the clean-room
implementation is intentionally **not** marked 1:1. The target Perps trust addresses and managers
far more than the local `PerpToken` does. Matching the target exactly would remove existing
defense-in-depth checks and make malformed reserve rows persist or poison later `reserves()` /
`recover()` calls.

This is therefore classified as **TARGET-CONFIRMED / LOCAL-HARDENED-DIVERGENCE**, not as an
unexplained `UnexpectedAsset()` gap and not as `EXACT_1_TO_1`.

## Version lock and boundary

| Item | Value |
|---|---|
| Chain / block | Base `8453` / `54,990,962` |
| Perp SR proxy / implementation | `0x4be28E7597A928835245a10E9161E0c44687b70b` / `0x96fC14b136300f9136C0d589Ed7a787B66571574` |
| Perp SR proxy / implementation codehash | `0x8e01b75f6fea2f350c20251d68f1da319eb892dc96fcacdcc9c7700af40e82a0` / `0x1d57fb7d55c334bb60b1a6cf666790a5e3e95d24ea6044a1a70a5e5762ce1a53` |
| Perp JR proxy / implementation | `0x8cd04668292dC32F519972495C179E4f02C0e8AB` / `0x8e9ED1138060434E56A5f7965017391C93631529` |
| Perp JR proxy / implementation codehash | `0x3c1c15d9fd1529b7c8045877a581eb564b0797bb1d2e21453c140b0338f023b0` / `0xa34e6fcb0bf4e6b4ad9978a870df69fd9adb607f572e2cfad291c12c093d0ebb` |
| BondsManager | `0xe8c13955caED9c009fd2b335A10986407958fde3` |
| Underlying | `0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf` |
| Original evidence baseline | `37e4b8183f1a31f6b84b012812b9ec2a1c1ad639` |
| Research-artifact baseline | `d59bbf468dcc4b51fd94eabe0a155505cc3ad824` |

All target calls use a local Foundry fork backed by public read-only Base RPC. No wallet, private
key, signature, broadcast, target storage mutation, `deal`, or target-account balance fabrication
is used. Synthetic tranche contracts exist only on the local fork to distinguish downstream target
failure branches.

## Exact behavior matrix

| Entry | Input / priority | Target result | Local result | Classification |
|---|---|---|---|---|
| SR/JR `registerTranche` | random caller + invalid address | `UnauthorizedCall()` `0x7bf6a16f`; state unchanged | same authorization priority | exact for auth |
| SR/JR `registerTranche` | Controller + zero, EOA, underlying or opposite Perp | succeeds, returns `true`; zero/EOA can make `reserves()` unreadable | rejects before registration (`InvalidTranche()` or empty downstream decode failure) | local hardened divergence |
| SR/JR `registerTranche` | Controller + canonical unregistered tranche | succeeds, returns `true`, appends row | succeeds after canonical validation | compatible happy path |
| SR/JR `transferReservesTo` | random caller | `UnauthorizedCall()` | same | exact for auth |
| SR/JR `transferReservesTo` | zero/EOA token row | delegates to token call; `SafeERC20FailedOperation(address)` `0x5274afe7` | rejects during canonical validation | local hardened divergence |
| SR/JR `transferReservesTo` | canonical unregistered token, amount `0` | succeeds, emits two logs, final reserve list unchanged | succeeds only because canonical validation passes | compatible tested boundary |
| SR/JR `transferReservesTo` | canonical unregistered token, amount `1` with zero balance | reaches token and returns `ERC20InsufficientBalance` `0xe450d38c` | returns `UnregisteredTranche()` before the token call | local hardened divergence |
| JR `transferReservesTo` | cbBTC supplied as a tranche row, amount `0` | succeeds and auto-registers cbBTC as a fourth reserve row with balance `271,549,615` | rejects cbBTC as a tranche | local hardened divergence |
| JR `transferReservesTo` | underlying transfer succeeds, later invalid tranche fails | later `SafeERC20FailedOperation`; final balances/reserves fully roll back | rejects before executing this target order | different priority, both atomic |
| SR/JR `handleTransferReservesIn` | zero, EOA or cbBTC as tranche | empty revert | rejects through stricter validation (selector can differ) | local hardened divergence |
| SR/JR `handleTransferReservesIn` | synthetic tranche reports foreign/no-code manager | empty revert; state unchanged | `InvalidTranche()` before registration/recovery | local hardened divergence |
| SR/JR `handleTransferReservesIn` | synthetic tranche reports configured manager + invalid bond | `UnexpectedAsset()` `0x59102332`; state unchanged | `InvalidTranche()` before manager redemption | local hardened divergence |
| SR/JR `handleTransferReservesIn` | canonical unregistered tranche, amount `0` | succeeds; transient registration is cleaned; two logs | succeeds after canonical validation | compatible tested boundary |
| SR/JR `recover` | random caller | `UnauthorizedCall()` | same | exact for auth |
| SR/JR `recover` | natural pinned reserve state | succeeds, returns `false`, six logs, final reserve state unchanged | existing natural recovery tests cover valid rows | compatible tested path |
| SR/JR `recover` | foreign manager row previously registered | empty revert after six recorded internal logs; final state is atomic | state cannot be constructed through local public registration | local safety difference |
| SR/JR `recover` | configured manager + invalid bond row previously registered | `UnexpectedAsset()` after six recorded internal logs; final state is atomic | state cannot be constructed through local public registration | local safety difference |
| JR `bondDepositsForRollover` | empty deposits + arbitrary manager | succeeds, one final balance-sync event | succeeds and ignores manager for empty array | exact |
| JR `bondDepositsForRollover` | non-empty + random caller | `UnauthorizedCall()` before manager use | same auth priority | exact for auth |
| JR `bondDepositsForRollover` | latest bond + no-code manager | empty revert; state unchanged | `InvalidBondsManager()` before external call | local hardened divergence |
| JR `bondDepositsForRollover` | invalid bond + configured manager | `InvalidBond()` `0x280a887c` | local canonical validation rejects through a different local error path | local hardened divergence |

`UnexpectedAsset()` is therefore a narrow downstream invalid-bond outcome in the tested
`handleTransferReservesIn` / `recover` paths. It is not a generic target asset-validation error.

## Atomicity

Every failed target vector retained:

- the complete reserve fingerprint;
- Perp cbBTC balance;
- recipient cbBTC balance.

Foundry may record logs emitted by nested calls before a low-level call reverts. Those logs are not
durable EVM logs. The probe separately verifies final state rollback and does not misclassify
recorded subcall traces as committed events.

## Reproduction

```sh
FOUNDRY_TEST=evidence/probe-tests \
BASE_RPC_URL=https://mainnet.base.org \
forge test --match-path evidence/probe-tests/PerpUnexpectedAssetTargetProbe.t.sol -vv

forge test --match-path test/PerpAssetFailureDivergence.t.sol -vv
```

Expected results:

- target pinned matrix: `11 passed / 0 failed`;
- research-only target-compatible matrix: `9 passed / 0 failed`;
- local hardened-difference matrix: `7 passed / 0 failed`;
- affected production Perp group: `42 passed / 0 failed`.

## Research-artifact closure

The compatibility decision is now implemented as two deliberately separate artifacts:

| Role | Artifact | Result |
|---|---|---|
| Target-behavior research | `research/contracts/TargetCompatiblePerpReserveResearch.sol` | reproduces the closed reserve-management matrix |
| Research regression | `test/TargetCompatiblePerpReserveResearch.t.sol` | `9 passed / 0 failed` |
| Hardened product | `src/perp/PerpToken.sol` and `src/perp/PerpJuniorToken.sol` | unchanged; retains canonical tranche/manager checks |

The research contract carries the explicit marker
`DEPLOYMENT_CLASS = RESEARCH_ONLY_TARGET_COMPATIBILITY`, is outside `src/`, and is not referenced by
deployment scripts. Its runtime is `7,155` bytes in the current artifact. File hashes are:

- research contract SHA-256: `3f1889187e7a672aa915ea8b60664dee77c884b8defe69b92d349581bc3952e0`;
- research regression SHA-256: `9195315a80cc7576b5faa709d26ee2e4176f1324c85aea32523c5dc5a53f2bfc`.

This closes the engineering decision without changing the public product ABI, Controller storage,
or production reserve semantics. It does **not** claim that the research artifact reproduces the
entire Perp token; its scope is only the closed reserve-management and failure matrix above.

## Compatibility decision

The project adopts both legitimate outcomes without conflating them:

1. **Exact research compatibility:** the separately named research artifact permits target-style
   registration and manager trust for controlled compatibility study.
2. **Hardened product behavior:** retain the present canonical manager/tranche checks and document
   these functions as deliberate safety divergences from 2Factor.

Removing the checks from the only production implementation would broaden the attack surface and
is not treated as an automatic “minimal compatibility fix.”

