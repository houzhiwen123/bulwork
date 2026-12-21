import { readMarket } from "./src/keeper-market.js";
import { buildSingleAssetUsdPlan, usdRouterLimits } from "./src/wallet.js";
import { readFile } from "node:fs/promises";

export const READ_SELECTORS = Object.freeze({
  balanceOf: "0x70a08231",
  bondMaturityDate: "0x065dad8f",
  computeMintAmt: "0x33bce7f7",
  computeRedemptionAmts: "0xef98f884",
  previewRedeemInKind: "0x4369b4a8",
  controllerFlashMint: "0x00a9fae0",
  controllerFlashRedeem: "0x6366884c",
  routerDepositUnderlying: "0x13297e55",
  routerRedeemUnderlying: "0x62c73c62",
  getTvl: "0x97b3fcaa",
  getValidPrice: "0x27c17194",
  isValidBond: "0x11220719",
  isValidTranche: "0x1e917fba",
  keeper: "0xaced1661",
  paused: "0x5c975abb",
  reserves: "0x75172a8b",
  systemOpsPaused: "0x282e21b1",
  systemDeviations: "0xf44cd123",
  systemReserveState: "0xf1238945",
  totalSupply: "0x18160ddd",
  trancheData: "0x73d4a13a",
  userOpsPaused: "0x917b7b42"
});

export const READ_ONLY_ABI = Object.freeze({
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/BNB-DESIGN",
  transport: Object.freeze({
    endpoints: Object.freeze([
      Object.freeze({ method: "GET", path: "/api/config" }),
      Object.freeze({ method: "GET", path: "/api/history" }),
      Object.freeze({ method: "GET", path: "/api/runtime" }),
      Object.freeze({ method: "POST", path: "/api/quote" })
    ]),
    rpcMethods: Object.freeze(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_call", "eth_getLogs"]),
    loopbackOnly: true,
    signing: false,
    broadcast: false
  }),
  quote: Object.freeze({
    products: Object.freeze(["junior", "senior", "usd"]),
    paths: Object.freeze(["direct", "vault", "router"]),
    operations: Object.freeze(["mint", "redeem"]),
    requestFields: Object.freeze(["product", "path", "operation", "amount", "perpAmount"]),
    responseFields: Object.freeze([
      "classification",
      "chainId",
      "product",
      "path",
      "operation",
      "amount",
      "target",
      "calldata",
      "fields",
      "limits",
      "availability",
      "boundary",
      "simulation"
    ]),
    classifications: Object.freeze(["LOCAL-CLEANROOM VIEW", "SYNTHETIC-LOCAL ETH_CALL"]),
    limitingLegs: Object.freeze(["ZERO", "BOTH", "UNDERLYING", "PERP", "ROUNDING"]),
    availability: Object.freeze([
      "SUFFICIENT",
      "INSUFFICIENT_UNDERLYING",
      "INSUFFICIENT_PERP",
      "INSUFFICIENT_BOTH"
    ])
  }),
  snapshot: Object.freeze({
    connectedFields: Object.freeze([
      "connected",
      "classification",
      "chainId",
      "blockNumber",
      "blockHash",
      "rpc",
      "controller",
      "perpSr",
      "perpJr",
      "state",
      "reserves",
      "vaults",
      "fixedTermBonds",
      "fixedTermInventory",
      "keeperTasks"
    ]),
    disconnectedFields: Object.freeze(["connected", "classification", "reason"])
  }),
  history: Object.freeze({
    connectedFields: Object.freeze(["connected", "classification", "asOfTimestamp", "events"]),
    eventFields: Object.freeze([
      "blockTimestamp", "subDR", "vmDR", "perpJrVM", "perpSrReserveValue", "perpJrReserveValue",
      "perpSrPrice", "perpJrPrice", "underlyingPrice", "rebalanceValue", "isPerpSrPayer"
    ])
  }),
  dom: Object.freeze({
    tradeCard: "trade-card",
    amountInput: "amount-input",
    perpInput: "perp-input",
    quoteOutput: "quote-output",
    quoteNote: "quote-note",
    previewButton: "preview-button",
    quoteTrace: "quote-trace"
  })
});

const KEEPER_TASKS = Object.freeze([
  ["controller_upkeep", "controller", "0x2cf4704a", 10, ["0x00219cf1"]],
  ["controller_rollover", "controller", "0xb056b49a", 20, ["0xbbb27b39"]],
  ["controller_rebalance", "controller", "0x7d7c2a1c", 30, ["0xb4675acc", "0xa3b3f090"]],
  ["junior_vault_rebalance", "jrVault", "0x7d7c2a1c", 40, ["0x00219cf1", "0xa3b3f090", "0xf0b62b3b"]],
  ["senior_vault_rebalance", "srVault", "0x7d7c2a1c", 41, ["0x00219cf1", "0xa3b3f090", "0xf0b62b3b"]],
  ["usd_vault_upkeep", "usdVault", "0x2cf4704a", 50, ["0x00219cf1"]],
  ["usd_vault_rebalance", "usdVault", "0x7d7c2a1c", 60, ["0x00219cf1", "0xa3b3f090", "0xf0b62b3b"]]
]);

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const MAX_UINT256 = (1n << 256n) - 1n;
const FIXED_TERM_LOG_CHUNK_BLOCKS = 5_000n;
const MAX_FIXED_TERM_CHECKPOINT_CANDIDATES = 4_096;
const BOND_CREATED_TOPIC = "0xfac2dd8c87748a58b4fff414cd12defff6d76fc0dfca0af352480a0c5a8190c9";
const FIXED_TERM_CHECKPOINT_CLASSIFICATION = "LOCAL-CLEANROOM/FIXED-TERM-INVENTORY-CHECKPOINT";

export function requireLoopbackRpc(value) {
  const url = new URL(value);
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error("frontend runtime only accepts a loopback RPC URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("frontend runtime RPC must use HTTP(S)");
  }
  return url.toString();
}

export async function readHistorySnapshot({ historyPath } = {}) {
  if (!historyPath) return { connected: false, classification: "LOCAL-CLEANROOM", reason: "HISTORY_NOT_CONFIGURED" };
  let payload;
  try {
    payload = JSON.parse(await readFile(historyPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return { connected: false, classification: "LOCAL-CLEANROOM", reason: "HISTORY_NOT_FOUND" };
    throw error;
  }
  if (!String(payload.classification || "").startsWith("LOCAL-CLEANROOM")) {
    throw new Error("refusing history not classified LOCAL-CLEANROOM");
  }
  if (payload.schemaVersion !== 1 || !Array.isArray(payload.events)) throw new Error("invalid local history schema");
  const fields = READ_ONLY_ABI.history.eventFields;
  const events = payload.events.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`invalid local history event ${index}`);
    for (const field of fields) {
      if (!(field in entry)) throw new Error(`local history event ${index} missing ${field}`);
    }
    const numericFields = fields.filter((field) => field !== "isPerpSrPayer");
    if (numericFields.some((field) => !/^\d+$/.test(String(entry[field]))) || typeof entry.isPerpSrPayer !== "boolean") {
      throw new Error(`invalid local history event ${index} types`);
    }
    return Object.fromEntries(fields.map((field) => [field, entry[field]]));
  }).sort((left, right) => Number(left.blockTimestamp) - Number(right.blockTimestamp));
  const asOfTimestamp = String(payload.asOfTimestamp || events.at(-1)?.blockTimestamp || "0");
  if (!/^\d+$/.test(asOfTimestamp)) throw new Error("invalid local history asOfTimestamp");
  return { connected: true, classification: String(payload.classification), asOfTimestamp, events };
}

