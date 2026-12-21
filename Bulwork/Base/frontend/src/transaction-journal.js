export const TRANSACTION_CLASSIFICATION = "LOCAL-CLEANROOM/TRANSACTION-JOURNAL";
export const TRANSACTION_STATUSES = Object.freeze([
  "SUBMITTED",
  "PENDING",
  "CONFIRMED",
  "REVERTED",
  "REPLACED",
  "REORGED",
  "RPC_UNAVAILABLE"
]);

const STATUS_SET = new Set(TRANSACTION_STATUSES);
const MAX_RECORDS = 64;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const SELECTOR = /^0x[0-9a-fA-F]{8}$/;

function requireAddress(value, label) {
  if (typeof value !== "string" || !ADDRESS.test(value)) throw new Error(`${label} is not an address`);
  return value.toLowerCase();
}

function requireHash(value, label) {
  if (typeof value !== "string" || !HASH.test(value)) throw new Error(`${label} is not a hash`);
  return value.toLowerCase();
}

function requireUintString(value, label, { nullable = false } = {}) {
  if (nullable && (value === null || value === undefined)) return null;
  const normalized = String(value);
  if (!/^\d+$/.test(normalized)) throw new Error(`${label} is not an unsigned integer`);
  return BigInt(normalized).toString();
}

