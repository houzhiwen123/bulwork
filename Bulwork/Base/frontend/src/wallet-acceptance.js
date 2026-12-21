export const WALLET_ACCEPTANCE_CLASSIFICATION = "LOCAL-CLEANROOM/MANUAL-WALLET-ACCEPTANCE";
export const WALLET_ACCEPTANCE_CASES = Object.freeze([
  "wc-qr-creation",
  "wc-user-cancellation",
  "wc-expired-qr",
  "wc-session-reconnect",
  "wc-session-deletion",
  "wc-account-scope",
  "wc-chain-mismatch",
  "wc-switch-rejection",
  "wc-mobile-background",
  "wc-transport-loss",
  "hw-locked-device",
  "hw-connection-rejection",
  "hw-approval-review",
  "hw-protocol-review",
  "hw-user-rejection",
  "hw-blind-signing-disabled",
  "hw-disconnect-mid-flow",
  "hw-two-approvals",
  "hw-wrong-network",
  "hw-version-matrix"
]);

const STATUSES = new Set(["NOT_RUN", "PASS", "FAIL", "BLOCKED"]);
const EXECUTION_FIELDS = [
  "owner",
  "executedAt",
  "browser",
  "os",
  "wallet",
  "device",
  "manifestCommit",
  "selectedAccount",
  "observedChainId",
  "evidenceRefs",
  "notes"
];

function requireText(value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${label} is required`);
  return value.trim();
}

function requireVersionedName(value, label) {
  if (!value || typeof value !== "object") throw new TypeError(`${label} is required`);
  return Object.freeze({
    name: requireText(value.name, `${label}.name`),
    version: requireText(value.version, `${label}.version`)
  });
}

function validateExecutedCase(entry) {
  requireText(entry.owner, `${entry.id}.owner`);
  const executedAt = requireText(entry.executedAt, `${entry.id}.executedAt`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(executedAt) || Number.isNaN(Date.parse(executedAt))) {
    throw new TypeError(`${entry.id}.executedAt must be an ISO-8601 UTC timestamp`);
  }
  requireVersionedName(entry.browser, `${entry.id}.browser`);
  requireVersionedName(entry.os, `${entry.id}.os`);
  requireVersionedName(entry.wallet, `${entry.id}.wallet`);
  if (entry.id.startsWith("hw-")) requireVersionedName(entry.device, `${entry.id}.device`);
  if (!/^[0-9a-f]{40}$/.test(entry.manifestCommit || "")) {
    throw new TypeError(`${entry.id}.manifestCommit must be a full lowercase Git commit`);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(entry.selectedAccount || "")) {
    throw new TypeError(`${entry.id}.selectedAccount must be an EVM address`);
  }
  if (entry.observedChainId !== 8453) throw new TypeError(`${entry.id}.observedChainId must be 8453`);
  if (!Array.isArray(entry.evidenceRefs) || entry.evidenceRefs.length === 0) {
    throw new TypeError(`${entry.id}.evidenceRefs must contain redacted evidence references`);
  }
  entry.evidenceRefs.forEach((reference, index) => requireText(reference, `${entry.id}.evidenceRefs[${index}]`));
}

export function validateWalletAcceptanceRecord(record) {
  if (!record || typeof record !== "object") throw new TypeError("wallet acceptance record is required");
  if (record.schemaVersion !== 1) throw new TypeError("wallet acceptance schemaVersion must be 1");
  if (record.classification !== WALLET_ACCEPTANCE_CLASSIFICATION) {
    throw new TypeError(`wallet acceptance classification must be ${WALLET_ACCEPTANCE_CLASSIFICATION}`);
  }
  if (!Array.isArray(record.cases)) throw new TypeError("wallet acceptance cases are required");
  if (record.cases.length !== WALLET_ACCEPTANCE_CASES.length) {
    throw new TypeError(`wallet acceptance record must contain ${WALLET_ACCEPTANCE_CASES.length} cases`);
  }

  const expected = new Set(WALLET_ACCEPTANCE_CASES);
  const seen = new Set();
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 };
  for (const entry of record.cases) {
    if (!entry || typeof entry !== "object") throw new TypeError("wallet acceptance case must be an object");
    const id = requireText(entry.id, "wallet acceptance case id");
    if (!expected.has(id)) throw new TypeError(`unexpected wallet acceptance case: ${id}`);
    if (seen.has(id)) throw new TypeError(`duplicate wallet acceptance case: ${id}`);
    seen.add(id);
    if (!STATUSES.has(entry.status)) throw new TypeError(`${id}.status is invalid`);
    counts[entry.status] += 1;
    if (entry.status === "NOT_RUN") {
      for (const field of EXECUTION_FIELDS) {
        if (Object.hasOwn(entry, field)) throw new TypeError(`${id}.${field} must be absent while status is NOT_RUN`);
      }
    } else {
      validateExecutedCase(entry);
    }
  }
  for (const id of expected) {
    if (!seen.has(id)) throw new TypeError(`missing wallet acceptance case: ${id}`);
  }

  const accepted = counts.PASS === WALLET_ACCEPTANCE_CASES.length;
  const releaseStatus = accepted ? "ACCEPTED" : "NOT_ACCEPTED";
  if (record.releaseStatus !== releaseStatus) {
    throw new TypeError(`wallet acceptance releaseStatus must be ${releaseStatus}`);
  }
  return Object.freeze({
    total: WALLET_ACCEPTANCE_CASES.length,
    passed: counts.PASS,
    failed: counts.FAIL,
    blocked: counts.BLOCKED,
    notRun: counts.NOT_RUN,
    accepted,
    releaseStatus
  });
}

