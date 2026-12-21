import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(
  await readFile(new URL("../fixtures/local-direct-vault-wallet-matrix.json", import.meta.url), "utf8")
);

assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION");
assert.equal(report.chainId, 8453);
assert.match(report.account, /^0x[0-9a-fA-F]{40}$/);

const directByProduct = Object.fromEntries(report.direct.map((entry) => [entry.product, entry]));
const juniorDirect = directByProduct.junior;
const seniorDirect = directByProduct.senior;
assert(juniorDirect && seniorDirect);

assert.equal(juniorDirect.amount, "100000");
assert.equal(juniorDirect.perpOut, "7998667533");
assert.equal(juniorDirect.expectedUnderlying, "99983");
assert.equal(juniorDirect.roundTripCost, "17");
assert.equal(juniorDirect.boundary.attemptedMinOut, "99984");
assert.equal(juniorDirect.boundary.selector, "0xbc3944e7");
assert.equal(juniorDirect.boundary.broadcastDelta, 0);
assert.equal(juniorDirect.boundary.balancesUnchanged, true);
assert.equal(juniorDirect.perpAllowanceAfterRedeem, juniorDirect.perpOut);

assert.equal(seniorDirect.amount, "100000");
assert.equal(seniorDirect.perpOut, "8000000000");
assert.equal(seniorDirect.expectedUnderlying, "100000");
assert.equal(seniorDirect.roundTripCost, "0");
assert.equal(seniorDirect.boundary.attemptedMinOut, "100001");
assert.equal(seniorDirect.boundary.selector, "0xbc3944e7");
assert.equal(seniorDirect.boundary.broadcastDelta, 0);
assert.equal(seniorDirect.boundary.balancesUnchanged, true);
assert.equal(seniorDirect.perpAllowanceAfterRedeem, seniorDirect.perpOut);

for (const entry of report.direct) {
  assert.equal(entry.balances.final.perp, entry.balances.initial.perp);
  assert(
    BigInt(entry.underlyingAllowance.afterMint) <= BigInt(entry.underlyingAllowance.before),
    `${entry.product} direct mint increased the pre-existing Controller allowance`
  );
}

const vaultByProduct = Object.fromEntries(report.vault.map((entry) => [entry.product, entry]));
for (const product of ["junior", "senior"]) {
  const entry = vaultByProduct[product];
  assert(entry, `missing ${product} vault vector`);
  assert.equal(entry.inputs.underlyingMax, "100000000");
  assert.equal(entry.inputs.perpMax, "100000000");
  assert.equal(entry.used.underlying, "100000000");
  assert.equal(entry.used.perp, "100000000");
  assert.equal(entry.notesOut, "1000000000000000000");
  assert.equal(entry.remainingAllowance.underlying, "0");
  assert.equal(entry.remainingAllowance.perp, "0");
  assert.equal(entry.boundary.attemptedNotes, "1009999990000000001");
  assert.equal(entry.boundary.selector, "0xe450d38c");
  assert.equal(entry.boundary.broadcastDelta, 0);
  assert.equal(entry.boundary.balancesUnchanged, true);
  assert.equal(entry.roundTripLoss.underlying, "0");
  assert.equal(entry.roundTripLoss.perp, "0");
  assert.deepEqual(entry.balances.final, entry.balances.initial);
}

assert.equal(report.sentTransactions.length, 14);
assert.deepEqual(
  report.sentTransactions.map((entry) => entry.selector),
  [
    "0x00a9fae0", "0x095ea7b3", "0x6366884c",
    "0x00a9fae0", "0x095ea7b3", "0x6366884c",
    "0x095ea7b3", "0x095ea7b3", "0xe2bbb158", "0xdb006a75",
    "0x095ea7b3", "0x095ea7b3", "0xe2bbb158", "0xdb006a75"
  ]
);

console.log("frontend local direct/vault wallet matrix report checks: ok");
