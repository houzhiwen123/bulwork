import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const reportUrl = new URL("../fixtures/local-failure-state-matrix.json", import.meta.url);
const report = JSON.parse(await readFile(reportUrl, "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "LOCAL-CLEANROOM/BNB-DESIGN");
assert.equal(report.evidenceClass, "MIXED LOCAL-CLEANROOM / SYNTHETIC-LOCAL");
assert.deepEqual(report.naturalLocalRevert, {
  operation: "junior direct mint",
  amountRaw: "20000000000000",
  status: "REVERT",
  selector: "0xe450d38c",
  evidenceClass: "SYNTHETIC-LOCAL ETH_CALL"
});
assert.equal(report.viewports.length, 2);

const expectedIds = [
  "rpc-outage",
  "manifest-incompatible",
  "insufficient-both",
  "natural-local-revert",
  "paused-state"
];
for (const viewport of report.viewports) {
  assert.deepEqual(viewport.states.map((state) => state.id), expectedIds);
  for (const state of viewport.states) {
    assert.equal(state.horizontalOverflow, false);
    assert.equal(state.cardInsideHorizontalViewport, true);
    assert.equal(state.safetyLabels, true);
    assert.equal(state.viewport.width, viewport.width);
    assert.equal(state.viewport.height, viewport.height);
  }
  assert.equal(viewport.states[0].reason, "RUNTIME_READ_FAILED");
  assert.equal(viewport.states[1].reason, "DEPLOYMENT_MANIFEST_INCOMPATIBLE");
  assert.equal(viewport.states[2].availability, "INSUFFICIENT_BOTH");
  assert.equal(viewport.states[2].selector, "0x33bce7f7");
  assert.equal(viewport.states[3].selector, "0xe450d38c");
  assert.equal(viewport.states[3].calldataSelector, "0x00a9fae0");
  assert.equal(viewport.states[4].userOpsPaused, true);
  assert.equal(viewport.states[4].systemOpsPaused, true);
  assert.equal(viewport.states[4].vaultPaused, true);
  const screenshot = await readFile(new URL(`../fixtures/${viewport.screenshot}`, import.meta.url));
  assert.equal(createHash("sha256").update(screenshot).digest("hex"), viewport.screenshotSha256);
}

const serialized = JSON.stringify(report);
for (const forbidden of ["privateKey", "mnemonic", "signature", "rawTransaction"]) {
  assert.equal(serialized.includes(forbidden), false);
}

console.log("frontend failure-state report checks: ok");
