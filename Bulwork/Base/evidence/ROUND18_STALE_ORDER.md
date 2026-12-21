# Round 18 — planner input order versus maturity order

Clean-room scope: the target public `PerpBalancer` (`0x30333a6B8744a1203D060E108dDC8C155059aCbf`)
was called with synthetic calldata on a local Base fork at block `54,990,962`. No target source or
frontend bundle was read and no transaction was sent. Reproduce:

```sh
FOUNDRY_TEST=evidence/round18-probes BASE_RPC_URL=<base archive rpc> forge test \
  --match-contract Round18StaleOrderProbe -vv     # target
FOUNDRY_TEST=evidence/round18-probes forge test --match-contract Round18LocalVariant -vv  # clean-room
```

Every vector lists row A (`0x111`, `secondsToMaturity=200`, balance 1000, value 200) **before**
row B (`0x112`, `secondsToMaturity=100`, balance 600, value 300), i.e. input order is the reverse of
maturity order. Raw output: `round18_stale_order_results.log` (target) and
`round18_stale_order_local.log` (clean-room).

| Vector | Target | Clean-room | Match |
|---|---|---|---|
| `computeBackupRolloverPolicy(state, 1199)` called directly with stale `[A, B]` | stale `A:1000, B:598`, deposit 1199, rolled 599 | same | yes |
| `computePerpSrRolloverState` on raw reserves `[A, B, G@2,000,000, F@1,000,000]` | stale `[B, A]`, fresh `[F, G]` | same | yes |
| `computeSystemRebalancePlan([A, B], 399)` | underlying 100, tranches `B:598` | same | yes |
| `computePerpSrRolloverPlan`, JR idle 5000, **no JR pair rows** | stale `B:600, A:1000`; deposits `F:600, G:600`; rolled 600 | stale `B:0, A:0`; same deposits; rolled 600 | **no** |
| `computePerpSrRolloverPlan`, JR idle 1000, **no JR pair rows** | stale `[]`; deposits `F:99, G:99`; rolled 100 | stale `B:600, A:500`; backup deposit `F:1000`; rolled 500 | **no** |

## Conclusions

- TARGET-CONFIRMED: `computePerpSrRolloverState` sorts both stale and fresh senior rows by ascending
  `secondsToMaturity`; `computeBackupRolloverPolicy` consumes the stale rows in the order it is given
  and does not re-sort. End to end, the stale rows reach the backup policy already maturity-sorted,
  so a rollover consumes stale tranches in **maturity order**, not reserve-array order.
- TARGET-CONFIRMED: `computeSystemRebalancePlan` consumes tranches in ascending maturity order.
- The Round 14 phrase "stale tranche rows are consumed in their input order" is correct only for a
  direct `computeBackupRolloverPolicy` call. It does not imply that rollover ignores maturity. The
  clean-room `_sortByMaturity` calls are therefore target-compatible and are kept unchanged.
- NEW MISMATCH (UNKNOWN target rule): when a stale senior row has no junior pair row in the JR
  reserve data, the target planner treats it differently from the clean-room in both the standard
  and the fallback branch (last two rows). Realistic Perp states hold both tranches of each bond,
  so this edge has not been observed on chain; it is recorded here and left open.
