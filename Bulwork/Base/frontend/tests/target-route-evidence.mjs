import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/target-public-route-observations.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "TARGET-CONFIRMED PUBLIC RENDERED UI");
assert.equal(report.targetOrigin, "https://app.2factor.finance");
assert.equal(report.routes.length, 4);
assert.deepEqual(report.routes.map((route) => route.path), ["/portfolio", "/keepers", "/keepers/advanced", "/keepers/activity"]);
assert.equal(report.routes[0].publicDisconnectedState.message, "Connect your wallet to view your portfolio.");
assert.deepEqual(report.routes[1].cards.map((card) => card.title), ["Both Keepers", "cbBTC-Jr Keeper", "cbBTC-Sr Keeper"]);
assert.equal(report.routes[2].liveNumericValuesStored, false);
assert.deepEqual(report.routes[3].narrowColumns, ["ALL ACTIVITY", "KEEPER", "AMOUNT"]);
assert.equal(report.routes[3].liveRowsStored, false);
for (const value of Object.values(report.sourceBoundary)) assert.equal(value, false);

const serialized = JSON.stringify(report);
for (const forbidden of ["privateKey", "mnemonic", "\"signature\":", "rawTransaction", "transactionHash", "walletAddress"]) {
  assert.equal(serialized.includes(forbidden), false);
}

console.log("frontend target public-route evidence checks: ok");