function requireTimestamp(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} is not a timestamp`);
  return value;
}

function normalizeDeploymentId(value, { nullable = true } = {}) {
  if (nullable && (value === null || value === undefined || value === "")) return null;
  const normalized = String(value).toLowerCase();
  if (!/^[a-z0-9-]{1,160}$/.test(normalized)) throw new Error("journal deployment id is invalid");
  return normalized;
}

export function summarizeCalldata(data) {
  if (typeof data !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(data)) throw new Error("transaction calldata is invalid");
  return {
    dataSelector: data.length >= 10 ? data.slice(0, 10).toLowerCase() : "0x00000000",
    dataBytes: (data.length - 2) / 2
  };
}

export function normalizeTransactionRecord(record, binding = {}) {
  if (!record || record.schemaVersion !== 1 || record.classification !== TRANSACTION_CLASSIFICATION) {
    throw new Error("transaction record schema is invalid");
  }
  const chainId = Number(record.chainId);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("transaction chain id is invalid");
  const account = requireAddress(record.account, "transaction account");
  if (binding.chainId !== undefined && Number(binding.chainId) !== chainId) throw new Error("transaction chain binding mismatch");
  if (binding.account !== undefined && requireAddress(binding.account, "journal account") !== account) {
    throw new Error("transaction account binding mismatch");
  }
  if (!STATUS_SET.has(record.status)) throw new Error("transaction status is invalid");
  if (record.resumeStatus !== null && record.resumeStatus !== undefined && !STATUS_SET.has(record.resumeStatus)) {
    throw new Error("transaction resume status is invalid");
  }
  if (record.kind !== "approval" && record.kind !== "protocol") throw new Error("transaction kind is invalid");
  const stepIndex = record.stepIndex === null || record.stepIndex === undefined ? null : Number(record.stepIndex);
  if (stepIndex !== null && (!Number.isSafeInteger(stepIndex) || stepIndex < 0)) throw new Error("transaction step index is invalid");
  const dataSelector = String(record.dataSelector || "").toLowerCase();
  if (!SELECTOR.test(dataSelector)) throw new Error("transaction selector is invalid");
  if (!Number.isSafeInteger(record.dataBytes) || record.dataBytes < 0) throw new Error("transaction data length is invalid");
  const receipt = record.receipt === null || record.receipt === undefined ? null : {
    blockNumber: requireUintString(record.receipt.blockNumber, "receipt block number"),
    blockHash: requireHash(record.receipt.blockHash, "receipt block hash"),
    status: requireUintString(record.receipt.status, "receipt status")
  };
  if (!Number.isSafeInteger(record.confirmations) || record.confirmations < 0) {
    throw new Error("transaction confirmations are invalid");
  }
  if (["CONFIRMED", "REVERTED"].includes(record.status) && receipt === null) {
    throw new Error("confirmed transaction receipt is missing");
  }
  if (["SUBMITTED", "REPLACED", "REORGED"].includes(record.status) && receipt !== null) {
    throw new Error("transaction receipt is inconsistent with status");
  }
  if (receipt === null && record.confirmations !== 0) throw new Error("receipt-less transaction has confirmations");
  if (record.status === "CONFIRMED" && receipt.status !== "1") throw new Error("confirmed receipt status is invalid");
  if (record.status === "REVERTED" && receipt.status !== "0") throw new Error("reverted receipt status is invalid");
  if (record.finalized === true && !["CONFIRMED", "REVERTED", "REPLACED"].includes(record.status)) {
    throw new Error("transaction finality is inconsistent with status");
  }
  if (record.status === "REPLACED" && record.finalized !== true) throw new Error("replaced transaction is not final");
  return {
    schemaVersion: 1,
    classification: TRANSACTION_CLASSIFICATION,
    chainId,
    account,
    hash: requireHash(record.hash, "transaction hash"),
    kind: record.kind,
    stepIndex,
    to: requireAddress(record.to, "transaction target"),
    dataSelector,
    dataBytes: record.dataBytes,
    value: requireUintString(record.value ?? "0", "transaction value"),
    nonce: requireUintString(record.nonce, "transaction nonce", { nullable: true }),
    submittedAt: requireTimestamp(record.submittedAt, "submitted time"),
    updatedAt: requireTimestamp(record.updatedAt, "updated time"),
    status: record.status,
    resumeStatus: record.resumeStatus ?? null,
    confirmations: record.confirmations,
    finalized: record.finalized === true,
    receipt,
    error: record.error === null || record.error === undefined ? null : String(record.error).slice(0, 500)
  };
}

export function createTransactionRecord({ chainId, account, hash, transaction, kind, stepIndex = null, now = Date.now() }) {
  const { dataSelector, dataBytes } = summarizeCalldata(transaction.data || "0x");
  return normalizeTransactionRecord({
    schemaVersion: 1,
    classification: TRANSACTION_CLASSIFICATION,
    chainId,
    account,
    hash,
    kind,
    stepIndex,
    to: transaction.to,
    dataSelector,
    dataBytes,
    value: BigInt(transaction.value || "0x0").toString(),
    nonce: transaction.nonce === undefined ? null : BigInt(transaction.nonce).toString(),
    submittedAt: now,
    updatedAt: now,
    status: "SUBMITTED",
    resumeStatus: null,
    confirmations: 0,
    finalized: false,
    receipt: null,
    error: null
  });
}

export function journalStorageKey(chainId, account, deploymentId = null) {
  const deployment = normalizeDeploymentId(deploymentId);
  const scope = deployment === null ? "" : `${deployment}:`;
  return `factor-cleanroom:transaction-journal:v1:${Number(chainId)}:${scope}${requireAddress(account, "journal account")}`;
}

export function readTransactionJournal(storage, binding) {
  if (!storage || typeof storage.getItem !== "function") return { status: "UNAVAILABLE", records: [] };
  const deploymentId = normalizeDeploymentId(binding.deploymentId);
  const key = journalStorageKey(binding.chainId, binding.account, deploymentId);
  let raw;
  try {
    raw = storage.getItem(key);
  } catch {
    return { status: "UNAVAILABLE", records: [] };
  }
  if (raw === null) return { status: "MISSING", records: [] };
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      parsed.classification !== TRANSACTION_CLASSIFICATION ||
      Number(parsed.chainId) !== Number(binding.chainId) ||
      requireAddress(parsed.account, "stored journal account") !== requireAddress(binding.account, "journal account") ||
      normalizeDeploymentId(parsed.deploymentId) !== deploymentId ||
      !Array.isArray(parsed.records)
    ) {
      throw new Error("transaction journal schema is invalid");
    }
    if (parsed.records.length > MAX_RECORDS) throw new Error("transaction journal exceeds the record limit");
    return {
      status: "LOADED",
      records: parsed.records.map((record) => normalizeTransactionRecord(record, binding))
    };
  } catch {
    return { status: "CORRUPT", records: [] };
  }
}

export function upsertTransactionRecord(records, record, binding = {}) {
  const normalized = normalizeTransactionRecord(record, binding);
  return [normalized, ...records.filter((item) => item.hash.toLowerCase() !== normalized.hash)]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_RECORDS);
}

export function writeTransactionJournal(storage, binding, records) {
  if (!storage || typeof storage.setItem !== "function") return false;
  const deploymentId = normalizeDeploymentId(binding.deploymentId);
  const normalized = records.slice(0, MAX_RECORDS).map((record) => normalizeTransactionRecord(record, binding));
  try {
    storage.setItem(journalStorageKey(binding.chainId, binding.account, deploymentId), JSON.stringify({
      schemaVersion: 1,
      classification: TRANSACTION_CLASSIFICATION,
      chainId: Number(binding.chainId),
      account: requireAddress(binding.account, "journal account"),
      deploymentId,
      records: normalized
    }));
    return true;
  } catch {
    return false;
  }
}

export function transactionExplorerHref(explorerUrl, hash) {
  const normalizedHash = requireHash(hash, "transaction hash");
  if (typeof explorerUrl !== "string" || explorerUrl.trim() === "") return null;
  try {
    const url = new URL(explorerUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return `${url.toString().replace(/\/$/, "")}/tx/${normalizedHash}`;
  } catch {
    return null;
  }
}

export function transactionNeedsPolling(record) {
  return record.finalized !== true && record.status !== "REPLACED";
}

export function transactionBlocksSubmission(record) {
  return ["SUBMITTED", "PENDING", "REORGED", "RPC_UNAVAILABLE"].includes(record?.status);
}

export function transactionStatusMessage(record) {
  const subject = record?.kind === "approval" ? "Token approval" : "Transaction";
  const confirmations = Number.isSafeInteger(record?.confirmations) ? record.confirmations : 0;
  const messages = {
    SUBMITTED: `${subject} submitted. Waiting for Base to return a receipt. Do not resubmit.`,
    PENDING: `${subject} is pending with ${confirmations} confirmation${confirmations === 1 ? "" : "s"}. Do not resubmit.`,
    RPC_UNAVAILABLE: `RPC is temporarily unavailable. The ${subject.toLowerCase()} hash is saved and recovery will continue automatically. Do not resubmit.`,
    REORGED: `A chain reorganization was detected. The ${subject.toLowerCase()} is not final and monitoring will continue. Do not resubmit.`,
    CONFIRMED: `${subject} confirmed with ${confirmations} confirmation${confirmations === 1 ? "" : "s"}.`,
    REVERTED: `${subject} reverted onchain. No successful protocol state change was recorded.`,
    REPLACED: `${subject} was replaced or dropped. Review the wallet before trying again.`
  };
  return messages[record?.status] || `${subject} status is unavailable.`;
}
