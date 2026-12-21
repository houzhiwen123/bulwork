# Target admin and ABI closure

## Scope

This closure uses only public Base state on a local Foundry fork and local clean-room code. It does
not use wallets, private keys, signatures or broadcast transactions.

- Chain ID: `8453`
- Pinned block: `54,990,962`
- Clean-room base: `e973d2330902ccd13bc632dc64277f8447018845`
- Ownership target probe: `TargetOwnershipMatrixProbe`, `2/2`
- Setter target probe: `TargetAdminSetterMatrixProbe`, `4/4`
- Initializer target probe: `TargetInitializerMatrixProbe`, `6/6`

The proxy/implementation identities were already frozen in `evidence/reviewer_fork_versions.log`.
The implementations directly exercised in this round are:

| Component | Target proxy | Target implementation | Implementation codehash |
|---|---|---|---|
| Controller | `0x682F3a053B0260daD4EbEee3924B1618B330A200` | `0x16e324BAe2098317477129a5E71f770bFf51f02a` | `0xc18d3bcb6fb9e0f54b93f7d431901e13ee879a86502da786841e2f12d9606e31` |
| FeePolicy | `0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8` | `0x9CEfc3cF756C6b2a7568B0539c956f1DD5691900` | `0x2147e3a9366e8e48e04b2827d3e646c80c4adbe14cac06f490f9dc057ec4a755` |
| BondIssuer | `0xc56CCbF6219B780c879544FEe0404bD3B49fEBB0` | `0xE024Bd4967185456df3dE7D2365919B5fb89763B` | `0x2a5e0beeb8cdfd88b98395e5e11dccdb915a7be3f8e5e9502819aaa67864cbe8` |
| BondsManager | `0xe8c13955caED9c009fd2b335A10986407958fde3` | `0x427758ed7ba97d3602125f957CD9e6716fddAaC2` | `0xb2318665f51d6ea433c3f7ac358765d48a4dace3da3e708bdaa94f54ef6a16c6` |
| Tranche | dynamic instances | `0xA901011D8BC1068468877788DF33CF676aF5f1B0` | `0xd8157de39f1f51943d42e82d4bd0209f972b9d029e968d1e5b6a9cbbaec02914` |
| Perp SR | `0x4be28E7597A928835245a10E9161E0c44687b70b` | `0x96fc14b136300f9136c0d589ed7a787b66571574` | `0x1d57fb7d55c334bb60b1a6cf666790a5e3e95d24ea6044a1a70a5e5762ce1a53` |
| Perp JR | `0x8cd04668292dC32F519972495C179E4f02C0e8AB` | `0x8e9ed1138060434e56a5f7965017391c93631529` | `0xa34e6fcb0bf4e6b4ad9978a870df69fd9adb607f572e2cfad291c12c093d0ebb` |
| USD Vault | `0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3` | `0xf85ee52a320f2b8cf4e670cd40d8218519fdaacf` | `0x8154d40af93b7d547f9f706103bf7c5a794e8f19c24e04710b4e72d463d780a4` |

## Exact closures

### Ownership

The target uses `Ownable2Step` for Controller, FeePolicy, BondIssuer, BondsManager, Perp SR and
Perp JR. USD Vault and Tranche use direct `Ownable`.

The matrix fixes:

- unauthorized caller and exact `OwnableUnauthorizedAccount(address)` argument;
- pending-owner cancellation with `transferOwnership(address(0))` on two-step contracts;
- pending owner, acceptance and renunciation state;
- `OwnershipTransferStarted` and `OwnershipTransferred` topic layout and ordering;
- direct-ownable zero new owner rejection with `OwnableInvalidOwner(address)`.

This closes 36 previously unknown public ownership rows.

### ABI

Four strict ABI mismatches were corrected:

| Function | Target ABI now matched locally |
|---|---|
| `BondsManager.bondsData(bytes32)` | ten expanded return words |
| `UsdVault.eqDRRange()` | two expanded `uint96` values |
| `UsdVault.underlyingUnitAmt()` | `view returns (uint96)` |
| `UsdVault.usdUnitAmt()` | `view returns (uint96)` |

Both target contract groups now have full function ABI equality: BondsManager `40/40`, USD Vault
`69/69` (the Vault still has two explicitly local-only initializer overloads).

### Setters

The target matrix closes exact owner, success, error-selector and state boundaries for all tested
setters. Local production now exactly matches these six rows:

- BondIssuer `updateBondConfig`: ratio `WAD - 1` succeeds, `WAD` is `InvalidPerc()`, maturity `0`
  succeeds;
- BondIssuer `updateIssuanceTimingConfig`: interval `0` is invalid, offset equal to interval
  succeeds, offset greater than interval is invalid;
- BondsManager `removeIssuer`;
- FeePolicy `updateAumFeePerc`, `updateProtocolFeeConfig`, `updateRebalanceParams`.

