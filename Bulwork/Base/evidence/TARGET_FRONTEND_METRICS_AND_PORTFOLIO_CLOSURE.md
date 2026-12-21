# Target frontend metrics and natural Portfolio closure

## Scope and safety boundary

This evidence closes the target frontend semantics for current Senior APY, Junior 7-day exposure, chart time ranges, and three non-zero Portfolio rows. It used only the public 2Factor API, public Base RPC, and a local headless browser. No target source or bundle was read. No private key, signature, transaction broadcast, wallet balance fabrication, or target storage mutation was used.

## Exact metric behavior

| Item | Target-confirmed behavior | Evidence |
|---|---|---|
| Senior current APY | `dailyRate = signedFundingAmount / SR reserve`; display is `((1 + dailyRate)^365.25 - 1) * 100`, formatted with two decimals. Seven positive, negative, zero, and rounding-discriminating states matched exactly. | `frontend/fixtures/target-apy-rounding-probes.json` |
| Junior 7D exposure | Time-weighted mean of the piecewise-constant `perpJrVM` state over exactly seven days. The state at or before the window start seeds the interval; an event at the current endpoint has zero duration. Five controlled states matched exactly. | `frontend/fixtures/target-chart-formula-probes.json` |
| 1M/3M/6M/1Y | The anchor is the latest history event, the cutoff is inclusive, and the target uses JavaScript calendar subtraction (`Date.setMonth` / `Date.setFullYear`), including month-end overflow semantics. | `frontend/fixtures/target-range-boundary-probes*.json` |
| ALL | No cutoff. | same fixtures |

The clean-room frontend implementation and regression tests now use those exact rules in `frontend/src/chart-data.js` and `frontend/tests/chart-data.mjs`.

## Natural public Portfolio evidence

Two naturally funded public addresses were observed read-only:

- `0x5A42a1667D2e9656e364385fB1B982faD805cdCa`: non-zero Perp JR and Perp SR.
- `0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b`: non-zero fixed-term tranche positions, including a mature JR tranche.

The exact public inputs and target-displayed outputs were:

| Position | Exact integer BTC claim | Target BTC display | Target USD display |
|---|---:|---:|---:|
| Perp JR | 89,091 sat | `0.00089 BTC` | `$53.33` |
| Perp SR | 140,458 sat | `0.00140 BTC` | `$84.08` |
| Mature `cbBTC-JR-0xb557` | 81,307 sat | `0.00081 BTC` | `$48.67` |

The clean-room integer model matched all three displayed rows at public Base block `63,876,596`, with target Oracle price `59861022318050000000000` WAD. Perp claim candidates use `floor(balance * reserveValue / totalSupply)`. The mature tranche candidate uses `floor(balance * totalClaim / trancheSupply)`. USD is first floored to 1e-8 USD units with `floor(claimSats * oraclePriceWad / 1e18)`, then displayed to two decimals; BTC is displayed to five decimals.

Machine-readable derivation: `frontend/fixtures/target-natural-portfolio-rounding.json`.

## Remaining UNKNOWN

The bounded follow-up found a real partial-holder history for the same address and tranche: at Base block `51,777,385`, the holder owned `7,081,492,348` units out of `557,643,460,666`. However, by block `52,953,159`—one block before maturity—the remaining supply had already been burned and the holder owned the entire `7,081,492,348` supply. The mature transaction and current state preserve that whole-supply condition.

The same natural address currently owns three partial, non-mature tranche positions, but the target Portfolio displays `-` for both BTC Claim and USD Value on those rows. Therefore the public state space exposes either a partial balance without a claim, or a mature claim with a whole-supply holder; it does not expose both conditions together. The exact partial-holder mature claim division remains `UNKNOWN`, now with a bounded and reproducible non-hit rather than an unbounded search request.

Machine evidence: `frontend/fixtures/target-partial-tranche-boundary.json`.

## Reproduction

Local, fixture-only verification:

```sh
cd frontend
node scripts/analyze-target-chart-semantics.mjs
node scripts/analyze-target-natural-portfolio.mjs
node scripts/probe-target-partial-tranche-boundary.mjs
node tests/target-metric-portfolio-evidence.mjs
npm run rc-check
```

Live observation scripts remain opt-in because they access public target endpoints; they are syntax-checked but are not executed by the normal offline regression suite.
