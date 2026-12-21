import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/local-public-route-matrix.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 2);
assert.equal(report.classification, "LOCAL-CLEANROOM/BNB-DESIGN");
assert.equal(report.evidenceClass, "LOCAL-CLEANROOM RENDERED UI");
assert.equal(report.httpBoundary.bind, "127.0.0.1");
assert(report.httpBoundary.contentSecurityPolicy.includes("default-src 'self'"));
assert.equal(report.httpBoundary.xContentTypeOptions, "nosniff");
assert.equal(report.httpBoundary.xFrameOptions, "DENY");
assert.equal(report.httpBoundary.runtimePostStatus, 405);
assert.equal(report.httpBoundary.quoteGetStatus, 405);
assert.equal(report.viewports.length, 2);
const expectedPaths = ["/", "/junior", "/senior", "/portfolio", "/dash", "/keepers", "/keepers/advanced", "/keepers/activity"];
for (const viewport of report.viewports) {
  assert.deepEqual(viewport.routes.map((route) => route.path), expectedPaths);
  for (const route of viewport.routes) {
    assert.equal(route.horizontalOverflow, false);
    assert.equal(route.forbiddenInteractiveLabels.length, 0);
    assert(route.testIdCount > 0);
    assert(route.expectedText.every((item) => item.present));
  }
  assert.equal(viewport.routes[5].publicKeeperCardCount, 3);
  assert.equal(viewport.routes[6].advancedCardCount, 2);
  assert.deepEqual(viewport.routes[7].activityHeaders, viewport.width <= 760 ? ["ALL ACTIVITY⌄", "KEEPER", "AMOUNT"] : ["ALL ACTIVITY⌄", "KEEPER", "AMOUNT", "WALLET / DEX"]);
  const screenshot = await readFile(new URL(`../fixtures/${viewport.screenshot}`, import.meta.url));
  assert.equal(createHash("sha256").update(screenshot).digest("hex"), viewport.screenshotSha256);
}

const serialized = JSON.stringify(report);
for (const forbidden of ["privateKey", "mnemonic", "signature", "rawTransaction", "walletAddress", "transactionHash"]) {
  assert.equal(serialized.includes(forbidden), false);
}

console.log("frontend public-route report checks: ok");
