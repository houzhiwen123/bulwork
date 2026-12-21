import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/visual-parity-report.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "TARGET-LIVE-VS-LOCAL-CLEANROOM/VISUAL-STRUCTURAL-DIFFERENTIAL");
assert.equal(report.target.source, "https://app.2factor.finance");
assert.equal(report.target.routes, 16);
assert.equal(report.local.routes, 16);
assert.equal(report.result, "SHELL_AND_PUBLIC_ROUTE_STRUCTURE_MATCH");
assert.equal(report.shellDeltas.length, 16);
assert.equal(report.routeChecks.length, 16);
assert(report.routeChecks.every((route) => route.shellAligned && route.labels.every((item) => item.present)));
assert(report.openVisualDifferences.length >= 3);
console.log("frontend target/local visual parity report checks: ok");