export function decodeWords(value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]*$/.test(value)) {
    throw new Error("invalid eth_call result");
  }
  const body = value.slice(2);
  if (body.length === 0 || body.length % 64 !== 0) {
    throw new Error("eth_call result is not word aligned");
  }
  return Array.from(
    { length: body.length / 64 },
    (_, index) => BigInt(`0x${body.slice(index * 64, (index + 1) * 64)}`)
  );
}

function wordAddress(value) {
  return `0x${value.toString(16).padStart(64, "0").slice(-40)}`;
}

function encodeUint(value) {
  const amount = BigInt(value);
  if (amount < 0n || amount > MAX_UINT256) throw new Error("quote amount is outside uint256");
  return amount.toString(16).padStart(64, "0");
}

function encodeAddress(value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error("invalid quote address");
  }
  return value.slice(2).toLowerCase().padStart(64, "0");
}

function calldata(selector, words) {
  return `${selector}${words.join("")}`;
}

export function decodeReserveTokens(value) {
  const words = decodeWords(value);
  const tupleStart = Number(words[0] / 32n);
  const underlyingBal = words[tupleStart];
  const arrayStart = tupleStart + Number(words[tupleStart + 1] / 32n);
  const length = Number(words[arrayStart]);
  if (!Number.isSafeInteger(length) || arrayStart + 1 + length * 2 > words.length) {
    throw new Error("invalid reserve tuple array");
  }
  const tranches = Array.from({ length }, (_, index) => ({
    token: wordAddress(words[arrayStart + 1 + index * 2]),
    balance: words[arrayStart + 2 + index * 2].toString()
  }));
  return { underlyingBal: underlyingBal.toString(), tranches };
}

async function rpcRequest(rpcUrl, method, params, fetchImpl) {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(`RPC ${payload.error.code}: ${payload.error.message}`);
  if (payload.result === undefined) throw new Error(`RPC ${method} returned no result`);
  return payload.result;
}

async function ethCall(rpcUrl, to, data, fetchImpl, blockTag = "latest") {
  return rpcRequest(rpcUrl, "eth_call", [{ to, data }, blockTag], fetchImpl);
}

function revertData(error) {
  const value = error?.data;
  if (typeof value === "string") return value;
  if (typeof value?.data === "string") return value.data;
  if (typeof value?.result === "string") return value.result;
  return "0x";
}

async function simulateCall(rpcUrl, from, to, data, benignSelectors, fetchImpl, blockTag = "latest") {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ from, to, data }, blockTag] })
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload.error) return { status: "EXECUTABLE", selector: null };
  const selector = revertData(payload.error).slice(0, 10).toLowerCase();
  return { status: benignSelectors.includes(selector) ? "IDLE" : "BLOCKED", selector };
}

async function previewCall(rpcUrl, from, to, data, fetchImpl) {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ from, to, data }, "latest"] })
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload.error) return { status: "SUCCESS", output: payload.result, selector: null };
  const dataValue = revertData(payload.error);
  return {
    status: "REVERT",
    output: null,
    selector: dataValue.length >= 10 ? dataValue.slice(0, 10).toLowerCase() : "0x",
    revertData: dataValue
  };
}

function requireAddress(contracts, key) {
  const value = contracts?.[key];
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`deployment manifest is missing ${key}`);
  }
  return value;
}

function fixedTermBondPairs(manifest) {
  const configured = manifest.wiring?.bondSystem?.fixedTermBonds;
  const pairs = Array.isArray(configured) && configured.length > 0
    ? configured
    : [{ senior: manifest.contracts?.firstBondSr, junior: manifest.contracts?.firstBondJr }];
  return pairs.map((pair, inventoryIndex) => ({
    senior: requireAddress(pair, "senior"),
    junior: requireAddress(pair, "junior"),
    inventoryIndex,
    source: "MANIFEST_SEED",
    expectedBondID: null,
    observedBlockNumber: null,
    observedTransactionIndex: null,
    observedLogIndex: null
  }));
}

