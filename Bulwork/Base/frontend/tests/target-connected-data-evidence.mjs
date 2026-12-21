import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/target-connected-data-observations.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "TARGET-PUBLIC-LIVE/OBSERVED/NO-WALLET");
assert.equal(report.constraints.walletExtension, false);
assert.equal(report.constraints.signatureRequested, false);
assert.equal(report.constraints.transactionBroadcast, false);
assert.equal(report.routes.length, 4);

const modalText = report.connectEntry.observation.shadowSurfaces.map((entry) => entry.text).join("\n");
for (const label of ["Connect Wallet", "WalletConnect", "My Wallet", "MetaMask", "Search Wallet"]) {
  assert(modalText.includes(label), `missing target connect label ${label}`);
}

const routes = Object.fromEntries(report.routes.map((route) => [route.path, route]));
assert.equal(routes["/junior"].canvases.length, 1);
assert.equal(routes["/senior"].canvases.length, 1);
assert(routes["/dash"].canvases.length >= 8);
assert.deepEqual(routes["/junior"].rangeLabels, ["BACKTEST", "LIVE", "1M", "3M", "6M", "1Y", "ALL"]);
assert.deepEqual(routes["/senior"].rangeLabels, ["1M", "3M", "6M", "1Y", "ALL"]);
for (const path of ["/junior", "/senior"]) {
  assert.deepEqual(routes[path].rangeStates.map((entry) => entry.range), ["1M", "3M", "6M", "1Y", "ALL"]);
  assert(routes[path].rangeStates.every((entry) => entry.chart.found && entry.canvasSha256 && entry.canvasDataBytes > 0));
}

const requiredEndpoints = [
  "/2factor/base/bonds",
  "/2factor/base/bonds-older",
  "/2factor/base/perp-controller",
  "/2factor/base/perp-tokens",
  "/2factor/base/rebalance-events",
  "/2factor/base/reserve-tranches/jr",
  "/2factor/base/reserve-tranches/sr",
  "/2factor/base/transactions/jr",
  "/2factor/base/transactions/sr",
  "/rpc/base"
];
const requestPaths = new Set(report.publicRequests.filter((entry) => entry.origin === "https://api.2factor.finance").map((entry) => new URL(entry.url.replace("?<redacted>", "")).pathname));
for (const endpoint of requiredEndpoints) assert(requestPaths.has(endpoint), `missing target endpoint ${endpoint}`);
const publicRpcResults = report.publicRequests.flatMap((entry) => entry.publicRpcResults || []);
assert(publicRpcResults.length > 0);
assert(publicRpcResults.every((entry) => /^0x[0-9a-f]{8}$/i.test(entry.selector) && /^0x[0-9a-f]{40}$/i.test(entry.to)));

const events = report.publicRequests.find((entry) => entry.url.endsWith("/rebalance-events") && Array.isArray(entry.publicProtocolData))?.publicProtocolData;
assert(Array.isArray(events) && events.length > 0);
for (const field of ["blockTimestamp", "subDR", "vmDR", "perpJrVM", "perpSrReserveValue", "perpJrReserveValue", "rebalanceValue", "isPerpSrPayer"]) {
  assert(Object.hasOwn(events[0], field), `missing rebalance series field ${field}`);
}
assert.equal(Object.hasOwn(events[0], "transactionHash"), false);
assert.equal(Object.hasOwn(events[0], "id"), false);

const connected = report.syntheticConnected;
assert.equal(connected.classification, "TARGET-OBSERVED/SYNTHETIC-READ-ONLY-PROVIDER");
assert(connected.restrictions.includes("NO_PRIVATE_KEY"));
assert(connected.restrictions.includes("SIGNATURES_REJECTED"));
assert(connected.restrictions.includes("TRANSACTIONS_REJECTED"));
assert(connected.observation.bodyText.includes("TOTAL USD VALUE"));
assert(connected.observation.bodyText.includes("TOTAL BTC CLAIMS"));
assert(connected.observation.bodyText.includes("cbBTC-Jr"));
assert(connected.observation.bodyText.includes("cbBTC-Sr"));
assert(connected.observation.bodyText.includes("Fixed-term Tranches"));
assert(connected.observation.bodyText.includes("No fixed-term tranches"));
assert(connected.providerCalls.every((entry) => ["eth_accounts", "eth_chainId"].includes(entry.method)));

for (const screenshot of [report.connectEntry, report.syntheticConnected]) {
  const image = await readFile(new URL(`../fixtures/${screenshot.screenshot}`, import.meta.url));
  assert.equal(createHash("sha256").update(image).digest("hex"), screenshot.screenshotSha256);
}

console.log(`frontend target connected/data evidence checks: ${events.length} public rebalance points, read-only provider only`);
