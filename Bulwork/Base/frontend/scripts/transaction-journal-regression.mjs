import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTransactionRecord } from "../src/transaction-journal.js";
import { createWalletClient } from "../src/wallet.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = resolve(root, "fixtures/local-transaction-journal-regression.json");
const rpcUrl = process.env.FRONTEND_RPC_URL || "http://127.0.0.1:8545";
const parsed = new URL(rpcUrl);
if (!new Set(["127.0.0.1", "localhost", "::1", "[::1]"]).has(parsed.hostname)) {
  throw new Error("transaction journal regression requires a loopback RPC");
}

let requestId = 0;
async function rpc(method, params = []) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params })
  });
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.message}`);
  return payload.result;
}

const provider = { request: ({ method, params = [] }) => rpc(method, params) };
const client = createWalletClient(provider);
const chainId = Number(BigInt(await rpc("eth_chainId")));
assert.equal(chainId, 8453);
const [account] = await rpc("eth_accounts");
assert.match(account, /^0x[0-9a-fA-F]{40}$/);
const snapshotId = await rpc("evm_snapshot");
let reverted = false;

try {
  await rpc("anvil_setAutomine", [false]);
  const transaction = { from: account, to: account, value: "0x0", data: "0x" };
  const hash = await rpc("eth_sendTransaction", [transaction]);
  let record = createTransactionRecord({
    chainId,
    account,
    hash,
    transaction,
    kind: "protocol",
    now: 1
  });
  record = await client.inspectTransaction(record, { requiredConfirmations: 1, finalityConfirmations: 3, now: 2 });
  assert.equal(record.status, "PENDING");
  assert.notEqual(record.nonce, null);

  await rpc("evm_mine");
  await rpc("anvil_setAutomine", [true]);
  record = await client.inspectTransaction(record, { requiredConfirmations: 1, finalityConfirmations: 3, now: 3 });
  assert.equal(record.status, "CONFIRMED");
  assert.equal(record.confirmations, 1);
  assert.equal(record.finalized, false);
  const confirmed = record;

  assert.equal(await rpc("evm_revert", [snapshotId]), true);
  reverted = true;
  record = await client.inspectTransaction(record, { requiredConfirmations: 1, finalityConfirmations: 3, now: 4 });
  assert.equal(record.status, "REORGED");
  assert.equal(record.receipt, null);

  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify({
    schemaVersion: 1,
    classification: "SYNTHETIC-LOCAL/TRANSACTION-JOURNAL",
    chainId,
    account,
    transactionHash: hash,
    states: [
      { status: "PENDING", nonce: confirmed.nonce },
      { status: "CONFIRMED", confirmations: confirmed.confirmations, blockHash: confirmed.receipt.blockHash },
      { status: "REORGED", receipt: record.receipt }
    ],
    safety: {
      rpc: "LOOPBACK_ONLY",
      walletPrivateKeyUsed: false,
      externalSignatureUsed: false,
      publicChainBroadcast: false,
      stateRestoredWithSnapshot: true
    }
  }, null, 2)}\n`);
  console.log("transaction journal regression: PENDING -> CONFIRMED -> REORGED");
} finally {
  if (!reverted) {
    await rpc("anvil_setAutomine", [true]).catch(() => undefined);
    await rpc("evm_revert", [snapshotId]).catch(() => undefined);
  }
}
