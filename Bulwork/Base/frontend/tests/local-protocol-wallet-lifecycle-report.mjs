import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const report = JSON.parse(
  await readFile(new URL("../fixtures/local-protocol-wallet-lifecycle.json", import.meta.url), "utf8")
);
const asBigInts = (value) => Object.fromEntries(
  Object.entries(value).map(([key, amount]) => [key, BigInt(amount)])
);

assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION");
assert.equal(report.chainId, 8453);
assert.match(report.account, /^0x[0-9a-fA-F]{40}$/);
assert.equal(report.vector.deposit.underlyingIn, "100000000");
assert.equal(report.vector.deposit.perpJrIn, "100000000");
assert.equal(report.vector.deposit.notesOut, "1000000000000000000");
assert.equal(report.vector.redeem.notesIn, report.vector.deposit.notesOut);

const initial = asBigInts(report.balances.initial);
const afterDeposit = asBigInts(report.balances.afterDeposit);
const afterRedeem = asBigInts(report.balances.afterRedeem);
const failureBefore = asBigInts(report.balances.failureBefore);
const failureAfter = asBigInts(report.balances.failureAfter);
assert.equal(initial.underlying - afterDeposit.underlying, 100_000_000n);
assert.equal(initial.perpJr - afterDeposit.perpJr, 100_000_000n);
assert.equal(afterDeposit.notes - initial.notes, 1_000_000_000_000_000_000n);
assert.deepEqual(afterRedeem, initial);
assert.deepEqual(failureAfter, failureBefore);

assert.equal(report.transactionCount, 4);
assert.deepEqual(report.transactions.map((entry) => entry.selector), [
  "0x095ea7b3", "0x095ea7b3", "0xe2bbb158", "0xdb006a75"
]);
assert.equal(report.journal.recordCount, 4);
assert(report.journal.statuses.every((status) => status === "CONFIRMED"));
assert.equal(report.journal.kinds.filter((kind) => kind === "approval").length, 2);
assert.equal(report.journal.kinds.filter((kind) => kind === "protocol").length, 2);
assert.equal(report.finalSimulationFailure.broadcastCountBefore, 4);
assert.equal(report.finalSimulationFailure.broadcastCountAfter, 4);
assert(report.finalSimulationFailure.text.includes("FAILED"));
assert(report.finalSimulationFailure.text.includes("0xe450d38c"));
assert(report.portfolioAfterDeposit.includes("119997.9908"));
assert.equal(report.jrVaultNoteDisplay, "1.009999");

for (const method of [
  "eth_call", "eth_estimateGas", "eth_sendTransaction", "eth_getTransactionReceipt",
  "eth_getTransactionByHash", "eth_getBlockByHash", "eth_blockNumber"
]) {
  assert(report.rpcMethods.includes(method), `missing ${method}`);
}

const screenshot = await readFile(new URL(`../fixtures/${report.screenshot.file}`, import.meta.url));
assert.equal(createHash("sha256").update(screenshot).digest("hex"), report.screenshot.sha256);

console.log("frontend local protocol wallet lifecycle report checks: ok");
