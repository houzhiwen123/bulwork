import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInventoryCheckpoint, writeInventoryCheckpoint } from "../inventory-checkpoint.mjs";

const temp = await mkdtemp(join(tmpdir(), "twofactor-inventory-checkpoint-"));
const checkpointPath = join(temp, "nested", "fixed-term.json");
const checkpoint = {
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/FIXED-TERM-INVENTORY-CHECKPOINT",
  chainId: 8453,
  manager: "0x0000000000000000000000000000000000000001",
  underlying: "0x0000000000000000000000000000000000000002",
  deploymentBlock: 7,
  cursor: {
    blockNumber: 300_000,
    blockHash: `0x${"ab".repeat(32)}`
  },
  candidates: []
};

try {
  assert.deepEqual(await readInventoryCheckpoint(checkpointPath), { status: "MISSING", checkpoint: null });
  await writeInventoryCheckpoint(checkpointPath, checkpoint);
  assert.deepEqual(await readInventoryCheckpoint(checkpointPath), { status: "LOADED", checkpoint });
  assert.deepEqual(await readdir(join(temp, "nested")), ["fixed-term.json"]);

  await writeFile(checkpointPath, "{broken", "utf8");
  assert.deepEqual(await readInventoryCheckpoint(checkpointPath), { status: "CORRUPT", checkpoint: null });

  await writeInventoryCheckpoint(checkpointPath, { ...checkpoint, cursor: { ...checkpoint.cursor, blockNumber: 300_001 } });
  const restored = await readInventoryCheckpoint(checkpointPath);
  assert.equal(restored.status, "LOADED");
  assert.equal(restored.checkpoint.cursor.blockNumber, 300_001);
  assert.deepEqual(await readdir(join(temp, "nested")), ["fixed-term.json"]);
} finally {
  await rm(temp, { recursive: true, force: true });
}

console.log("frontend fixed-term inventory checkpoint checks: ok");
