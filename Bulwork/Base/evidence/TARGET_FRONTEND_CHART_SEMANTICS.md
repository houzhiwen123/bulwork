# Target frontend chart semantics

## Scope and classification

This report uses only the public rendered `https://app.2factor.finance` pages and the sanitized
public protocol data captured on 2026-11-29 in
`frontend/fixtures/target-connected-data-observations.json`. No target source, frontend bundle,
wallet, private key, signature or transaction broadcast was used.

Classification: `TARGET-PUBLIC-DERIVED/NO-SOURCE/NO-WALLET`.

The machine-readable derivation is
`frontend/fixtures/target-chart-semantics.json`; the reproducible analyzer is
`frontend/scripts/analyze-target-chart-semantics.mjs`.

## Public input set

- 79 public rebalance events;
- first timestamp `1789182847`, last timestamp `1795888865`;
- observation time `1795961966`;
- each event includes SR/JR reserve value, SR/JR price, underlying price, `perpJrVM`, both DRs,
  rebalance value and payer direction.

## Senior 7-day annualized yield

The observed target page displayed `9.62%`. Seven events were strictly inside the preceding
seven-day wall-clock window. For each event, define the SR USD index as:

```text
srUsdIndex = perpSrPrice * underlyingPrice
```

Annualizing the first-to-last index return over their exact elapsed time with a 365.25-day year:

```text
(lastIndex / firstIndex) ^ (365.25 days / elapsed) - 1
```

produces `9.619699936667093%`, which formats to the observed `9.62%` exactly. This is classified
`TARGET-DERIVED/EXACT-DISPLAY-MATCH` for this version-locked public snapshot.

## Senior current APY

The latest signed funding candidate is:

```text
rebalanceValue / perpSrReserveValue * 365.25
```

It produces `8.616493675073173%`; rounding to the nearest whole percent and displaying two decimals
produces the observed `9.00%`. Because only one public display state distinguishes neither the
rounding rule nor possible smoothing, this remains
`SUPPORTED-CANDIDATE/ONE-SNAPSHOT-NOT-UNIQUE`, not target-confirmed semantics.

## Junior exposure

The latest public `perpJrVM / 1e18` is `1.3333595543691377`, which formats to the observed `1.33x`.
The simple trailing seven-day event average is `1.3330457964738383`, which also formats to the
observed `1.33x`. The current-point mapping is supported by the multi-point field series. The exact
seven-day aggregation is not uniquely determined at two-decimal precision and remains a candidate.

## Range controls

Both Junior and Senior expose `1M`, `3M`, `6M`, `1Y`, and `ALL`. Every selected control activated
and produced a non-empty chart canvas. The captured canvas hashes prove that the controls are live;
identical hashes on some long ranges are consistent with limited available history.

The public canvas has no machine-readable point list or tooltip DOM in this snapshot. Exact cutoff
inclusivity, downsampling and interpolation therefore remain
`OBSERVED-CONTROLS/EXACT-CUTOFF-UNKNOWN`.

## Local clean-room implementation

The local frontend now accepts only an explicitly classified `LOCAL-CLEANROOM` history file through
`GET /api/history`. It derives charts from that local file and never substitutes target production
history for the user's deployment. Local range filtering uses documented conventional wall-clock
cutoffs; it is labelled local behavior rather than target-confirmed cutoff semantics.

The local UI marks both Senior current APY and Junior trailing aggregation as candidates. It does
not promote either to exact target behavior merely because the current rounded display matches.
