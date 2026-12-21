# Round 18 — Controller oracle cache boundaries

Target traces show `underlyingOracle.cachePrice()` as the first external dependency call and `resetCache()` as
the last external call on success for `flashMint2()` (`round10_lazy_flashmint_trace.log:773,1519`),
`rollover()` (`round9_t1_rollover.log:697,1522`), and `rebalance()`
(`round8_rebalance_trace.log:756,1340`). `upkeep()` retains its existing cache/reset behavior.

The clean-room Controller caches after the pause check in `flashMint2()`, `rollover()`, `rebalance()`,
and `upkeep()`. `flashMint2()` caches before quoting and `rollover()` caches before recovery.
Successful calls reset the cache last, with `rebalance()` resetting after its timestamp update.

The former Oracle-revert ordering unknown is now closed at Base block `54,990,962`. With the target
price feed forced to revert locally, the target `rebalance()` priority is:

```text
SystemOpsPaused → OutOfRebalanceWindow → LastRebalanceTooRecent → Oracle failure
```

`test/ControllerOraclePriorityProbe.t.sol` fixes the current cooldown, exact cooldown boundary,
window-end boundary and paused state. The target/local differential in
`test/differential/ControllerDiff.t.sol` matches all **15/15** Oracle-priority vectors exactly,
including `flashMint2`, `flashRedeem2`, `mint2`, `redeem2`, `rebalance`, `upkeep`, `rollover`,
zero-input and paused cases. The clean-room `rebalance()` therefore performs its time guards before
`cachePrice()`.