### Tranche initialization

The clean-room Tranche now matches the target initializer and metadata behavior:

- name: `<underlying name> <Senior|Junior> <maturity> 0x<low 16 bits of bondID>`;
- symbol: `<underlying symbol>-<SR|JR>-0x<low 16 bits of bondID>`;
- decimals are read from the current Bond underlying returned by `manager.data(bondID)`, not from
  the separate metadata address supplied to `init`;
- replay and zero manager/underlying error selectors match.

## Confirmed production divergences

These entries are no longer `UNKNOWN`. Target behavior is proven, but the production clean-room
implementation intentionally differs.

| Component / entry | Target behavior | Production behavior |
|---|---|---|
| BondIssuer `init` | accepts zero dependencies; zero ratio/maturity/offset bootstrap | rejects zero dependencies and installs the local operating profile |
| BondsManager `init` | accepts zero tranche implementation | rejects zero implementation |
| BondsManager `addAsset` | accepts address zero | rejects address zero |
| BondsManager `addIssuer` | accepts address zero | rejects address zero |
| BondsManager `updateOracle` | writes an unregistered asset | requires registered asset |
| BondsManager `removeAsset` | retains the stale oracle mapping | clears the mapping |
| Controller `init` | accepts zero dependencies; starts at bootstrap defaults | validates dependencies and installs local deployment defaults |
| FeePolicy `init` | shared default fee hash `0x5198658f…99b9`, lag `30`, fee collector is initializer caller | installs the local configured policy profile |
| FeePolicy `updateFeeParams` | accepts impact above WAD and a rising left edge | rejects unsafe extrapolation configurations |
| USD Vault `updateSwapper` | can authorize address zero | rejects address zero |

The nine previously documented Perp reserve hardening entries are also classified as
`CONFIRMED_DIVERGENCE`, not evidence gaps.

## Initializer target defaults

| Component | Fresh target defaults |
|---|---|
| BondIssuer | ratio `0`, maturity `0`, interval `604800`, offset `0` |
| BondsManager | empty assets; zero tranche implementation is accepted |
| Controller | system ratio `3e18`, JR VM `1.33e18`, cap `uint256.max`, cleanup `0`, maturity `1`, reserve floor `0/0`, rebalance `86400/0/0`, both pauses false |
| FeePolicy | SR/JR fee hash `0x5198658fe0b1ecae333a30d2696faa46b2b177d796c33f75f3f4748b996199b9`; base `0`, flash base `0.5%`; debasement `30 / [0.5%,2.5%]`; fee collector = initializer caller |
| Tranche | metadata and error behavior described above |

This proves that target initialization and the target's later production configuration are two
separate deployment steps. The old local implementation had combined them.

## Coverage result

The 395 target public rows are now classified as:

| Status | Count | Meaning |
|---|---:|---|
| `EXACT_1_TO_1` | 373 | exact within the pinned evidence matrix |
| `CONFIRMED_DIVERGENCE` | 19 | target known; production intentionally differs |
| `UNKNOWN` | 3 | direct `mint2` natural history and two PairRouter unknown signatures |

Exact coverage is `373 / 395 = 94.4%`. This is public-function behavior coverage, not a claim of
source, bytecode, storage-layout or production-security equivalence.

## Final verification

- Target fork probes: ownership `2/2`, setters `4/4`, initializers `6/6`.
- All `508` discovered tests across `71` test contracts passed in seven disjoint groups with zero
  remaining skips; the eight normally gated Planner/Policy surveys were explicitly rerun with
  `DIFF_SURVEY=1`.
- Production `forge build --skip test --sizes` passed. Controller runtime is `22,461` bytes and USD
  Vault runtime is `22,673` bytes.
- Controller storage is frozen at `84/84`; USD Vault and Underlying Vault storage guards and the
  `83`-entry Underlying Vault ABI guard passed.
- `forge fmt --check`, Python/JSON validation and `git diff --check` passed.

One-process `forge test` compilation is not claimed: compiling every test contract in a single Solc
0.8.24 unit raises a Yul stack-depth exception. Production compilation and all seven disjoint test
groups compile and pass, so the grouped result is the authoritative regression gate for this round.

## Reproduction

```sh
BASE_RPC_URL=https://mainnet.base.org forge test --match-contract TargetOwnershipMatrixProbe -vv
BASE_RPC_URL=https://mainnet.base.org forge test --match-contract TargetAdminSetterMatrixProbe -vv
BASE_RPC_URL=https://mainnet.base.org forge test --match-contract TargetInitializerMatrixProbe -vv
forge test --match-contract BondIssuerAdminCompatibilityTest -vv
forge test --match-contract TrancheInitializationCompatibilityTest -vv
```

Machine-readable evidence: `evidence/target-admin-abi-closure.json`.
