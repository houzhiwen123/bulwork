import assert from "node:assert/strict";
import {
  createTransactionRecord,
  journalStorageKey,
  readTransactionJournal,
  transactionBlocksSubmission,
  transactionExplorerHref,
  transactionNeedsPolling,
  transactionStatusMessage,
  upsertTransactionRecord,
  writeTransactionJournal
} from "../src/transaction-journal.js";

const address = (value) => `0x${BigInt(value).toString(16).padStart(40, "0")}`;
const hash = (value) => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
const account = address(1);
const binding = { chainId: 8453, account };
const deploymentBinding = { ...binding, deploymentId: `${address(99)}-${hash(99)}` };
const values = new Map();
const storage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value)
};

const record = createTransactionRecord({
  chainId: 8453,
  account,
  hash: hash(1),
  transaction: { to: address(2), data: "0x12345678" + "00".repeat(32), value: "0x0" },
  kind: "protocol",
  now: 100
});
assert.equal(record.status, "SUBMITTED");
assert.equal(record.dataSelector, "0x12345678");
assert.equal(record.dataBytes, 36);
assert.equal(transactionNeedsPolling(record), true);
assert.equal(transactionBlocksSubmission(record), true);
assert.match(transactionStatusMessage(record), /Do not resubmit/);
assert.equal(readTransactionJournal(storage, binding).status, "MISSING");

let records = upsertTransactionRecord([], record, binding);
assert.equal(writeTransactionJournal(storage, binding, records), true);
assert.equal(readTransactionJournal(storage, binding).records[0].hash, hash(1));

records = upsertTransactionRecord(records, { ...record, status: "PENDING", updatedAt: 200 }, binding);
assert.equal(records.length, 1);
assert.equal(records[0].status, "PENDING");
writeTransactionJournal(storage, binding, records);
assert.equal(readTransactionJournal(storage, binding).records[0].updatedAt, 200);

assert.equal(writeTransactionJournal(storage, deploymentBinding, records), true);
assert.equal(readTransactionJournal(storage, deploymentBinding).records[0].hash, hash(1));
assert.notEqual(journalStorageKey(binding.chainId, binding.account), journalStorageKey(binding.chainId, binding.account, deploymentBinding.deploymentId));
assert.equal(readTransactionJournal(storage, { ...deploymentBinding, deploymentId: `${address(98)}-${hash(98)}` }).status, "MISSING");
assert.equal(transactionExplorerHref(null, hash(1)), null);
assert.equal(transactionExplorerHref("not a url", hash(1)), null);
assert.equal(transactionExplorerHref("https://basescan.org/", hash(1)), `https://basescan.org/tx/${hash(1)}`);

const key = journalStorageKey(8453, account);
values.set(key, "{broken");
assert.deepEqual(readTransactionJournal(storage, binding), { status: "CORRUPT", records: [] });

values.set(key, JSON.stringify({
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/TRANSACTION-JOURNAL",
  records: [{ ...record, chainId: 31337 }]
}));
assert.deepEqual(readTransactionJournal(storage, binding), { status: "CORRUPT", records: [] });

values.set(key, JSON.stringify({
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/TRANSACTION-JOURNAL",
  chainId: binding.chainId,
  account: binding.account,
  records: [{ ...record, status: "CONFIRMED", confirmations: 2, finalized: true }]
}));
assert.deepEqual(readTransactionJournal(storage, binding), { status: "CORRUPT", records: [] });

values.set(key, JSON.stringify({
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/TRANSACTION-JOURNAL",
  chainId: binding.chainId,
  account: binding.account,
  records: [{ ...record, confirmations: -1 }]
}));
assert.deepEqual(readTransactionJournal(storage, binding), { status: "CORRUPT", records: [] });

const deniedStorage = {
  getItem: () => { throw new Error("storage denied"); },
  setItem: () => { throw new Error("storage denied"); }
};
assert.deepEqual(readTransactionJournal(deniedStorage, binding), { status: "UNAVAILABLE", records: [] });
assert.equal(writeTransactionJournal(deniedStorage, binding, [record]), false);

const replaced = { ...record, status: "REPLACED", finalized: true, updatedAt: 300 };
assert.equal(transactionNeedsPolling(replaced), false);
assert.equal(transactionBlocksSubmission(replaced), false);
assert.match(transactionStatusMessage(replaced), /replaced or dropped/);

for (const status of ["SUBMITTED", "PENDING", "REORGED", "RPC_UNAVAILABLE"]) {
  assert.equal(transactionBlocksSubmission({ status }), true, `${status} must lock duplicate submission`);
}
for (const status of ["CONFIRMED", "REVERTED", "REPLACED"]) {
  assert.equal(transactionBlocksSubmission({ status }), false, `${status} must release duplicate submission lock`);
}
assert.match(transactionStatusMessage({ ...record, status: "PENDING", confirmations: 1 }), /1 confirmation\./);
assert.match(transactionStatusMessage({ ...record, status: "RPC_UNAVAILABLE" }), /recovery will continue automatically/);
assert.match(transactionStatusMessage({ ...record, status: "REORGED" }), /chain reorganization/);
assert.match(transactionStatusMessage({ ...record, status: "CONFIRMED", confirmations: 2 }), /2 confirmations\./);

console.log("frontend transaction journal checks: ok");
