import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WALLET_ACCEPTANCE_CASES, validateWalletAcceptanceRecord } from "../src/wallet-acceptance.js";

const fixture = JSON.parse(await readFile(new URL("../fixtures/wallet-acceptance-status.json", import.meta.url), "utf8"));
const current = validateWalletAcceptanceRecord(fixture);
assert.deepEqual(current, {
  total: 20,
  passed: 0,
  failed: 0,
  blocked: 0,
  notRun: 20,
  accepted: false,
  releaseStatus: "NOT_ACCEPTED"
});

const forged = structuredClone(fixture);
forged.cases[0].status = "PASS";
assert.throws(() => validateWalletAcceptanceRecord(forged), /owner is required/);

const pollutedNotRun = structuredClone(fixture);
pollutedNotRun.cases[0].owner = "unexecuted tester";
assert.throws(() => validateWalletAcceptanceRecord(pollutedNotRun), /must be absent while status is NOT_RUN/);

const manifestCommit = "a".repeat(40);
const acceptedRecord = {
  ...structuredClone(fixture),
  releaseStatus: "ACCEPTED",
  cases: WALLET_ACCEPTANCE_CASES.map((id, index) => ({
    id,
    status: "PASS",
    owner: `synthetic-tester-${index}`,
    executedAt: "2026-11-30T12:00:00Z",
    browser: { name: "Synthetic Browser", version: "1.0" },
    os: { name: "Synthetic OS", version: "1.0" },
    wallet: { name: "Synthetic Wallet", version: "1.0" },
    ...(id.startsWith("hw-") ? { device: { name: "Synthetic Device", version: "1.0" } } : {}),
    manifestCommit,
    selectedAccount: "0x0000000000000000000000000000000000000001",
    observedChainId: 8453,
    evidenceRefs: [`synthetic://${id}`]
  }))
};
const accepted = validateWalletAcceptanceRecord(acceptedRecord);
assert.equal(accepted.accepted, true);
assert.equal(accepted.passed, 20);
assert.equal(accepted.notRun, 0);

console.log("frontend manual wallet-acceptance record checks: ok");

