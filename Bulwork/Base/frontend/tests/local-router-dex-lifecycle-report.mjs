import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(
  await readFile(new URL("../fixtures/local-router-dex-lifecycle.json", import.meta.url), "utf8")
);
const delta = (after, before) => BigInt(after) - BigInt(before);

assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION");
assert.equal(report.chainId, 8453);
assert.equal(report.singleAsset.deposit.amountIn, "100000000");
assert.equal(report.singleAsset.deposit.notesOut, "100000000000000000000");
assert.equal(report.singleAsset.redeem.usdDelta, "100000000");
assert.equal(report.singleAsset.redeem.notesRoundTrip, true);
assert.deepEqual(report.singleAsset.supplies.afterRedeem, report.singleAsset.supplies.initial);

assert.equal(report.pairRouter.fixture.maxInputPerSwap, "5000");
assert.equal(report.pairRouter.fixture.requestedTrade, "10000");
assert.equal(report.pairRouter.deposit.underlyingIn, "60000");
assert.equal(report.pairRouter.deposit.actualUnderlyingSpent, "55000");
assert.equal(report.pairRouter.deposit.underlyingRefund, "5000");
assert.equal(report.pairRouter.deposit.usdNotesOut, "4000671000000000000");
assert.equal(report.pairRouter.deposit.juniorNotesOut, "499123392092539");
assert.equal(report.pairRouter.minOutBoundary.attemptedMinUsdOut, "4000672");
assert.equal(report.pairRouter.minOutBoundary.selector, "0x850c6f76");
assert.equal(report.pairRouter.minOutBoundary.protocolBroadcastDelta, 0);
assert.equal(report.pairRouter.minOutBoundary.balancesUnchanged, true);
assert.equal(report.pairRouter.redeem.usdOut, "4000671");
assert.equal(report.pairRouter.redeem.underlyingOut, "49830");
assert.deepEqual(report.pairRouter.session.afterRedeem, report.pairRouter.session.before);

for (const token of ["usd", "underlying", "perpSr", "usdNotes", "jrNotes"]) {
  assert.equal(
    report.pairRouter.supplies.afterRedeem[token],
    report.pairRouter.supplies.beforeDeposit[token],
    `${token} supply did not round-trip`
  );
}
const supplyDelta = delta(
  report.pairRouter.supplies.afterRedeem.perpJr,
  report.pairRouter.supplies.beforeDeposit.perpJr
);
const controllerDelta = delta(
  report.pairRouter.perpJrHolderBalances.after.controller,
  report.pairRouter.perpJrHolderBalances.before.controller
);
const vaultRoundingDelta = delta(
  report.pairRouter.perpJrHolderBalances.after.juniorVault,
  report.pairRouter.perpJrHolderBalances.before.juniorVault
);
assert.equal(supplyDelta, 13_573_869n);
assert.equal(controllerDelta, 13_573_868n);
assert.equal(vaultRoundingDelta, 1n);
assert.equal(controllerDelta + vaultRoundingDelta, supplyDelta);
assert.equal(BigInt(report.pairRouter.retainedJuniorFee), supplyDelta);

assert.equal(report.dexFailure.selector, "0x7d75c073");
assert.equal(report.dexFailure.protocolBroadcastDelta, 0);
assert.equal(report.dexFailure.balancesUnchanged, true);
assert.equal(report.dexFailure.sessionUnchanged, true);
assert.equal(report.seniorRouter.deposit.underlyingIn, "100000");
assert.equal(report.seniorRouter.deposit.expectedNotes, "800000000000000");
assert.equal(report.seniorRouter.deposit.actualNotes, report.seniorRouter.deposit.expectedNotes);
assert.equal(report.seniorRouter.minOutBoundary.expectedUnderlying, "80001");
assert.equal(report.seniorRouter.minOutBoundary.attemptedMinUnderlying, "80002");
assert.equal(report.seniorRouter.minOutBoundary.selector, "0x850c6f76");
assert.equal(report.seniorRouter.minOutBoundary.protocolBroadcastDelta, 0);
assert.equal(report.seniorRouter.minOutBoundary.balancesUnchanged, true);
assert.equal(report.seniorRouter.resilience.amountIn, "1000000");
assert.equal(report.seniorRouter.resilience.expectedNotes, "9600000000000000");
assert.equal(report.seniorRouter.resilience.preSubmit.errorCode, -32099);
assert.equal(report.seniorRouter.resilience.preSubmit.broadcastDelta, 0);
assert.equal(report.seniorRouter.resilience.preSubmit.balancesUnchanged, true);
assert.equal(report.seniorRouter.resilience.confirmation.broadcastDelta, 1);
assert(report.seniorRouter.resilience.confirmation.statuses.includes("RPC_UNAVAILABLE"));
assert(report.seniorRouter.resilience.confirmation.statuses.includes("CONFIRMED"));
assert.equal(report.seniorRouter.resilience.confirmation.notesOut, report.seniorRouter.resilience.expectedNotes);
assert.equal(report.seniorRouter.balances.final.srNotes, report.seniorRouter.balances.initial.srNotes);
assert.equal(report.seniorRouter.supplies.final.srNotes, report.seniorRouter.supplies.initial.srNotes);
assert.deepEqual(report.browser.injectedFailures, [
  { method: "eth_sendTransaction", phase: "BEFORE_FORWARD" },
  { method: "eth_getTransactionReceipt", phase: "AFTER_FORWARD" }
]);
const operations = report.browser.sentTransactions.filter(tx => tx.selector !== "0x095ea7b3");
assert.deepEqual(operations.map(tx => tx.selector), [
  "0xce999bb0", "0xbc944eae", "0x04d4c70c", "0x1666f5e8",
  "0x13297e55", "0x62c73c62", "0x13297e55", "0x62c73c62"
]);
// The account can enter with an existing USDC allowance from an earlier scenario.
assert([6, 7].includes(report.browser.sentTransactions.length - operations.length));
for (const method of [
  "eth_call", "eth_estimateGas", "eth_sendTransaction", "eth_getTransactionReceipt",
  "eth_getTransactionByHash", "eth_getBlockByHash", "eth_blockNumber"
]) {
  assert(report.browser.rpcMethods.includes(method), `missing ${method}`);
}

console.log("frontend local Router/DEX lifecycle report checks: ok");
