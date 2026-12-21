import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/target-local-natural-action-differential.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "TARGET-TO-LOCAL/PRE-SIGNATURE-DIFFERENTIAL");
assert.deepEqual(report.safety, { privateKeyUsed: false, targetSignatures: 0, targetBroadcasts: 0 });
assert.equal(report.summary.total, 5);
assert.equal(report.summary.preSignatureMatch, 5);
assert.equal(report.summary.gaps, 0);
assert.equal(report.summary.targetPostSignatureUnknown, 5);

const rows = Object.fromEntries(report.rows.map((row) => [row.id, row]));
for (const id of ["keeper-junior-withdraw", "keeper-senior-withdraw"]) {
  assert.equal(rows[id].comparison, "PRE_SIGNATURE_MATCH");
  assert.equal(rows[id].targetRequest.selector, "0xdb006a75");
  assert.equal(rows[id].local.selector, "0xdb006a75");
  assert.equal(rows[id].local.approvals, 0);
  assert.match(rows[id].local.browserText, /PROPORTIONAL · NO DEX/);
}
for (const id of ["junior-perp-redeem", "senior-perp-redeem"]) {
  assert.equal(rows[id].comparison, "PRE_SIGNATURE_MATCH");
  assert.equal(rows[id].targetRequest.selector, "0x095ea7b3");
  assert.equal(rows[id].local.approvalSelector, "0x095ea7b3");
  assert.equal(rows[id].postSignature, "TARGET_CONTROLLER_CALL_UNKNOWN");
}
assert.equal(rows["fixed-term-redeem"].comparison, "PRE_SIGNATURE_MATCH");
assert.equal(rows["fixed-term-redeem"].targetRequest.selector, "0x43027cbf");
assert.equal(rows["fixed-term-redeem"].local.status, "IMPLEMENTED");
assert.equal(rows["fixed-term-redeem"].local.selector, "0x43027cbf");
assert.equal(rows["fixed-term-redeem"].local.approvals, 0);
assert.match(rows["fixed-term-redeem"].local.browserText, /FINAL_SIMULATION_NO_ONCHAIN_MIN_OUT/);

console.log("frontend target/local natural action differential checks: ok");
