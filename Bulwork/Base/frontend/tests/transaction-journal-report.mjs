import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/local-transaction-journal-regression.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "SYNTHETIC-LOCAL/TRANSACTION-JOURNAL");
assert.equal(report.chainId, 8453);
assert.match(report.account, /^0x[0-9a-fA-F]{40}$/);
assert.match(report.transactionHash, /^0x[0-9a-fA-F]{64}$/);
assert.deepEqual(report.states.map((state) => state.status), ["PENDING", "CONFIRMED", "REORGED"]);
assert.equal(report.states[1].confirmations, 1);
assert.match(report.states[1].blockHash, /^0x[0-9a-fA-F]{64}$/);
assert.equal(report.states[2].receipt, null);
assert.deepEqual(report.safety, {
  rpc: "LOOPBACK_ONLY",
  walletPrivateKeyUsed: false,
  externalSignatureUsed: false,
  publicChainBroadcast: false,
  stateRestoredWithSnapshot: true
});

console.log("frontend transaction journal Anvil report checks: ok");
