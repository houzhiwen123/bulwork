# Target/local DR state-construction differential

## Result

The local `vmDR = 1.060773479096730879` state is **not a FeePolicy arithmetic error and is not
created by either tested rollover**. Both the target and clean-room reserve/VM formulas match their
reported state per wei.

The first bounded divergence appears immediately after the first local post-Genesis epoch at 82k.
That operation adds tranche inventory through `mint2` without adding JR idle underlying. Repeating
the same pattern lowers JR idle-underlying share from about 66.67% at Genesis to 59.53% at the final
state. The 84k-to-80k mark then reduces the value of existing JR tranches while their
`value * volatilityMultiplier` contribution stays almost constant, lifting `vmDR` to 1.0608.

This establishes a **LOCAL CLEANROOM / BNB-DESIGN state-construction explanation**. It does not
establish that target 2Factor commonly reaches the same reserve mix. The five bounded target rows
remain between 65.20% and 73.02% JR idle underlying and between 0.9964 and 1.0038 `vmDR`.

## Evidence boundary

- Target rows use public Base state through local Foundry forks only.
- Target Controller proxy and implementation codehashes are fixed in the probe.
- One row is the exact prestate of natural transaction
  `0x69303607f150b7ccd9e3137a1e621cc18437405f7788dfc35dc122537148be44`.
- Four additional rows reuse fixed blocks from `TARGET_HIGH_VM_STATE_SURVEY`.
- No wallet, private key, signature, broadcast, `deal`, or `store` was used.
- Local rows use only this repository's clean-room contracts and the synthetic
  `80k -> 82k -> 79k -> 84k -> rollover -> 80k -> rollover` lifecycle.
- The target sample is bounded; it is not proof that no other target historical or intra-block
  state reached a comparable reserve mix.

## Formula verification

Every row independently verifies:

```text
reserveValue = idleUnderlying + sum(trancheValue)

weightedVmNumerator = idleUnderlying * 1e18
                    + sum(trancheValue * trancheVolatilityMultiplier)

jrVm = floor(weightedVmNumerator / reserveValue)
vmDR = floor(jrVm * 1e18 / targetJrVm)
```

All target and local rows match the reported `reserveValue`, `jrVm`, `subDR`, and `vmDR` per wei.
Individual tranche balances, values, value ratios, volatility multipliers, open prices, maturities,
and weighted contributions are preserved in the machine-readable JSON.

## Local lifecycle

| Checkpoint | vmDR | JR idle share | JR tranches | Interpretation |
|---|---:|---:|---:|---|
| Genesis bootstrap 80k | 0.999999998583333343 | 66.6666% | 1 | Very close to target VM |
| Mint epoch 82k | 1.008196721170005184 | 64.0124% | 2 | First row above bounded target maximum |
| Mint epoch 79k | 1.036580523105960863 | 62.8230% | 3 | Tranche-only inventory continues |
| Mint epoch 84k | 1.028024127047505960 | 59.5956% | 4 | Higher price improves tranche values |
| Rollover after 84k | 1.028024120920934398 | 60.7632% | 3 | VM improves slightly; rollover is not the jump |
| Mint epoch 80k | 1.060773479096730879 | 60.0864% | 4 | Price mark plus another tranche-only mint creates high VM |
| Rollover after 80k | 1.060773479096730879 | 59.5293% | 3 | Same aggregate VM after reallocation |

The first local row above the bounded target maximum (`1.003759218472700709`) is
`mint_epoch_82k`, before either rollover.

## Target comparison rows

| Target state | vmDR | JR idle share | JR tranches |
|---|---:|---:|---:|
| Natural SR-exit transaction prestate, block 51,820,780 | 0.996426669652229584 | 67.2420% | 1 |
| Block 52,250,000 | 0.998063048432670782 | 65.1980% | 2 |
| Block 53,243,583 | 1.003759218472700709 | 67.4795% | 3 |
| Block 54,990,962 | 1.000925651512358813 | 70.2648% | 3 |
| Block 57,015,384 | 1.001085976679671604 | 73.0189% | 3 |

Some target tranche multipliers exceed the local final tranche multipliers. The target weighted
average nevertheless remains near its target because idle underlying is a larger share of JR
reserves in these rows. Therefore tranche VM alone does not explain the difference; reserve mix is
the discriminating variable in the bounded comparison.

## Compatibility conclusion

- **Confirmed:** clean-room reserve/VM/DR arithmetic is internally exact for the observed local
  state, and the same component formula reproduces all selected target states per wei.
- **Confirmed:** the two observed local rollovers do not create the material `vmDR` increase.
- **Derived:** repeated local tranche-only minting holds JR idle underlying roughly fixed while
  increasing leveraged tranche exposure; the later price mark amplifies that composition.
- **Not confirmed:** target 2Factor historically reached the same composition or charged the same
  73%+ flash-exit fee in a natural Controller lifecycle.
- **Still a local economic risk:** the clean-room system can reach the state, so the exit-safety
  gate remains open even though this is not a FeePolicy compatibility defect.

No production contract or FeePolicy change is made by this evidence round.

## Remaining unknowns

1. Whether an unscanned target intra-block or historical state reached a comparable JR idle/tranche
   mix.
2. Whether target Vault/Router flows or operator policy naturally limit repeated tranche-only
   `mint2` accumulation.
3. Whether a target-confirmed lifecycle with the same deposits and price path would build the same
   reserve composition.

## Reproduce

```sh
forge test --offline --match-path test/GenesisDeployment.t.sol \
  --match-test testGenesisLocalDrStateConstructionDifferential -vv

FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path \
  evidence/probe-tests/TargetLocalDrStateConstructionDifferential.t.sol -vv
```

## Validation

- Target public-Base fork probe: `2 passed, 0 failed`.
- Complete `GenesisDeploymentTest`: `27 passed, 0 failed`.
- Complete offline repository suite: `38` suites, `323 passed, 0 failed, 0 skipped`.
- `forge fmt --check` for the two changed Solidity test files: passed.
- Machine-readable JSON validation with `jq empty`: passed.
- `git diff --check`: passed.