export async function readFrontendConfig({
  manifestPath,
  transactionMode = "preview",
  walletConnectMode = "disabled",
  walletConnectProjectId = ""
} = {}) {
  if (!manifestPath) {
    return { connected: false, transactionMode: "preview", reason: "NO_DEPLOYMENT_MANIFEST" };
  }
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { connected: false, transactionMode: "preview", reason: "DEPLOYMENT_MANIFEST_NOT_FOUND" };
    }
    throw error;
  }
  if (!String(manifest.classification || "").includes("LOCAL-CLEANROOM")) {
    throw new Error("refusing a deployment manifest not classified LOCAL-CLEANROOM");
  }
  if (manifest.schemaVersion !== 2) {
    return { connected: false, transactionMode: "preview", reason: "DEPLOYMENT_MANIFEST_INCOMPATIBLE" };
  }
  const contracts = {
    controller: requireAddress(manifest.contracts, "controller"),
    underlying: requireAddress(manifest.contracts, "underlying"),
    usd: requireAddress(manifest.contracts, "usd"),
    perpSr: requireAddress(manifest.contracts, "perpSr"),
    perpJr: requireAddress(manifest.contracts, "perpJr"),
    jrVault: requireAddress(manifest.contracts, "jrVault"),
    srVault: requireAddress(manifest.contracts, "srVault"),
    usdVault: requireAddress(manifest.contracts, "usdVault"),
    underlyingRouter: requireAddress(manifest.contracts, "underlyingRouter"),
    manager: requireAddress(manifest.contracts, "manager"),
    firstBondSr: requireAddress(manifest.contracts, "firstBondSr"),
    firstBondJr: requireAddress(manifest.contracts, "firstBondJr")
  };
  for (const key of ["usdRouter", "dexStrategy", "pairRouter", "underlyingOracle"]) {
    if (manifest.contracts[key]) contracts[key] = requireAddress(manifest.contracts, key);
  }
  const deploymentId = `${contracts.controller.toLowerCase()}-${String(
    manifest.blockHash || `block-${manifest.blockNumber ?? "unknown"}`
  ).toLowerCase()}`;
  const fixedTermBonds = fixedTermBondPairs(manifest).map(({ senior, junior, inventoryIndex }) => ({
    senior,
    junior,
    inventoryIndex
  }));
  const enabled = transactionMode === "enabled";
  const chainId = Number(manifest.chainId);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("deployment manifest chainId is invalid");
  const isBase = chainId === 8453;
  const localRpcUrl = isBase ? null : requireLoopbackRpc(manifest.rpcUrl || "");
  const walletChain = isBase
    ? {
        id: 8453,
        hexId: "0x2105",
        name: "Base",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: ["https://mainnet.base.org"],
        blockExplorerUrls: ["https://basescan.org"]
      }
    : {
        id: chainId,
        hexId: `0x${chainId.toString(16)}`,
        name: "Factor Cleanroom Local",
        nativeCurrency: { name: "Local Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: [localRpcUrl],
        blockExplorerUrls: []
      };
  const walletConnectRequested = walletConnectMode === "enabled";
  const projectId = typeof walletConnectProjectId === "string" ? walletConnectProjectId.trim() : "";
  const walletConnectEnabled = isBase && walletConnectRequested && projectId !== "";
  return {
    connected: true,
    schemaVersion: 1,
    classification: `${manifest.classification} · FRONTEND-${enabled ? "TRANSACTION" : "PREVIEW"}`,
    transactionMode: enabled ? "enabled" : "preview",
    chainId,
    chainHex: walletChain.hexId,
    explorerUrl: walletChain.blockExplorerUrls[0] || null,
    deploymentId,
    walletChain,
    walletConnect: {
      enabled: walletConnectEnabled,
      configured: projectId !== "",
      projectId: walletConnectEnabled ? projectId : null,
      status: walletConnectRequested
        ? (!isBase ? "UNSUPPORTED_LOCAL_CHAIN" : projectId ? "CONFIGURED" : "PROJECT_ID_MISSING")
        : "DISABLED",
      provider: "@walletconnect/universal-provider",
      version: "2.26.1",
      license: "WalletConnect Community License"
    },
    contracts,
    ...(manifest.usdRouterDrLimits !== undefined ? {usdRouterDrLimits:usdRouterLimits(manifest.usdRouterDrLimits)} : {}),
    products: {
      junior: { vault: contracts.jrVault, perp: contracts.perpJr },
      senior: { vault: contracts.srVault, perp: contracts.perpSr },
      usd: { vault: contracts.usdVault, perp: contracts.perpSr }
    },
    fixedTermBonds,
    decimals: { underlying: 8, usd: 6, perp: 8, notes: 18 },
    deployment: {
      blockNumber: manifest.blockNumber ?? null,
      blockHash: manifest.blockHash ?? null
    }
  };
}

async function loadLocalDeployment({ manifestPath, rpcUrl }) {
  if (!manifestPath) throw new Error("NO_DEPLOYMENT_MANIFEST");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!String(manifest.classification || "").includes("LOCAL-CLEANROOM")) {
    throw new Error("refusing a deployment manifest not classified LOCAL-CLEANROOM");
  }
  if (manifest.schemaVersion !== 2) throw new Error("DEPLOYMENT_MANIFEST_INCOMPATIBLE");
  const safeRpcUrl = requireLoopbackRpc(rpcUrl || manifest.rpcUrl || "");
  return { manifest, safeRpcUrl };
}

function decodeTrancheData(value) {
  const words = decodeWords(value);
  if (words.length !== 14) throw new Error("unexpected clean-room tranche data shape");
  return {
    totalSupply: words[0].toString(),
    trancheClaim: words[1].toString(),
    totalClaim: words[2].toString(),
    volatilityMultiplier: words[3].toString(),
    underlyingOpenPrice: words[4].toString(),
    isMature: words[5] !== 0n,
    secondsToMaturity: words[6].toString(),
    trancheRatio: words[7].toString(),
    valueRatio: words[8].toString(),
    bondID: `0x${words[9].toString(16).padStart(64, "0")}`,
    isSenior: words[10] !== 0n,
    token: wordAddress(words[11]),
    counterpart: wordAddress(words[12]),
    manager: wordAddress(words[13])
  };
}

function blockQuantity(value) {
  return `0x${BigInt(value).toString(16)}`;
}

