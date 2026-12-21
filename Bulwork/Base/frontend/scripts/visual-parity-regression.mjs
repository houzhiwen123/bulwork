import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const readJson = async (relative) => JSON.parse(await readFile(resolve(frontendRoot, relative), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const target = await readJson("fixtures/target-live-visual-baseline.json");
const local = await readJson("fixtures/local-public-route-matrix.json");
const routeMap = {
  markets: "markets",
  junior: "junior",
  senior: "senior",
  portfolio: "portfolio-disconnected",
  dashboard: "dashboard",
  keepers: "keepers-get-started",
  "keepers-advanced": "keepers-manage-vaults",
  "keepers-activity": "keepers-activity"
};
const requiredLabels = {
  markets: ["Markets", "VIEW ASSET"],
  junior: ["cbBTC Junior", "ENTER AN AMOUNT"],
  senior: ["cbBTC Senior", "ENTER AN AMOUNT"],
  portfolio: ["Portfolio"],
  dashboard: ["Dashboard"],
  keepers: ["Keepers", "Get Started", "Manage Vaults", "Activity"],
  "keepers-advanced": ["Keepers", "Manage Vaults", "DEPOSIT", "WITHDRAW"],
  "keepers-activity": ["Keepers", "Activity", "KEEPER", "AMOUNT"]
};
const targetByKey = new Map(target.routes.map((route) => [`${route.id}:${route.viewportName}`, route]));
const localByKey = new Map(local.viewports.flatMap((viewport) => viewport.routes.map((route) => [`${route.id}:${viewport.name}`, { ...route, viewportName: viewport.name }])));
const close = (actual, expected, tolerance, label) => {
  const delta = Math.abs(actual - expected);
  assert(delta <= tolerance, `${label}: ${actual} differs from ${expected} by ${delta}px`);
  return actual - expected;
};
const shellDeltas = [];
const routeChecks = [];

assert.equal(target.classification, "TARGET-PUBLIC-LIVE/OBSERVED");
assert.equal(target.source, "https://app.2factor.finance");
assert.equal(target.routes.length, 16);
assert.equal(local.viewports.length, 2);

for (const [targetId, localId] of Object.entries(routeMap)) {
  for (const viewportName of ["desktop", "narrow"]) {
    const targetRoute = targetByKey.get(`${targetId}:${viewportName}`);
    const localRoute = localByKey.get(`${localId}:${viewportName}`);
    assert(targetRoute, `missing target ${targetId}:${viewportName}`);
    assert(localRoute, `missing local ${localId}:${viewportName}`);
    assert.equal(targetRoute.horizontalOverflow, false, `target ${targetId}:${viewportName} overflow`);
    assert.equal(localRoute.horizontalOverflow, false, `local ${localId}:${viewportName} overflow`);

    for (const [side, route] of [["target", targetRoute], ["local", localRoute]]) {
      const bytes = await readFile(resolve(frontendRoot, "fixtures", route.screenshot));
      assert.equal(sha256(bytes), route.screenshotSha256, `${side} ${targetId}:${viewportName} screenshot hash`);
    }

    const shell = {
      id: targetId,
      viewport: viewportName,
      navX: close(localRoute.nav.rect.x, targetRoute.nav.rect.x, 1, `${targetId}:${viewportName} nav x`),
      navY: close(localRoute.nav.rect.y, targetRoute.nav.rect.y, 1, `${targetId}:${viewportName} nav y`),
      navWidth: close(localRoute.nav.rect.width, targetRoute.nav.rect.width, 1, `${targetId}:${viewportName} nav width`),
      topX: close(localRoute.top.rect.x, targetRoute.top.rect.x, 1, `${targetId}:${viewportName} top x`),
      topY: close(localRoute.top.rect.y, targetRoute.top.rect.y, 1, `${targetId}:${viewportName} top y`),
      topWidth: close(localRoute.top.rect.width, targetRoute.top.rect.width, 1, `${targetId}:${viewportName} top width`),
      topHeight: close(localRoute.top.rect.height, targetRoute.top.rect.height, 1, `${targetId}:${viewportName} top height`)
    };
    shellDeltas.push(shell);

    const localText = localRoute.labels.join("\n");
    const labels = requiredLabels[targetId].map((label) => ({ label, present: localText.includes(label) }));
    assert(labels.every((item) => item.present), `${targetId}:${viewportName} missing required target labels`);
    routeChecks.push({
      id: targetId,
      localId,
      viewport: viewportName,
      targetScreenshot: targetRoute.screenshot,
      localScreenshot: localRoute.screenshot,
      labels,
      shellAligned: true,
      dataPolicy: "TARGET LAYOUT / LOCAL CLEAN-ROOM DATA"
    });
  }
}

const report = {
  schemaVersion: 1,
  classification: "TARGET-LIVE-VS-LOCAL-CLEANROOM/VISUAL-STRUCTURAL-DIFFERENTIAL",
  target: {
    source: target.source,
    observedAt: target.observedAt,
    browser: target.browser,
    routes: target.routes.length
  },
  local: {
    classification: local.classification,
    routes: local.viewports.reduce((sum, viewport) => sum + viewport.routes.length, 0)
  },
  result: "SHELL_AND_PUBLIC_ROUTE_STRUCTURE_MATCH",
  scope: "Public disconnected state. Own brand, own contract data, and clean-room charts are intentionally not pixel-identical.",
  shellDeltas,
  routeChecks,
  openVisualDifferences: [
    "Brand wordmark and icons are original clean-room assets, not copied target assets.",
    "Chart paths use local clean-room fixture data rather than target production series.",
    "Connected wallet, modal, approval and post-signature states remain outside this public-disconnected capture."
  ]
};
await writeFile(resolve(frontendRoot, "fixtures/visual-parity-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`visual parity: ${routeChecks.length} route/viewports, shell geometry aligned to current public target`);
