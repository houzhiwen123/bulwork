import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const fixtureUrl = new URL("../fixtures/local-browser-layout.json", import.meta.url);
const report = JSON.parse(await readFile(fixtureUrl, "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "LOCAL-CLEANROOM/BNB-DESIGN");
assert.equal(report.evidenceClass, "SYNTHETIC-LOCAL");
assert.equal(report.viewports.length, 2);
assert.deepEqual(report.viewports.map(({ name, width, height }) => ({ name, width, height })), [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "narrow", width: 390, height: 844 }
]);

for (const viewport of report.viewports) {
  assert.equal(viewport.scenarios.length, 3);
  assert.deepEqual(viewport.scenarios.map((scenario) => scenario.expectedLeg), ["UNDERLYING", "PERP", "ZERO"]);
  for (const scenario of viewport.scenarios) {
    assert.equal(scenario.horizontalOverflow, false);
    assert.equal(scenario.controlsInsideViewport, true);
    assert.equal(scenario.safetyLabels, true);
    assert.equal(scenario.stableDomIds, true);
    assert.equal(scenario.selector, "0x33bce7f7");
    assert.equal(scenario.viewport.width, viewport.width);
    assert.equal(scenario.viewport.height, viewport.height);
  }
  const screenshot = await readFile(new URL(`../fixtures/${viewport.screenshot}`, import.meta.url));
  assert.equal(createHash("sha256").update(screenshot).digest("hex"), viewport.screenshotSha256);
}

const serialized = JSON.stringify(report);
for (const forbidden of ["privateKey", "mnemonic", "signature", "rawTransaction"]) {
  assert.equal(serialized.includes(forbidden), false);
}

console.log("frontend browser report checks: ok");
