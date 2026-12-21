import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ROUTES, TARGET_SNAPSHOT, assetForRoute, normalizeRoute } from "../src/model.js";

assert.equal(ROUTES.length, 4);
assert.deepEqual(ROUTES.map((route) => route.path), ["/", "/portfolio", "/dash", "/keepers"]);
assert.equal(normalizeRoute("/junior"), "/junior");
assert.equal(normalizeRoute("/senior"), "/senior");
assert.equal(normalizeRoute("/keepers/advanced"), "/keepers/advanced");
assert.equal(normalizeRoute("/keepers/activity"), "/keepers/activity");
assert.equal(normalizeRoute("/not-observed"), "/");
assert.equal(assetForRoute("/senior").symbol, "cbBTC-Sr");
assert.equal(assetForRoute("/junior").symbol, "cbBTC-Jr");
assert.equal(TARGET_SNAPSHOT.dashboard.multiplierDr, "1.00");
assert.equal(TARGET_SNAPSHOT.dashboard.systemDr, "1.05");

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../styles.css", import.meta.url), "utf8");
const app = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
assert.match(html, /src\/app\.js/);
assert.match(css, /asset-layout/);
for (const route of ["portfolio", "dash", "keepers", "advanced", "activity", "junior", "senior"]) assert.match(app, new RegExp(route, "i"));

console.log("frontend smoke checks: ok");
