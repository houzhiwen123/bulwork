# Target direct `mint2` archived-coverage decision

## Result

**No natural direct target `mint2` transaction is present in the bounded existing evidence set.**
Accordingly, no target transaction was invented, no broad chain scan was started, and no
TARGET-CONFIRMED composition claim is made for direct `mint2`.

This closes the present work item with the only defensible status:

```text
Natural direct mint2 lifecycle prevalence: UNKNOWN
```

## Bounded inventory reviewed

The review was limited to repository evidence, probe sources, JSON records, and the existing
`raw-logs.tar.xz` inventory. It did not query new transaction history or inspect target source.

| Existing material | What it contains | Classification for this question |
|---|---|---|
| `TARGET_NATURAL_LIFECYCLE_COMPOSITION_DIFFERENTIAL.*` | Five exact-prestate natural Vault/Router transaction replays | TARGET-CONFIRMED, but all relevant Controller legs are flash mint/redeem paths, not direct `mint2` |
| `UNDERLYING_PERP_VAULT_PHASE2_REBALANCE.*`, `UNDERLYING_SINGLE_ASSET_ROUTER_PHASE1.*`, PairRouter records | Historical Vault/Router flows | TARGET-CONFIRMED product paths; Controller calls are `flashMint2` / `flashRedeem2` |
| `CONTROLLER_PROBES_2.md` mint2 trace examples | Registered latest-Bond tranche deposit then `mint2` | SYNTHETIC FORK, not a natural historical transaction |
| `probe-tests/ControllerProbe.t.sol::_mint2FromRegisteredBond` | Explicitly calls `deal(CBBTC, USER, amount)`, deposits into BondsManager, then invokes `mint2` | SYNTHETIC FORK; excluded from natural-lifecycle inference |
| `round15-probes/Round15ControllerGapProbe.t.sol` | Locally deposits into a latest Bond before a single-side `mint2` probe | SYNTHETIC FORK; excluded from natural-lifecycle inference |
| `raw-logs.tar.xz` existing inventory | Version and rounds 6–8 raw logs | No version-locked natural direct-`mint2` transaction vector in the archive index |

The synthetic probes remain useful for interface, rounding and error behavior; they cannot answer
whether real target users commonly accumulate tranche-only Junior exposure.

## Consequence for the composition question

The bounded natural evidence proves the sampled Vault/Router flows change Junior idle cbBTC rather
than the Junior tranche basket. The local high-VM construction uses repeated tranche-only `mint2`.
The missing direct-natural vector means the following statement remains unproven:

> Target users or target-integrated products commonly construct the same tranche-heavy JR reserve
> composition as the local synthetic multi-epoch path.

It would be incorrect to turn the absence of an archived vector into “target never uses `mint2`.”

## Stop rule

No additional search is authorized by this evidence round. If a future decision needs this fact,
the next probe must begin from a **separately supplied, already known public transaction hash**
whose top-level or decoded Controller call is direct `mint2`. It must replay at its exact prestate,
record transaction index and the full pre/post JR composition, and remain clearly separated from
synthetic fork construction.

No production contract, FeePolicy, economic parameter, target storage, balance, wallet, signature
or broadcast was used or changed.
