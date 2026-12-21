import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readInventoryCheckpoint, writeInventoryCheckpoint } from "../inventory-checkpoint.mjs";
import { readRuntimeSnapshot, requireLoopbackRpc } from "../runtime.mjs";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const manifestPath = resolve(
  frontendRoot,
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || "../.keeper/research-devnet/deployment.json"
);
const reportPath = resolve(
  frontendRoot,
  process.env.FRONTEND_FIXED_TERM_INVENTORY_REPORT || "fixtures/local-fixed-term-inventory-regression.json"
);
const checkpointPath = resolve(
  frontendRoot,
  process.env.FRONTEND_FIXED_TERM_CHECKPOINT || "../.keeper/frontend/fixed-term-inventory-regression.json"
);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
assert.match(String(manifest.classification), /LOCAL-CLEANROOM/);
const rpcUrl = requireLoopbackRpc(process.env.FRONTEND_RPC_URL || manifest.rpcUrl || "");

async function rpc(method, params = []) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.message || JSON.stringify(payload.error)}`);
  return payload.result;
}

const uintResult = (value) => BigInt(value);
const issuer = manifest.contracts?.issuer;
const admin = manifest.roles?.admin;
assert.match(issuer || "", /^0x[0-9a-fA-F]{40}$/);
assert.match(admin || "", /^0x[0-9a-fA-F]{40}$/);

async function checkpointedSnapshot() {
  const loaded = await readInventoryCheckpoint(checkpointPath);
  return readRuntimeSnapshot({
    manifestPath,
    rpcUrl,
    inventoryCheckpoint: loaded.checkpoint,
    inventoryCheckpointLoadStatus: loaded.status,
    persistInventoryCheckpoint: (checkpoint) => writeInventoryCheckpoint(checkpointPath, checkpoint)
  });
}

const before = await checkpointedSnapshot();
assert.equal(before.connected, true);
const [lastWindowHex, intervalHex] = await Promise.all([
  rpc("eth_call", [{ to: issuer, data: "0x7c46dc2b" }, "latest"]),
  rpc("eth_call", [{ to: issuer, data: "0xe1b43ba2" }, "latest"])
]);
const nextIssueTimestamp = uintResult(lastWindowHex) + uintResult(intervalHex) + 1n;
await rpc("evm_setNextBlockTimestamp", [Number(nextIssueTimestamp)]);

// This is an ephemeral auto-impersonated Anvil account. No key, signature, public-chain RPC,
// or raw transaction is used by this regression.
const transactionHash = await rpc("eth_sendTransaction", [{
  from: admin,
  to: issuer,
  data: "0xd383f646",
  gas: "0x989680"
}]);
const receipt = await rpc("eth_getTransactionReceipt", [transactionHash]);
assert.equal(receipt?.status, "0x1", "local Bond issuance failed");

const after = await checkpointedSnapshot();
const repeated = await checkpointedSnapshot();
assert.equal(after.fixedTermBonds.length, before.fixedTermBonds.length + 1);
assert.equal(repeated.fixedTermBonds.length, after.fixedTermBonds.length, "event inventory is not idempotent");
const discovered = after.fixedTermBonds.filter((bond) => bond.source === "BOND_CREATED_LOG");
assert(discovered.length >= 1, "new Bond was not discovered from the manager event");
assert(after.fixedTermInventory.eventCandidates >= 1);
assert.equal(after.fixedTermInventory.verifiedBonds, after.fixedTermBonds.length);
assert.equal(after.fixedTermInventory.checkpointStatus, "RESUMED");
assert.equal(after.fixedTermInventory.scannedBlocks, after.blockNumber - before.blockNumber);
assert.equal(repeated.fixedTermInventory.checkpointStatus, "RESUMED");
assert.equal(repeated.fixedTermInventory.scannedBlocks, 0);
const storedCheckpoint = await readInventoryCheckpoint(checkpointPath);
assert.equal(storedCheckpoint.status, "LOADED");
assert.equal(storedCheckpoint.checkpoint.cursor.blockNumber, repeated.blockNumber);

const report = {
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/EVENT-BACKED-INVENTORY",
  safety: {
    loopbackOnly: true,
    autoImpersonatedAnvilAccount: true,
    privateKeyUsed: false,
    signatureUsed: false,
    publicChainBroadcast: false
  },
  manifest: {
    path: "LOCAL/.keeper/research-devnet/deployment.json",
    deploymentBlock: manifest.blockNumber,
    manager: manifest.contracts.manager,
    issuer
  },
  checkpoint: {
    path: "LOCAL/.keeper/frontend/fixed-term-inventory-regression.json",
    beforeStatus: before.fixedTermInventory.checkpointStatus,
    afterStatus: after.fixedTermInventory.checkpointStatus,
    repeatedStatus: repeated.fixedTermInventory.checkpointStatus,
    afterScannedBlocks: after.fixedTermInventory.scannedBlocks,
    repeatedScannedBlocks: repeated.fixedTermInventory.scannedBlocks,
    cursorBlock: storedCheckpoint.checkpoint.cursor.blockNumber,
    cursorHash: storedCheckpoint.checkpoint.cursor.blockHash
  },
  issuance: {
    nextIssueTimestamp: nextIssueTimestamp.toString(),
    transactionHash,
    blockNumber: Number(BigInt(receipt.blockNumber))
  },
  before: {
    blockNumber: before.blockNumber,
    bondCount: before.fixedTermBonds.length,
    inventory: before.fixedTermInventory
  },
  after: {
    blockNumber: after.blockNumber,
    bondCount: after.fixedTermBonds.length,
    inventory: after.fixedTermInventory,
    discovered: discovered.map((bond) => ({
      bondID: bond.bondID,
      senior: bond.senior.token,
      junior: bond.junior.token,
      maturityDate: bond.maturityDate,
      observedBlockNumber: bond.observedBlockNumber,
      observedTransactionIndex: bond.observedTransactionIndex,
      observedLogIndex: bond.observedLogIndex
    }))
  },
  idempotence: {
    repeatedBondCount: repeated.fixedTermBonds.length,
    duplicateRows: 0
  }
};
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`fixed-term inventory regression: ${before.fixedTermBonds.length} -> ${after.fixedTermBonds.length} verified bonds`);