function requireBlockHash(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${label} is not a block hash`);
  }
  return value.toLowerCase();
}

function requireSafeBlockNumber(value, label) {
  const number = typeof value === "number" ? value : Number(BigInt(value));
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`${label} is not a safe block number`);
  return number;
}

async function readBlockIdentity(safeRpcUrl, blockTag, fetchImpl) {
  const block = await rpcRequest(safeRpcUrl, "eth_getBlockByNumber", [blockTag, false], fetchImpl);
  if (block === null) return null;
  if (typeof block !== "object") throw new Error("unexpected block response shape");
  return {
    blockNumber: requireSafeBlockNumber(block.number, "block number"),
    blockHash: requireBlockHash(block.hash, "block hash")
  };
}

function decodeBondCreatedLog(log, manager, underlying) {
  if (log?.removed === true) return null;
  if (typeof log?.address !== "string" || log.address.toLowerCase() !== manager.toLowerCase()) {
    throw new Error("fixed-term inventory log has the wrong manager");
  }
  if (!Array.isArray(log.topics) || log.topics.length !== 2 || log.topics[0]?.toLowerCase() !== BOND_CREATED_TOPIC) {
    throw new Error("fixed-term inventory log has an unexpected topic layout");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(log.topics[1] || "")) {
    throw new Error("fixed-term inventory log has an invalid bond id");
  }
  const words = decodeWords(log.data);
  if (words.length !== 6) throw new Error("fixed-term inventory log has an unexpected data layout");
  const eventUnderlying = wordAddress(words[0]);
  if (eventUnderlying.toLowerCase() !== underlying.toLowerCase()) {
    throw new Error("fixed-term inventory log has an unexpected underlying asset");
  }
  const senior = wordAddress(words[3]);
  const junior = wordAddress(words[4]);
  if (senior.toLowerCase() === junior.toLowerCase()) {
    throw new Error("fixed-term inventory log repeats the same tranche address");
  }
  return {
    senior,
    junior,
    source: "BOND_CREATED_LOG",
    expectedBondID: log.topics[1].toLowerCase(),
    observedBlockNumber: Number(BigInt(log.blockNumber)),
    observedTransactionIndex: Number(BigInt(log.transactionIndex)),
    observedLogIndex: Number(BigInt(log.logIndex))
  };
}

async function scanFixedTermBondPairs(safeRpcUrl, manifest, fromBlockValue, toBlockValue, fetchImpl) {
  const manager = requireAddress(manifest.contracts, "manager");
  const underlying = requireAddress(manifest.contracts, "underlying");
  const fromBlock = BigInt(fromBlockValue);
  const toBlock = BigInt(toBlockValue);
  if (toBlock < fromBlock) return [];
  const logs = [];
  for (let start = fromBlock; start <= toBlock; start += FIXED_TERM_LOG_CHUNK_BLOCKS) {
    const end = start + FIXED_TERM_LOG_CHUNK_BLOCKS - 1n < toBlock
      ? start + FIXED_TERM_LOG_CHUNK_BLOCKS - 1n
      : toBlock;
    const page = await rpcRequest(safeRpcUrl, "eth_getLogs", [{
      address: manager,
      fromBlock: blockQuantity(start),
      toBlock: blockQuantity(end),
      topics: [BOND_CREATED_TOPIC]
    }], fetchImpl);
    if (!Array.isArray(page)) throw new Error("fixed-term inventory log response is not an array");
    logs.push(...page);
  }
  return logs
    .map((log) => decodeBondCreatedLog(log, manager, underlying))
    .filter(Boolean)
    .sort((left, right) =>
      left.observedBlockNumber - right.observedBlockNumber ||
      left.observedTransactionIndex - right.observedTransactionIndex ||
      left.observedLogIndex - right.observedLogIndex
    );
}

function normalizeCheckpointCandidate(candidate, deploymentBlock, cursorBlock) {
  if (candidate?.source !== "BOND_CREATED_LOG") throw new Error("checkpoint candidate has the wrong source");
  const senior = requireAddress(candidate, "senior");
  const junior = requireAddress(candidate, "junior");
  if (senior.toLowerCase() === junior.toLowerCase()) throw new Error("checkpoint candidate repeats a tranche");
  if (typeof candidate.expectedBondID !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(candidate.expectedBondID)) {
    throw new Error("checkpoint candidate has an invalid bond id");
  }
  const observedBlockNumber = requireSafeBlockNumber(candidate.observedBlockNumber, "candidate block number");
  const observedTransactionIndex = requireSafeBlockNumber(candidate.observedTransactionIndex, "candidate transaction index");
  const observedLogIndex = requireSafeBlockNumber(candidate.observedLogIndex, "candidate log index");
  if (observedBlockNumber <= deploymentBlock || observedBlockNumber > cursorBlock) {
    throw new Error("checkpoint candidate is outside the cursor range");
  }
  return {
    senior,
    junior,
    source: "BOND_CREATED_LOG",
    expectedBondID: candidate.expectedBondID.toLowerCase(),
    observedBlockNumber,
    observedTransactionIndex,
    observedLogIndex
  };
}

function mergeEventCandidates(candidates) {
  const byBondID = new Map();
  const sorted = [...candidates].sort((left, right) =>
    left.observedBlockNumber - right.observedBlockNumber ||
    left.observedTransactionIndex - right.observedTransactionIndex ||
    left.observedLogIndex - right.observedLogIndex
  );
  for (const candidate of sorted) {
    const existing = byBondID.get(candidate.expectedBondID);
    if (existing) {
      if (
        existing.senior.toLowerCase() !== candidate.senior.toLowerCase() ||
        existing.junior.toLowerCase() !== candidate.junior.toLowerCase()
      ) {
        throw new Error("fixed-term checkpoint contains conflicting tranche pairs");
      }
      continue;
    }
    byBondID.set(candidate.expectedBondID, candidate);
  }
  return [...byBondID.values()];
}

function parseInventoryCheckpoint(checkpoint, { chainId, manager, underlying, deploymentBlock }) {
  if (checkpoint === null || checkpoint === undefined) return { accepted: false, reason: "MISSING" };
  try {
    if (
      checkpoint.schemaVersion !== 1 ||
      checkpoint.classification !== FIXED_TERM_CHECKPOINT_CLASSIFICATION ||
      checkpoint.chainId !== chainId ||
      String(checkpoint.manager || "").toLowerCase() !== manager.toLowerCase() ||
      String(checkpoint.underlying || "").toLowerCase() !== underlying.toLowerCase() ||
      checkpoint.deploymentBlock !== deploymentBlock
    ) {
      return { accepted: false, reason: "BINDING_MISMATCH" };
    }
    const cursorBlock = requireSafeBlockNumber(checkpoint.cursor?.blockNumber, "checkpoint cursor");
    const cursorHash = requireBlockHash(checkpoint.cursor?.blockHash, "checkpoint cursor hash");
    if (cursorBlock < deploymentBlock) throw new Error("checkpoint cursor predates deployment");
    if (!Array.isArray(checkpoint.candidates) || checkpoint.candidates.length > MAX_FIXED_TERM_CHECKPOINT_CANDIDATES) {
      throw new Error("checkpoint candidate list is invalid");
    }
    const candidates = mergeEventCandidates(checkpoint.candidates.map((candidate) =>
      normalizeCheckpointCandidate(candidate, deploymentBlock, cursorBlock)
    ));
    return { accepted: true, cursorBlock, cursorHash, candidates };
  } catch {
    return { accepted: false, reason: "INVALID" };
  }
}

async function readFixedTermBonds(
  safeRpcUrl,
  manifest,
  chainId,
  headBlock,
  fetchImpl,
  inventoryCheckpoint,
  inventoryCheckpointLoadStatus
) {
  const blockTag = blockQuantity(headBlock.blockNumber);
  const manager = requireAddress(manifest.contracts, "manager");
  const underlying = requireAddress(manifest.contracts, "underlying");
  const deploymentBlock = requireSafeBlockNumber(manifest.blockNumber, "deployment manifest inventory start block");
  const parsed = parseInventoryCheckpoint(inventoryCheckpoint, { chainId, manager, underlying, deploymentBlock });
  let eventCandidates = [];
  let scanFromBlock = deploymentBlock + 1;
  let checkpointStatus = inventoryCheckpointLoadStatus === "CORRUPT" ? "CORRUPT_REBUILT" : "COLD_START";
  if (parsed.accepted) {
    const canonicalCursor = parsed.cursorBlock === headBlock.blockNumber
      ? headBlock
      : parsed.cursorBlock < headBlock.blockNumber
        ? await readBlockIdentity(safeRpcUrl, blockQuantity(parsed.cursorBlock), fetchImpl)
        : null;
    if (canonicalCursor?.blockHash === parsed.cursorHash) {
      eventCandidates = parsed.candidates;
      scanFromBlock = parsed.cursorBlock + 1;
      checkpointStatus = "RESUMED";
    } else {
      checkpointStatus = "REORG_REBUILT";
    }
  } else if (parsed.reason === "BINDING_MISMATCH") {
    checkpointStatus = "BINDING_MISMATCH_REBUILT";
  } else if (parsed.reason === "INVALID") {
    checkpointStatus = "INVALID_REBUILT";
  }
  const scannedCandidates = await scanFixedTermBondPairs(
    safeRpcUrl,
    manifest,
    scanFromBlock,
    headBlock.blockNumber,
    fetchImpl
  );
  eventCandidates = mergeEventCandidates([...eventCandidates, ...scannedCandidates]);
  if (eventCandidates.length > MAX_FIXED_TERM_CHECKPOINT_CANDIDATES) {
    throw new Error("fixed-term checkpoint candidate limit exceeded");
  }
  const candidates = [
    ...fixedTermBondPairs(manifest),
    ...eventCandidates
  ];
  const validated = await Promise.all(candidates.map(async (candidate) => {
    const { senior, junior } = candidate;
    const [seniorHex, juniorHex] = await Promise.all([
      ethCall(safeRpcUrl, senior, READ_SELECTORS.trancheData, fetchImpl, blockTag),
      ethCall(safeRpcUrl, junior, READ_SELECTORS.trancheData, fetchImpl, blockTag)
    ]);
    const seniorData = decodeTrancheData(seniorHex);
    const juniorData = decodeTrancheData(juniorHex);
    if (
      seniorData.bondID !== juniorData.bondID ||
      !seniorData.isSenior || juniorData.isSenior ||
      seniorData.token.toLowerCase() !== senior.toLowerCase() ||
      juniorData.token.toLowerCase() !== junior.toLowerCase() ||
      seniorData.counterpart.toLowerCase() !== junior.toLowerCase() ||
      juniorData.counterpart.toLowerCase() !== senior.toLowerCase() ||
      seniorData.manager.toLowerCase() !== manager.toLowerCase() ||
      juniorData.manager.toLowerCase() !== manager.toLowerCase() ||
      (candidate.expectedBondID !== null && seniorData.bondID !== candidate.expectedBondID)
    ) {
      throw new Error("fixed-term bond inventory metadata mismatch");
    }
    const [maturityHex, validBondHex, validSeniorHex, validJuniorHex] = await Promise.all([
      ethCall(safeRpcUrl, manager, calldata(READ_SELECTORS.bondMaturityDate, [seniorData.bondID.slice(2)]), fetchImpl, blockTag),
      ethCall(safeRpcUrl, manager, calldata(READ_SELECTORS.isValidBond, [seniorData.bondID.slice(2)]), fetchImpl, blockTag),
      ethCall(safeRpcUrl, manager, calldata(READ_SELECTORS.isValidTranche, [encodeAddress(senior)]), fetchImpl, blockTag),
      ethCall(safeRpcUrl, manager, calldata(READ_SELECTORS.isValidTranche, [encodeAddress(junior)]), fetchImpl, blockTag)
    ]);
    const maturityWords = decodeWords(maturityHex);
    const validBondWords = decodeWords(validBondHex);
    const validSeniorWords = decodeWords(validSeniorHex);
    const validJuniorWords = decodeWords(validJuniorHex);
    if (
      maturityWords.length !== 1 || validBondWords.length !== 1 ||
      validSeniorWords.length !== 1 || validJuniorWords.length !== 1
    ) {
      throw new Error("unexpected fixed-term manager result shape");
    }
    if (validBondWords[0] === 0n || validSeniorWords[0] === 0n || validJuniorWords[0] === 0n) {
      throw new Error("fixed-term inventory is not registered by the configured manager");
    }
    return {
      bondID: seniorData.bondID,
      maturityDate: maturityWords[0].toString(),
      isMature: seniorData.isMature && juniorData.isMature,
      secondsToMaturity: seniorData.secondsToMaturity,
      source: candidate.source,
      observedBlockNumber: candidate.observedBlockNumber,
      observedTransactionIndex: candidate.observedTransactionIndex,
      observedLogIndex: candidate.observedLogIndex,
      senior: seniorData,
      junior: juniorData
    };
  }));
  const bonds = [];
  const byBondID = new Map();
  for (const bond of validated) {
    const existing = byBondID.get(bond.bondID);
    if (existing) {
      if (
        existing.senior.token.toLowerCase() !== bond.senior.token.toLowerCase() ||
        existing.junior.token.toLowerCase() !== bond.junior.token.toLowerCase()
      ) {
        throw new Error("fixed-term inventory contains conflicting tranche pairs");
      }
      continue;
    }
    const normalized = { ...bond, inventoryIndex: bonds.length };
    byBondID.set(bond.bondID, normalized);
    bonds.push(normalized);
  }
  const confirmedHead = await readBlockIdentity(safeRpcUrl, blockQuantity(headBlock.blockNumber), fetchImpl);
  if (confirmedHead?.blockHash !== headBlock.blockHash) {
    throw new Error("chain changed while building the fixed-term inventory checkpoint");
  }
  return {
    bonds,
    inventory: {
      classification: "LOCAL-CLEANROOM/EVENT-BACKED",
      fromBlock: deploymentBlock + 1,
      toBlock: headBlock.blockNumber,
      scanFromBlock,
      scannedBlocks: Math.max(0, headBlock.blockNumber - scanFromBlock + 1),
      logPageBlocks: Number(FIXED_TERM_LOG_CHUNK_BLOCKS),
      checkpointStatus,
      checkpointCursorBlock: headBlock.blockNumber,
      manifestSeeds: candidates.filter((candidate) => candidate.source === "MANIFEST_SEED").length,
      eventCandidates: candidates.filter((candidate) => candidate.source === "BOND_CREATED_LOG").length,
      verifiedBonds: bonds.length
    },
    checkpoint: {
      schemaVersion: 1,
      classification: FIXED_TERM_CHECKPOINT_CLASSIFICATION,
      chainId,
      manager,
      underlying,
      deploymentBlock,
      cursor: {
        blockNumber: headBlock.blockNumber,
        blockHash: headBlock.blockHash
      },
      candidates: eventCandidates
    }
  };
}

function quoteProduct(manifest, product) {
  if (product === "junior") {
    return {
      vault: requireAddress(manifest.contracts, "jrVault"),
      perp: requireAddress(manifest.contracts, "perpJr"),
      side: "junior"
    };
  }
  if (product === "senior") {
    return {
      vault: requireAddress(manifest.contracts, "srVault"),
      perp: requireAddress(manifest.contracts, "perpSr"),
      side: "senior"
    };
  }
  if (product === "usd") {
    return {
      vault: requireAddress(manifest.contracts, "usdVault"),
      perp: requireAddress(manifest.contracts, "perpSr"),
      base: requireAddress(manifest.contracts, "usd"),
      side: "senior"
    };
  }
  throw new Error("quote product must be junior, senior or usd");
}

function classifyVaultLimit(amount, perpMax, perpUnlimited, fields) {
  const notesOut = BigInt(fields.notesOut);
  const underlyingIn = BigInt(fields.underlyingIn);
  const perpIn = BigInt(fields.perpIn);
  if (notesOut === 0n) return "ZERO";
  if (perpUnlimited) return "UNDERLYING";

  const underlyingUnused = amount - underlyingIn;
  const perpUnused = perpMax - perpIn;
  if (underlyingUnused === 0n && perpUnused === 0n) return "BOTH";
  if (underlyingUnused === 0n && perpUnused > 0n) return "UNDERLYING";
  if (perpUnused === 0n && underlyingUnused > 0n) return "PERP";
  return "ROUNDING";
}

async function readTokenBalance(rpcUrl, token, account, fetchImpl) {
  const output = await ethCall(
    rpcUrl,
    token,
    calldata(READ_SELECTORS.balanceOf, [encodeAddress(account)]),
    fetchImpl
  );
  const values = decodeQuoteOutput(output, 1);
  return values[0];
}

function decodeQuoteOutput(result, expectedWords) {
  const words = decodeWords(result);
  if (words.length < expectedWords) throw new Error("unexpected quote result shape");
  return words.slice(0, expectedWords).map((value) => value.toString());
}

function directCalldata(product, operation, amount, minOut) {
  if (operation === "mint") {
    return calldata(READ_SELECTORS.controllerFlashMint, product.side === "senior"
      ? [encodeUint(amount), encodeUint(0), encodeUint(minOut), encodeUint(0)]
      : [encodeUint(0), encodeUint(amount), encodeUint(0), encodeUint(minOut)]);
  }
  if (operation === "redeem") {
    return calldata(READ_SELECTORS.controllerFlashRedeem, product.side === "senior"
      ? [encodeUint(amount), encodeUint(0), encodeUint(minOut)]
      : [encodeUint(0), encodeUint(amount), encodeUint(minOut)]);
  }
  return null;
}

function routerCalldata(product, operation, amount, minOut) {
  if (operation === "mint") {
    return calldata(READ_SELECTORS.routerDepositUnderlying, [
      encodeAddress(product.vault), encodeUint(amount), encodeUint(minOut), encodeUint(1)
    ]);
  }
  if (operation === "redeem") {
    return calldata(READ_SELECTORS.routerRedeemUnderlying, [
      encodeAddress(product.vault), encodeUint(amount), encodeUint(minOut)
    ]);
  }
  return null;
}

async function previewMinOutBoundary(rpcUrl, from, target, buildData, output, fetchImpl) {
  const exactData = buildData(output);
  const plusOneData = buildData(BigInt(output) + 1n);
  const [exact, plusOne] = await Promise.all([
    previewCall(rpcUrl, from, target, exactData, fetchImpl),
    previewCall(rpcUrl, from, target, plusOneData, fetchImpl)
  ]);
  return {
    minOut: output,
    exact: { status: exact.status, selector: exact.selector, calldata: exactData },
    plusOne: { status: plusOne.status, selector: plusOne.selector, calldata: plusOneData }
  };
}

export async function previewLocalQuote({ manifestPath, rpcUrl, request, fetchImpl = fetch } = {}) {
  const { manifest, safeRpcUrl } = await loadLocalDeployment({ manifestPath, rpcUrl });
  const product = quoteProduct(manifest, request?.product);
  const operation = request?.operation;
  const path = request?.path;
  const amount = BigInt(request?.amount ?? "0");
  const usdRouterMint = request?.product === "usd" && path === "router" && operation === "mint";
  if (request?.product === "usd" && path !== "vault" && !usdRouterMint) throw new Error("unsupported USD quote path");
  if (amount < 0n) throw new Error("quote amount must be non-negative");
  if (amount === 0n && !(path === "vault" && operation === "mint")) {
    throw new Error("quote amount must be positive");
  }

  let target;
  let data;
  let fields;
  let simulation;
  let boundary;
  let limits;
  let availability;
  let quoteTimestamp;

  if (path === "vault") {
    target = product.vault;
    if (operation === "mint") {
      const perpUnlimited = request?.perpAmount === undefined || request?.perpAmount === null || request?.perpAmount === "";
      const perpMax = perpUnlimited ? MAX_UINT256 : BigInt(request.perpAmount);
      if (perpMax < 0n) throw new Error("vault perp max must be non-negative");
      data = calldata(READ_SELECTORS.computeMintAmt, [encodeUint(amount), encodeUint(perpMax)]);
      const output = await ethCall(safeRpcUrl, target, data, fetchImpl);
      fields = Object.fromEntries(["notesOut", "underlyingIn", "perpIn"].map((key, index) => [key, decodeQuoteOutput(output, 3)[index]]));
      const limitingLeg = classifyVaultLimit(amount, perpMax, perpUnlimited, fields);
      limits = {
        underlyingMax: amount.toString(),
        perpMax: perpMax.toString(),
        perpUnlimited,
        limitingLeg
      };

      const quoteActor = manifest.preview?.quoteActor;
      if (typeof quoteActor === "string" && /^0x[0-9a-fA-F]{40}$/.test(quoteActor)) {
        const [underlyingBalance, perpBalance] = await Promise.all([
          readTokenBalance(safeRpcUrl, product.base || requireAddress(manifest.contracts, "underlying"), quoteActor, fetchImpl),
          readTokenBalance(safeRpcUrl, product.perp, quoteActor, fetchImpl)
        ]);
        const insufficientUnderlying = underlyingBalance < BigInt(fields.underlyingIn);
        const insufficientPerp = perpBalance < BigInt(fields.perpIn);
        availability = {
          classification: "SYNTHETIC-LOCAL",
          actor: quoteActor,
          underlyingBalance: underlyingBalance.toString(),
          perpBalance: perpBalance.toString(),
          underlyingRequired: fields.underlyingIn,
          perpRequired: fields.perpIn,
          status: insufficientUnderlying && insufficientPerp
            ? "INSUFFICIENT_BOTH"
            : insufficientUnderlying
              ? "INSUFFICIENT_UNDERLYING"
              : insufficientPerp
                ? "INSUFFICIENT_PERP"
                : "SUFFICIENT"
        };
      }
    } else if (operation === "redeem") {
      if (request.product === "usd") {
        data = calldata(READ_SELECTORS.previewRedeemInKind, [encodeUint(amount)]);
        const view = await previewCall(safeRpcUrl, target, target, data, fetchImpl);
        if (view.status === "SUCCESS" && view.output !== "0x") {
          const [underlyingOut, perpOut, btcOut] = decodeQuoteOutput(view.output, 3);
          fields = { underlyingOut, perpOut, btcOut };
        } else if (view.selector && view.selector !== "0x") {
          throw new Error(`USD vault quote reverted (${view.selector})`);
        }
      }
      // Older deployments expose only the two-asset exit.
      if (!fields) {
        data = calldata(READ_SELECTORS.computeRedemptionAmts, [encodeUint(amount)]);
        let tag = "latest";
        if (request.product === "junior" && (manifest.contracts.pairRouter || Number(manifest.chainId) === 8453)) {
          const head = await rpcRequest(safeRpcUrl,"eth_getBlockByNumber",["latest",false],fetchImpl);
          if (!head?.number || !head.timestamp) throw new Error("Quote block unavailable");
          tag = head.number;
          quoteTimestamp = BigInt(head.timestamp).toString();
        }
        const [underlyingOut, perpOut] = decodeQuoteOutput(await ethCall(safeRpcUrl, target, data, fetchImpl,tag), 2);
        fields = { underlyingOut, perpOut };
      }
    }
  } else if (path === "direct") {
    target = requireAddress(manifest.contracts, "controller");
    data = directCalldata(product, operation, amount, 0n);
    if (data) {
      const from = manifest.preview?.quoteActor;
      if (typeof from !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(from)) throw new Error("missing local quote caller");
      simulation = await previewCall(safeRpcUrl, from, target, data, fetchImpl);
      if (simulation.status === "SUCCESS") {
        const values = decodeQuoteOutput(simulation.output, operation === "mint" ? 6 : 5);
        fields = operation === "mint"
          ? { srOut: values[0], jrOut: values[1], srTotalFee: values[2], srProtocolFee: values[3], jrTotalFee: values[4], jrProtocolFee: values[5] }
          : { underlyingOut: values[0], srTotalFee: values[1], srProtocolFee: values[2], jrTotalFee: values[3], jrProtocolFee: values[4] };
        const selectedOutput = operation === "mint"
          ? (product.side === "senior" ? fields.srOut : fields.jrOut)
          : fields.underlyingOut;
        boundary = await previewMinOutBoundary(
          safeRpcUrl,
          from,
          target,
          (minOut) => directCalldata(product, operation, amount, minOut),
          selectedOutput,
          fetchImpl
        );
      }
    }
  } else if (path === "router") {
    target = requireAddress(manifest.contracts, usdRouterMint ? "usdRouter" : "underlyingRouter");
    const buildRouterData = (minOut) => usdRouterMint
      ? buildSingleAssetUsdPlan({
          config: { transactionMode: "enabled", chainId: manifest.chainId, contracts: manifest.contracts, usdRouterDrLimits:manifest.usdRouterDrLimits },
          operation: "deposit", amount, expectedOut: minOut, minOut, maxIters: 1, healthCheck: true
        }).transaction.data
      : routerCalldata(product, operation, amount, minOut);
    data = buildRouterData(0n);
    if (data) {
      const from = manifest.preview?.quoteActor;
      if (typeof from !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(from)) throw new Error("missing local quote caller");
      simulation = await previewCall(safeRpcUrl, from, target, data, fetchImpl);
      if (simulation.status === "SUCCESS") {
        const values = decodeQuoteOutput(simulation.output, 1);
        fields = operation === "mint" ? { notesOut: values[0] } : { underlyingOut: values[0] };
        const selectedOutput = operation === "mint" ? fields.notesOut : fields.underlyingOut;
        boundary = await previewMinOutBoundary(
          safeRpcUrl,
          from,
          target,
          buildRouterData,
          selectedOutput,
          fetchImpl
        );
      }
    }
  }

  if (!data || !target || !["mint", "redeem"].includes(operation)) throw new Error("unsupported local quote request");
  return {
    classification: path === "vault" ? "LOCAL-CLEANROOM VIEW" : "SYNTHETIC-LOCAL ETH_CALL",
    chainId: Number(manifest.chainId),
    product: request.product,
    path,
    operation,
    amount: amount.toString(),
    target,
    calldata: data,
    ...(quoteTimestamp ? {quoteTimestamp} : {}),
    fields: fields || null,
    limits: limits || null,
    availability: availability || null,
    boundary: boundary || null,
    simulation: simulation || { status: "VIEW", output: null, selector: null }
  };
}

export async function readRuntimeSnapshot({
  manifestPath,
  rpcUrl,
  fetchImpl = fetch,
  inventoryCheckpoint = null,
  inventoryCheckpointLoadStatus = "MISSING",
  persistInventoryCheckpoint = null
} = {}) {
  if (!manifestPath) {
    return { connected: false, classification: "LOCAL-CLEANROOM", reason: "NO_DEPLOYMENT_MANIFEST" };
  }

  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { connected: false, classification: "LOCAL-CLEANROOM", reason: "DEPLOYMENT_MANIFEST_NOT_FOUND" };
    }
    throw error;
  }

  if (!String(manifest.classification || "").includes("LOCAL-CLEANROOM")) {
    throw new Error("refusing a deployment manifest not classified LOCAL-CLEANROOM");
  }
  if (manifest.schemaVersion !== 2) {
    return { connected: false, classification: "LOCAL-CLEANROOM", reason: "DEPLOYMENT_MANIFEST_INCOMPATIBLE" };
  }

  const safeRpcUrl = requireLoopbackRpc(rpcUrl || manifest.rpcUrl || "");
  const controller = requireAddress(manifest.contracts, "controller");
  const perpSr = requireAddress(manifest.contracts, "perpSr");
  const perpJr = requireAddress(manifest.contracts, "perpJr");
  const underlyingOracle = requireAddress(manifest.contracts, "underlyingOracle");
  const vaultAddresses = {
    junior: requireAddress(manifest.contracts, "jrVault"),
    senior: requireAddress(manifest.contracts, "srVault"),
    usd: requireAddress(manifest.contracts, "usdVault")
  };
  const [chainIdHex, blockHex] = await Promise.all([
    rpcRequest(safeRpcUrl, "eth_chainId", [], fetchImpl),
    rpcRequest(safeRpcUrl, "eth_blockNumber", [], fetchImpl)
  ]);
  const chainId = Number(BigInt(chainIdHex));
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || Number(manifest.chainId) !== chainId) {
    throw new Error(`unexpected local chain id ${chainId}`);
  }
  const headBlock = await readBlockIdentity(safeRpcUrl, blockHex, fetchImpl);
  if (headBlock === null || headBlock.blockNumber !== Number(BigInt(blockHex))) {
    throw new Error("runtime head block changed while pinning the snapshot");
  }
  const [
    deviationHex,
    userPausedHex,
    systemPausedHex,
    srSupplyHex,
    jrSupplyHex,
    systemStateHex,
    underlyingPriceHex,
    srReservesHex,
    jrReservesHex,
    fixedTermResult
  ] = await Promise.all([
    ethCall(safeRpcUrl, controller, READ_SELECTORS.systemDeviations, fetchImpl, blockHex),
    ethCall(safeRpcUrl, controller, READ_SELECTORS.userOpsPaused, fetchImpl, blockHex),
    ethCall(safeRpcUrl, controller, READ_SELECTORS.systemOpsPaused, fetchImpl, blockHex),
    ethCall(safeRpcUrl, perpSr, READ_SELECTORS.totalSupply, fetchImpl, blockHex),
    ethCall(safeRpcUrl, perpJr, READ_SELECTORS.totalSupply, fetchImpl, blockHex),
    ethCall(safeRpcUrl, controller, READ_SELECTORS.systemReserveState, fetchImpl, blockHex),
    ethCall(safeRpcUrl, underlyingOracle, READ_SELECTORS.getValidPrice, fetchImpl, blockHex),
    ethCall(safeRpcUrl, perpSr, READ_SELECTORS.reserves, fetchImpl, blockHex),
    ethCall(safeRpcUrl, perpJr, READ_SELECTORS.reserves, fetchImpl, blockHex),
    readFixedTermBonds(
      safeRpcUrl,
      manifest,
      chainId,
      headBlock,
      fetchImpl,
      inventoryCheckpoint,
      inventoryCheckpointLoadStatus
    )
  ]);

  const deviations = decodeWords(deviationHex);
  const userPaused = decodeWords(userPausedHex);
  const systemPaused = decodeWords(systemPausedHex);
  const srSupply = decodeWords(srSupplyHex);
  const jrSupply = decodeWords(jrSupplyHex);
  const systemState = decodeWords(systemStateHex);
  const underlyingPrice = decodeWords(underlyingPriceHex);
  if (
    deviations.length !== 2 ||
    userPaused.length !== 1 ||
    systemPaused.length !== 1 ||
    srSupply.length !== 1 ||
    jrSupply.length !== 1 ||
    systemState.length < 6 ||
    underlyingPrice.length !== 1
  ) {
    throw new Error("unexpected clean-room ABI result shape");
  }

  const vaults = Object.fromEntries(await Promise.all(Object.entries(vaultAddresses).map(async ([name, address]) => {
    const [tvlHex, supplyHex] = await Promise.all([
      ethCall(safeRpcUrl, address, READ_SELECTORS.getTvl, fetchImpl, blockHex),
      ethCall(safeRpcUrl, address, READ_SELECTORS.totalSupply, fetchImpl, blockHex)
    ]);
    const [pausedHex, keeperHex] = name === "usd"
      ? [null, null]
      : await Promise.all([
        ethCall(safeRpcUrl, address, READ_SELECTORS.paused, fetchImpl, blockHex),
        ethCall(safeRpcUrl, address, READ_SELECTORS.keeper, fetchImpl, blockHex)
      ]);
    return [name, {
      address,
      tvl: decodeWords(tvlHex)[0].toString(),
      totalSupply: decodeWords(supplyHex)[0].toString(),
      paused: pausedHex === null ? null : decodeWords(pausedHex)[0] !== 0n,
      keeper: keeperHex === null ? null : wordAddress(decodeWords(keeperHex)[0])
    }];
  })));
  const taskFrom = manifest.roles?.keeper || manifest.roles?.admin;
  if (typeof taskFrom !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(taskFrom)) {
    throw new Error("deployment manifest is missing a keeper simulation address");
  }
  const keeperTasks = await Promise.all(KEEPER_TASKS.map(async ([name, targetKey, calldata, priority, benign]) => ({
    name,
    priority,
    target: requireAddress(manifest.contracts, targetKey),
    ...(await simulateCall(safeRpcUrl, taskFrom, requireAddress(manifest.contracts, targetKey), calldata, benign, fetchImpl, blockHex))
  })));
  const verifiedHead = await readBlockIdentity(safeRpcUrl, blockHex, fetchImpl);
  if (verifiedHead?.blockHash !== headBlock.blockHash) throw new Error("snapshot block changed during runtime reads");
  if (persistInventoryCheckpoint !== null) {
    if (typeof persistInventoryCheckpoint !== "function") throw new Error("invalid inventory checkpoint writer");
    await persistInventoryCheckpoint(fixedTermResult.checkpoint);
  }

  return {
    connected: true,
    classification: String(manifest.classification),
    chainId,
    blockNumber: headBlock.blockNumber,
    blockHash: headBlock.blockHash,
    rpc: "LOOPBACK",
    controller,
    perpSr,
    perpJr,
    state: {
      subDrWad: deviations[0].toString(),
      vmDrWad: deviations[1].toString(),
      userOpsPaused: userPaused[0] !== 0n,
      systemOpsPaused: systemPaused[0] !== 0n,
      srTotalSupply: srSupply[0].toString(),
      jrTotalSupply: jrSupply[0].toString(),
      srReserveValue: systemState[1].toString(),
      srVmWad: systemState[2].toString(),
      jrReserveValue: systemState[4].toString(),
      jrVmWad: systemState[5].toString(),
      underlyingPriceWad: underlyingPrice[0].toString()
    },
    reserves: {
      senior: decodeReserveTokens(srReservesHex),
      junior: decodeReserveTokens(jrReservesHex)
    },
    vaults,
    fixedTermBonds: fixedTermResult.bonds,
    fixedTermInventory: fixedTermResult.inventory,
    keeperTasks
  };
}

// The visitor can request a snapshot, never supply a target, calldata or RPC URL.
export async function keeperMarket({manifestPath,rpcUrl,fetchImpl=fetch,prepare}) {
  const {manifest,safeRpcUrl} = await loadLocalDeployment({manifestPath,rpcUrl});
  const guarded = (url,opts) => fetchImpl(url,{...opts,redirect:"error",signal:AbortSignal.timeout(6000)});
  const [chain,block] = await Promise.all(["eth_chainId","eth_blockNumber"].map(m=>rpcRequest(safeRpcUrl,m,[],guarded)));
  const chainId=Number(BigInt(chain));
  if (!Number.isSafeInteger(chainId) || chainId<=0 || chainId!==Number(manifest.chainId)) throw new Error("Wrong chain");
  const head = await readBlockIdentity(safeRpcUrl,block,guarded);
  if (!head || head.blockNumber!==Number(BigInt(block))) throw new Error("Missing block");
  const c=Object.fromEntries(["controller","jrVault","usdVault","dexStrategy","underlyingOracle","underlying","usd"]
    .map(key=>[key,requireAddress(manifest.contracts,key)]));
  const market=await readMarket(({to,data})=>ethCall(safeRpcUrl,to,data,guarded,block),c);
  if ((await readBlockIdentity(safeRpcUrl,block,guarded))?.blockHash!==head.blockHash) throw new Error("Block changed");
  const meta={chainId,contracts:c,...head,market:JSON.parse(JSON.stringify(market,(_,v)=>typeof v==="bigint"?String(v):v))};
  return prepare ? prepare(meta,market,safeRpcUrl) : meta;
}
