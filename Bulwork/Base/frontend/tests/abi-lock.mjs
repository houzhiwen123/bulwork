import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as runtime from "../runtime.mjs";

const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, import.meta.url), "utf8"));
const lock = await readJson("../abi/read-only-abi.lock.json");
const fixture = await readJson("../fixtures/local-vault-pair-quotes.json");

assert.equal(lock.schemaVersion, 1);
assert.equal(lock.classification, "LOCAL-CLEANROOM/BNB-DESIGN");
assert.deepEqual(Object.keys(runtime).sort(), [...lock.runtimeExports].sort());
assert.deepEqual(runtime.READ_SELECTORS, lock.selectors);
assert.deepEqual(runtime.READ_ONLY_ABI, lock.surface);

for (const vector of fixture.vectors) {
  assert.deepEqual(Object.keys(vector.response), lock.surface.quote.responseFields);
  assert(lock.surface.quote.products.includes(vector.response.product));
  assert(lock.surface.quote.paths.includes(vector.response.path));
  assert(lock.surface.quote.operations.includes(vector.response.operation));
  assert(lock.surface.quote.classifications.includes(vector.response.classification));
  assert(lock.surface.quote.limitingLegs.includes(vector.response.limits.limitingLeg));
  assert(lock.surface.quote.availability.includes(vector.response.availability.status));
}

const sourceFiles = ["../runtime.mjs", "../server.mjs", "../src/app.js", "../src/keeper-market.js", "../src/keeper-display.js", "../src/keeper-live.js", "../keeper-simulation.mjs"];
const forbiddenCapabilities = [
  "eth_sendTransaction",
  "eth_sendRawTransaction",
  "personal_sign",
  "eth_signTransaction",
  "wallet_requestPermissions",
  "wallet_switchEthereumChain"
];
for (const relative of sourceFiles) {
  const source = await readFile(new URL(relative, import.meta.url), "utf8");
  for (const forbidden of forbiddenCapabilities) {
    assert.equal(source.includes(forbidden), false, `${relative} must not contain ${forbidden}`);
  }
}

const appSource = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
for (const testId of Object.values(lock.surface.dom)) {
  assert(appSource.includes(`data-testid="${testId}"`), `missing stable DOM id ${testId}`);
}
assert(appSource.includes("<dt>Wallet</dt>"));
assert(appSource.includes("NOT CONNECTED"));
assert(appSource.includes("<dt>Broadcast</dt>"));
assert(appSource.includes("DISABLED"));

console.log("frontend read-only ABI lock checks: ok");
