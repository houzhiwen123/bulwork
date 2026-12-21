import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const report = JSON.parse(await readFile(resolve(new URL("..", import.meta.url).pathname, "fixtures/local-fixed-term-inventory-regression.json"), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "LOCAL-CLEANROOM/EVENT-BACKED-INVENTORY");
assert.deepEqual(report.safety, {
  loopbackOnly: true,
  autoImpersonatedAnvilAccount: true,
  privateKeyUsed: false,
  signatureUsed: false,
  publicChainBroadcast: false
});
assert.equal(report.after.bondCount, report.before.bondCount + 1);
assert.equal(report.checkpoint.afterStatus, "RESUMED");
assert.equal(report.checkpoint.repeatedStatus, "RESUMED");
assert.equal(report.checkpoint.afterScannedBlocks, report.after.blockNumber - report.before.blockNumber);
assert.equal(report.checkpoint.repeatedScannedBlocks, 0);
assert.equal(report.checkpoint.cursorBlock, report.after.blockNumber);
assert.match(report.checkpoint.cursorHash, /^0x[0-9a-f]{64}$/);
assert.equal(report.after.inventory.verifiedBonds, report.after.bondCount);
assert(report.after.inventory.eventCandidates >= 1);
assert(report.after.discovered.length >= 1);
assert.equal(report.idempotence.repeatedBondCount, report.after.bondCount);
assert.equal(report.idempotence.duplicateRows, 0);
for (const bond of report.after.discovered) {
  assert.match(bond.bondID, /^0x[0-9a-f]{64}$/);
  assert.match(bond.senior, /^0x[0-9a-f]{40}$/);
  assert.match(bond.junior, /^0x[0-9a-f]{40}$/);
  assert.notEqual(bond.senior, bond.junior);
}
console.log("frontend fixed-term event inventory report checks: ok");
