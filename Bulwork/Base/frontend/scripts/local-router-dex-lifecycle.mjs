import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  TX_SELECTORS,
  buildExecutionPlan,
  buildPairRouterDepositPlan,
  buildPairRouterRedeemPlan,
  buildSingleAssetUsdPlan,
  encodeAddressWord,
  encodeCall,
  encodeUintWord
} from "../src/wallet.js";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const repositoryRoot = resolve(frontendRoot, "..");
const manifestPath = resolve(
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || resolve(repositoryRoot, ".keeper/research-devnet/deployment.json")
);
const rpcUrl = process.env.FRONTEND_RPC_URL || "http://127.0.0.1:8545";
const expectedChainId = Number(process.env.FRONTEND_EXPECTED_CHAIN_ID || 8453);
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const evidenceDir = resolve(process.env.FRONTEND_EVIDENCE_DIR || resolve(frontendRoot, "fixtures"));
const reportPath = resolve(evidenceDir, "local-router-dex-lifecycle.json");
const temporary = await mkdtemp(resolve(tmpdir(), "factor-router-dex-"));
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const normalizeAddress = (value) => String(value).toLowerCase();
const addressWord = (value) => normalizeAddress(value).slice(2).padStart(64, "0");
const balanceOfData = (account) => `${TX_SELECTORS.balanceOf}${addressWord(account)}`;
const TOTAL_SUPPLY_SELECTOR = "0x18160ddd";
const MAX_UINT256 = (1n << 256n) - 1n;

if (!existsSync(manifestPath)) throw new Error(`deployment manifest not found: ${manifestPath}`);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
assert(String(manifest.classification || "").includes("LOCAL-CLEANROOM"));
assert.equal(manifest.chainId, expectedChainId);
const account = manifest.roles.admin;
const contracts = manifest.contracts;
const config = {
  transactionMode: "enabled",
  chainId: manifest.chainId,
  contracts,
  products: {
    junior: { vault: contracts.jrVault, perp: contracts.perpJr },
    senior: { vault: contracts.srVault, perp: contracts.perpSr },
    usd: { vault: contracts.usdVault, perp: contracts.perpSr }
  }
};

async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
}

async function rpc(method, params = []) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) {
    const error = new Error(payload.error.message || `RPC ${method} failed`);
    error.code = payload.error.code;
    error.data = payload.error.data;
    throw error;
  }
  return payload.result;
}

function decodeWords(value) {
  if (typeof value !== "string" || !value.startsWith("0x") || (value.length - 2) % 64 !== 0) {
    throw new Error("invalid ABI word response");
  }
  const words = [];
  for (let offset = 2; offset < value.length; offset += 64) words.push(BigInt(`0x${value.slice(offset, offset + 64)}`));
  return words;
}

function serializeBigInts(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeBigInts);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serializeBigInts(item)]));
  }
  return value;
}

function revertSelector(value) {
  const queue = [value];
  while (queue.length) {
    const item = queue.shift();
    if (typeof item === "string") {
      const match = item.match(/0x[0-9a-fA-F]{8}/);
      if (match) return match[0].toLowerCase();
    } else if (item && typeof item === "object") {
      queue.push(...Object.values(item));
    }
  }
  return null;
}

async function tokenBalance(token, owner = account) {
  return BigInt(await rpc("eth_call", [{ to: token, data: balanceOfData(owner) }, "latest"]));
}

async function accountBalances() {
  const entries = await Promise.all([
    ["usd", contracts.usd],
    ["underlying", contracts.underlying],
    ["perpSr", contracts.perpSr],
    ["perpJr", contracts.perpJr],
    ["usdNotes", contracts.usdVault],
    ["jrNotes", contracts.jrVault],
    ["srNotes", contracts.srVault]
  ].map(async ([name, token]) => [name, await tokenBalance(token)]));
  return Object.fromEntries(entries);
}

async function routerBalances() {
  const tokens = [
    contracts.usd,
    contracts.underlying,
    contracts.perpSr,
    contracts.perpJr,
    contracts.usdVault,
    contracts.jrVault,
    contracts.srVault
  ];
  const values = await Promise.all(tokens.map((token) => tokenBalance(token, contracts.pairRouter)));
  return Object.fromEntries(
    ["usd", "underlying", "perpSr", "perpJr", "usdNotes", "jrNotes", "srNotes"]
      .map((name, i) => [name, values[i]])
  );
}

async function controllerBalances() {
  return {
    underlying: await tokenBalance(contracts.underlying, contracts.controller),
    perpSr: await tokenBalance(contracts.perpSr, contracts.controller),
    perpJr: await tokenBalance(contracts.perpJr, contracts.controller)
  };
}

async function perpJrHolderBalances() {
  const holders = {
    account,
    controller: contracts.controller,
    usdVault: contracts.usdVault,
    juniorVault: contracts.jrVault,
    pairRouter: contracts.pairRouter,
    dexStrategy: contracts.dexStrategy,
    dexPool: contracts.dexPool,
    perpToken: contracts.perpJr
  };
  return Object.fromEntries(await Promise.all(
    Object.entries(holders).map(async ([name, holder]) => [name, await tokenBalance(contracts.perpJr, holder)])
  ));
}

async function totalSupplies() {
  const entries = await Promise.all([
    ["usd", contracts.usd],
    ["underlying", contracts.underlying],
    ["perpSr", contracts.perpSr],
    ["perpJr", contracts.perpJr],
    ["usdNotes", contracts.usdVault],
    ["jrNotes", contracts.jrVault],
    ["srNotes", contracts.srVault]
  ].map(async ([name, token]) => [
    name,
    BigInt(await rpc("eth_call", [{ to: token, data: TOTAL_SUPPLY_SELECTOR }, "latest"]))
  ]));
  return Object.fromEntries(entries);
}

async function sessionCapacity() {
  const words = decodeWords(await rpc("eth_call", [{ to: contracts.usdVault, data: "0xae476d7b" }, "latest"]));
  assert.equal(words.length, 4);
  return { active: words[0] !== 0n, mintingPerp: words[1] !== 0n, budgetUsd: words[2], openedAt: words[3] };
}

async function fixtureTransaction(to, data) {
  const hash = await rpc("eth_sendTransaction", [{ from: account, to, data, value: "0x0" }]);
  await rpc("evm_mine");
  const receipt = await rpc("eth_getTransactionReceipt", [hash]);
  assert.equal(receipt?.status, "0x1");
  return hash;
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
  }
  async connect() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result || {});
        return;
      }
      for (const handler of this.handlers.get(message.method) || []) handler(message.params || {});
    });
    await new Promise((resolveOpen, reject) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
  }
  on(method, handler) {
    const handlers = this.handlers.get(method) || [];
    handlers.push(handler);
    this.handlers.set(method, handlers);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolveResult, reject) => {
      this.pending.set(id, { resolve: resolveResult, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }
  close() { this.socket?.close(); }
}

const serverPort = await freePort();
const debugPort = await freePort();
const snapshot = await rpc("evm_snapshot");
const rpcMethods = [];
const sentTransactions = [];
const injectedFailures = [];
const failureInjection = { sendBeforeForward: 0, receiptAfterForward: 0 };
let client;
let frontend;
let chrome;

async function browserExecute(plan) {
  return await client.evaluate(`(async () => {
    const updates = [];
    try {
      const { createWalletClient } = await import("/src/wallet.js");
      const wallet = createWalletClient(window.ethereum);
      const result = await wallet.executePlan(${JSON.stringify(plan)}, ${JSON.stringify(account)}, (update) => {
        updates.push({
          phase: update.phase,
          index: update.index ?? null,
          symbol: update.symbol ?? null,
          hash: update.hash ?? null,
          status: update.record?.status ?? null
        });
      });
      return { ok: true, hash: result.hash, receipt: result.receipt, updates };
    } catch (error) {
      return { ok: false, message: error.message, code: error.code ?? null, data: error.data ?? null, updates };
    }
  })()`);
}

async function browserApprove(token, spender, amount) {
  const data = encodeCall(TX_SELECTORS.approve, [encodeAddressWord(spender), encodeUintWord(amount)]);
  return await client.evaluate(`(async () => {
    try {
      const { createWalletClient } = await import("/src/wallet.js");
      const wallet = createWalletClient(window.ethereum);
      const tx = { from: ${JSON.stringify(account)}, to: ${JSON.stringify(token)}, data: ${JSON.stringify(data)}, value: "0x0" };
      await window.ethereum.request({ method: "eth_call", params: [tx, "latest"] });
      tx.gas = await window.ethereum.request({ method: "eth_estimateGas", params: [tx] });
      const hash = await window.ethereum.request({ method: "eth_sendTransaction", params: [tx] });
      const receipt = await wallet.waitForReceipt(hash);
      return { ok: true, hash, receipt };
    } catch (error) {
      return { ok: false, message: error.message, code: error.code ?? null, data: error.data ?? null };
    }
  })()`);
}

try {
  frontend = spawn(process.execPath, ["server.mjs"], {
    cwd: frontendRoot,
    env: {
      ...process.env,
      PORT: String(serverPort),
      FRONTEND_DEPLOYMENT_MANIFEST: manifestPath,
      FRONTEND_RPC_URL: rpcUrl,
      FRONTEND_TRANSACTION_MODE: "enabled",
      FRONTEND_FIXED_TERM_CHECKPOINT: resolve(temporary, "fixed-term-inventory.json")
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let frontendOutput = "";
  frontend.stdout.on("data", (chunk) => { frontendOutput += chunk.toString(); });
  frontend.stderr.on("data", (chunk) => { frontendOutput += chunk.toString(); });
  const frontendDeadline = Date.now() + 15_000;
  while (!frontendOutput.includes("Clean-room research UI") && Date.now() < frontendDeadline) {
    if (frontend.exitCode !== null) throw new Error(`frontend exited: ${frontendOutput}`);
    await delay(50);
  }
  assert(frontendOutput.includes("Clean-room research UI"), "frontend did not start");

  chrome = spawn(chromePath, [
    "--headless=new", "--disable-background-networking", "--disable-default-apps", "--disable-extensions",
    "--disable-gpu", "--disable-sync", "--no-first-run", "--remote-allow-origins=*",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${resolve(temporary, "chrome")}`, "about:blank"
  ], { stdio: "ignore" });

  let version;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (response.ok) { version = await response.json(); break; }
    } catch {}
    await delay(50);
  }
  assert(version?.Browser, "Chrome DevTools did not start");
  const target = await (
    await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })
  ).json();
  client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Runtime.addBinding", { name: "localRpcBridge" });
  client.on("Runtime.bindingCalled", async ({ name, payload }) => {
    if (name !== "localRpcBridge") return;
    const request = JSON.parse(payload);
    let response;
    try {
      rpcMethods.push(request.method);
      if (request.method === "eth_accounts" || request.method === "eth_requestAccounts") {
        response = { id: request.id, result: [account] };
      } else if (request.method === "wallet_switchEthereumChain" || request.method === "wallet_addEthereumChain") {
        response = { id: request.id, result: null };
      } else if (request.method === "eth_sendTransaction" && failureInjection.sendBeforeForward > 0) {
        failureInjection.sendBeforeForward -= 1;
        injectedFailures.push({ method: request.method, phase: "BEFORE_FORWARD" });
        const error = new Error("injected local RPC send failure before forwarding");
        error.code = -32099;
        throw error;
      } else if (request.method === "eth_getTransactionReceipt" && failureInjection.receiptAfterForward > 0) {
        failureInjection.receiptAfterForward -= 1;
        injectedFailures.push({ method: request.method, phase: "AFTER_FORWARD" });
        const error = new Error("injected local RPC receipt failure after forwarding");
        error.code = -32098;
        throw error;
      } else {
        const result = await rpc(request.method, request.params || []);
        if (request.method === "eth_sendTransaction") {
          sentTransactions.push({ hash: result, transaction: request.params[0] });
          await rpc("evm_mine");
        }
        response = { id: request.id, result };
      }
    } catch (error) {
      response = {
        id: request.id,
        error: { code: Number(error.code || -32000), message: error.message || String(error), data: error.data ?? null }
      };
    }
    await client.evaluate(`window.__resolveLocalRpc(${JSON.stringify(JSON.stringify(response))})`);
  });
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const pending = new Map();
    let nextId = 1;
    window.__resolveLocalRpc = (raw) => {
      const response = JSON.parse(raw);
      const entry = pending.get(response.id);
      if (!entry) return;
      pending.delete(response.id);
      if (response.error) {
        const error = new Error(response.error.message || "local RPC failed");
        error.code = response.error.code;
        error.data = response.error.data;
        entry.reject(error);
      } else entry.resolve(response.result);
    };
    window.ethereum = {
      request({ method, params = [] }) {
        return new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          window.localRpcBridge(JSON.stringify({ id, method, params }));
        });
      },
      on() {},
      removeListener() {}
    };
  })();` });
  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/markets/junior` });
  await delay(500);
  assert.equal(await client.evaluate("window.location.pathname"), "/markets/junior");

  const initial = await accountBalances();
  const initialSupplies = await totalSupplies();
  const initialSession = await sessionCapacity();

  const singleDepositPlan = buildSingleAssetUsdPlan({
    config,
    operation: "deposit",
    amount: 100_000_000n,
    expectedOut: 1n,
    minOut: 1n,
    maxIters: 0,
    healthCheck: true
  });
  const singleDeposit = await browserExecute(singleDepositPlan);
  assert.equal(singleDeposit.ok, true, singleDeposit.message);
  const afterSingleDeposit = await accountBalances();
  const singleNotes = afterSingleDeposit.usdNotes - initial.usdNotes;
  assert(singleNotes > 0n, "single-asset deposit must mint notes");

  const singleRedeemPlan = buildSingleAssetUsdPlan({
    config,
    operation: "redeem",
    amount: singleNotes,
    expectedOut: 1n,
    minOut: 1n,
    runUpkeep: false,
    healthCheck: true
  });
  const singleRedeem = await browserExecute(singleRedeemPlan);
  assert.equal(singleRedeem.ok, true, singleRedeem.message);
  const afterSingleRedeem = await accountBalances();
  assert.equal(afterSingleRedeem.usdNotes, initial.usdNotes, "single-asset notes must round-trip");
  const afterSingleSupplies = await totalSupplies();
  assert.deepEqual(afterSingleSupplies, initialSupplies, "single-asset round-trip must restore token supplies");

  const [subDr] = decodeWords(await rpc(
    "eth_call",
    [{ to: contracts.controller, data: "0xf44cd123" }, "latest"]
  ));
  const juniorTargetDr = subDr * 2n;
  const juniorTargetHash = await fixtureTransaction(
    contracts.jrVault,
    encodeCall("0x45c57816", [
      encodeUintWord(juniorTargetDr),
      encodeUintWord(juniorTargetDr),
      encodeUintWord(juniorTargetDr)
    ])
  );
  const [juniorRebalanceAmount, juniorRebalanceMinting] = decodeWords(await rpc(
    "eth_call",
    [{ to: contracts.jrVault, data: "0x409304db" }, "latest"]
  ));
  assert(juniorRebalanceAmount > 0n && juniorRebalanceMinting !== 0n, "Junior Vault must enter the mint direction");
  const juniorRebalanceHash = await fixtureTransaction(contracts.jrVault, "0x7d7c2a1c");

  const partialFillLimit = 5_000n;
  const partialFillHash = await fixtureTransaction(
    contracts.dexPool,
    encodeCall("0x5bd8bf51", [encodeUintWord(partialFillLimit)])
  );
  const beforePairDeposit = await accountBalances();
  const pairSuppliesBefore = await totalSupplies();
  const controllerBeforePair = await controllerBalances();
  const perpJrHoldersBefore = await perpJrHolderBalances();
  const pairSessionBefore = await sessionCapacity();
  const pairDepositPlan = buildPairRouterDepositPlan({
    config,
    recipient: account,
    underlyingIn: 60_000n,
    underlyingToTrade: 10_000n,
    jrUnderlyingIn: 50_000n,
    minUsdNotes: 1n,
    minUnderlyingNotes: 1n,
    healthCheck: true
  });
  const pairDeposit = await browserExecute(pairDepositPlan);
  assert.equal(pairDeposit.ok, true, pairDeposit.message);
  const afterPairDeposit = await accountBalances();
  const pairSuppliesAfterDeposit = await totalSupplies();
  const pairSessionAfterDeposit = await sessionCapacity();
  const pairUsdNotes = afterPairDeposit.usdNotes - beforePairDeposit.usdNotes;
  const pairJrNotes = afterPairDeposit.jrNotes - beforePairDeposit.jrNotes;
  assert(pairUsdNotes > 0n && pairJrNotes > 0n, "pair deposit must mint both notes");
  assert.equal(beforePairDeposit.underlying - afterPairDeposit.underlying, 55_000n, "50% DEX fill must refund 5,000");
  assert.deepEqual(await routerBalances(), {
    usd: 0n, underlying: 0n, perpSr: 0n, perpJr: 0n, usdNotes: 0n, jrNotes: 0n, srNotes: 0n
  });

  const usdApproval = await browserApprove(contracts.usdVault, contracts.pairRouter, pairUsdNotes);
  const jrApproval = await browserApprove(contracts.jrVault, contracts.pairRouter, pairJrNotes);
  assert.equal(usdApproval.ok, true, usdApproval.message);
  assert.equal(jrApproval.ok, true, jrApproval.message);

  const previewPlan = buildPairRouterRedeemPlan({
    config,
    usdNotes: pairUsdNotes,
    underlyingNotes: pairJrNotes,
    maxUsdRetained: MAX_UINT256,
    minUsdOut: 0,
    minUnderlyingOut: 0,
    healthCheck: true
  });
  const [expectedUsdOut, expectedUnderlyingOut] = decodeWords(await rpc(
    "eth_call",
    [{ from: account, ...previewPlan.transaction }, "latest"]
  ));
  assert(expectedUsdOut > 0n && expectedUnderlyingOut > 0n, "pair redeem preview must return both assets");

  const beforeBoundary = await accountBalances();
  const boundarySessionBefore = await sessionCapacity();
  const protocolBroadcastsBefore = sentTransactions.filter(({ transaction }) =>
    normalizeAddress(transaction.to) === normalizeAddress(contracts.pairRouter)
  ).length;
  const boundaryFailure = await browserExecute(buildPairRouterRedeemPlan({
    config,
    usdNotes: pairUsdNotes,
    underlyingNotes: pairJrNotes,
    maxUsdRetained: MAX_UINT256,
    minUsdOut: expectedUsdOut + 1n,
    minUnderlyingOut: expectedUnderlyingOut,
    healthCheck: true
  }));
  assert.equal(boundaryFailure.ok, false, "minOut + 1 must fail before broadcast");
  assert.equal(revertSelector(boundaryFailure), "0x850c6f76");
  assert.deepEqual(await accountBalances(), beforeBoundary, "minOut failure must preserve user assets");
  assert.deepEqual(await sessionCapacity(), boundarySessionBefore, "minOut failure must preserve session state");
  assert.equal(sentTransactions.filter(({ transaction }) =>
    normalizeAddress(transaction.to) === normalizeAddress(contracts.pairRouter)
  ).length, protocolBroadcastsBefore, "minOut failure must not broadcast PairRouter transaction");

  const pairRedeem = await browserExecute(buildPairRouterRedeemPlan({
    config,
    usdNotes: pairUsdNotes,
    underlyingNotes: pairJrNotes,
    maxUsdRetained: MAX_UINT256,
    minUsdOut: expectedUsdOut,
    minUnderlyingOut: expectedUnderlyingOut,
    healthCheck: true
  }));
  assert.equal(pairRedeem.ok, true, pairRedeem.message);
  const afterPairRedeem = await accountBalances();
  const pairSuppliesAfterRedeem = await totalSupplies();
  const controllerAfterPair = await controllerBalances();
  const perpJrHoldersAfter = await perpJrHolderBalances();
  const pairSessionAfterRedeem = await sessionCapacity();
  assert.equal(afterPairRedeem.usdNotes, beforePairDeposit.usdNotes, "pair USD notes must round-trip");
  assert.equal(afterPairRedeem.jrNotes, beforePairDeposit.jrNotes, "pair Junior notes must round-trip");
  assert.equal(afterPairRedeem.usd - beforeBoundary.usd, expectedUsdOut, "exact USD output");
  assert.equal(afterPairRedeem.underlying - beforeBoundary.underlying, expectedUnderlyingOut, "exact underlying output");
  for (const token of ["usd", "underlying", "perpSr", "usdNotes", "jrNotes"]) {
    assert.equal(pairSuppliesAfterRedeem[token], pairSuppliesBefore[token], `${token} supply must round-trip`);
  }
  const retainedJr = pairSuppliesAfterRedeem.perpJr - pairSuppliesBefore.perpJr;
  assert(retainedJr >= 0n, "JR supply delta cannot be negative");
  const knownHolderJrDelta = Object.keys(perpJrHoldersBefore).reduce(
    (total, holder) => total + perpJrHoldersAfter[holder] - perpJrHoldersBefore[holder],
    0n
  );
  assert.equal(knownHolderJrDelta, retainedJr, "JR supply delta must be held by a known lifecycle participant");
  assert.deepEqual(await routerBalances(), {
    usd: 0n, underlying: 0n, perpSr: 0n, perpJr: 0n, usdNotes: 0n, jrNotes: 0n, srNotes: 0n
  });

  const disableHash = await fixtureTransaction(
    contracts.dexPool,
    encodeCall("0xff5f55a3", [encodeUintWord(0)])
  );
  const beforeDexFailure = await accountBalances();
  const dexFailureSessionBefore = await sessionCapacity();
  const pairBroadcastsBeforeDexFailure = sentTransactions.filter(({ transaction }) =>
    normalizeAddress(transaction.to) === normalizeAddress(contracts.pairRouter)
  ).length;
  const dexFailure = await browserExecute(pairDepositPlan);
  assert.equal(dexFailure.ok, false, "disabled DEX must fail before PairRouter broadcast");
  assert.equal(revertSelector(dexFailure), "0x7d75c073");
  assert.deepEqual(await accountBalances(), beforeDexFailure, "DEX failure must preserve user assets");
  assert.deepEqual(await sessionCapacity(), dexFailureSessionBefore, "DEX failure must preserve session state");
  assert.equal(sentTransactions.filter(({ transaction }) =>
    normalizeAddress(transaction.to) === normalizeAddress(contracts.pairRouter)
  ).length, pairBroadcastsBeforeDexFailure, "DEX failure must not broadcast PairRouter transaction");
  assert.deepEqual(await routerBalances(), {
    usd: 0n, underlying: 0n, perpSr: 0n, perpJr: 0n, usdNotes: 0n, jrNotes: 0n, srNotes: 0n
  });

  await fixtureTransaction(contracts.dexPool, encodeCall("0xff5f55a3", [encodeUintWord(1)]));

  const seniorInitial = await accountBalances();
  const seniorSuppliesInitial = await totalSupplies();
  const seniorDepositAmount = 100_000n;
  const seniorDepositPreviewPlan = buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "mint",
    amount: seniorDepositAmount,
    quote: {
      product: "senior",
      path: "router",
      operation: "mint",
      fields: { notesOut: "0" }
    },
    slippageBps: 0,
    maxIters: 2
  });
  const [seniorExpectedNotes] = decodeWords(await rpc(
    "eth_call",
    [{ from: account, ...seniorDepositPreviewPlan.transaction }, "latest"]
  ));
  assert(seniorExpectedNotes > 0n, "Senior router deposit preview must return notes");
  const seniorDepositPlan = buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "mint",
    amount: seniorDepositAmount,
    quote: {
      product: "senior",
      path: "router",
      operation: "mint",
      fields: { notesOut: seniorExpectedNotes.toString() }
    },
    slippageBps: 0,
    maxIters: 2
  });
  const seniorDeposit = await browserExecute(seniorDepositPlan);
  assert.equal(seniorDeposit.ok, true, seniorDeposit.message);
  const seniorAfterDeposit = await accountBalances();
  const seniorNotes = seniorAfterDeposit.srNotes - seniorInitial.srNotes;
  assert.equal(seniorNotes, seniorExpectedNotes, "Senior router deposit must mint the previewed notes");

  const seniorRedeemPreviewPlan = buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "redeem",
    amount: seniorNotes,
    quote: {
      product: "senior",
      path: "router",
      operation: "redeem",
      fields: { underlyingOut: "0" }
    },
    slippageBps: 0
  });
  const [seniorExpectedUnderlying] = decodeWords(await rpc(
    "eth_call",
    [{ from: account, ...seniorRedeemPreviewPlan.transaction }, "latest"]
  ));
  assert(seniorExpectedUnderlying > 0n, "Senior router redeem preview must return underlying");
  const seniorBeforeBoundary = await accountBalances();
  const seniorProtocolBroadcastsBefore = sentTransactions.filter(({ transaction }) =>
    normalizeAddress(transaction.to) === normalizeAddress(contracts.underlyingRouter)
  ).length;
  const seniorBoundaryFailure = await browserExecute(buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "redeem",
    amount: seniorNotes,
    quote: {
      product: "senior",
      path: "router",
      operation: "redeem",
      fields: { underlyingOut: (seniorExpectedUnderlying + 1n).toString() }
    },
    slippageBps: 0
  }));
  assert.equal(seniorBoundaryFailure.ok, false, "Senior minOut + 1 must fail before protocol broadcast");
  assert.equal(revertSelector(seniorBoundaryFailure), "0x850c6f76");
  assert.deepEqual(await accountBalances(), seniorBeforeBoundary, "Senior minOut failure must preserve balances");
  assert.equal(sentTransactions.filter(({ transaction }) =>
    normalizeAddress(transaction.to) === normalizeAddress(contracts.underlyingRouter)
  ).length, seniorProtocolBroadcastsBefore, "Senior minOut failure must not broadcast the Router call");

  const seniorRedeem = await browserExecute(buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "redeem",
    amount: seniorNotes,
    quote: {
      product: "senior",
      path: "router",
      operation: "redeem",
      fields: { underlyingOut: seniorExpectedUnderlying.toString() }
    },
    slippageBps: 0
  }));
  assert.equal(seniorRedeem.ok, true, seniorRedeem.message);
  const seniorAfterRedeem = await accountBalances();
  assert.equal(seniorAfterRedeem.srNotes, seniorInitial.srNotes, "Senior notes must round-trip");

  const resilienceAmount = 1_000_000n;
  const underlyingApproval = await browserApprove(
    contracts.underlying,
    contracts.underlyingRouter,
    resilienceAmount * 2n
  );
  assert.equal(underlyingApproval.ok, true, underlyingApproval.message);
  const resiliencePreviewPlan = buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "mint",
    amount: resilienceAmount,
    quote: {
      product: "senior",
      path: "router",
      operation: "mint",
      fields: { notesOut: "0" }
    },
    slippageBps: 0,
    maxIters: 2
  });
  const [resilienceExpectedNotes] = decodeWords(await rpc(
    "eth_call",
    [{ from: account, ...resiliencePreviewPlan.transaction }, "latest"]
  ));
  assert(resilienceExpectedNotes > 0n, "resilience deposit preview must return Senior notes");
  const resiliencePlan = buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "mint",
    amount: resilienceAmount,
    quote: {
      product: "senior",
      path: "router",
      operation: "mint",
      fields: { notesOut: resilienceExpectedNotes.toString() }
    },
    slippageBps: 0,
    maxIters: 2
  });
  const beforePreSubmitFailure = await accountBalances();
  const sendsBeforePreSubmitFailure = sentTransactions.length;
  failureInjection.sendBeforeForward = 1;
  const preSubmitFailure = await browserExecute(resiliencePlan);
  assert.equal(preSubmitFailure.ok, false, "injected pre-submit transport failure must surface");
  assert.equal(preSubmitFailure.code, -32099);
  assert.equal(sentTransactions.length, sendsBeforePreSubmitFailure, "pre-submit failure must not broadcast");
  assert.deepEqual(await accountBalances(), beforePreSubmitFailure, "pre-submit failure must preserve balances");

  const sendsBeforeRecovery = sentTransactions.length;
  failureInjection.receiptAfterForward = 1;
  const recoveredDeposit = await browserExecute(resiliencePlan);
  assert.equal(recoveredDeposit.ok, true, recoveredDeposit.message);
  assert.equal(sentTransactions.length, sendsBeforeRecovery + 1, "recovery path must broadcast exactly once");
  assert(recoveredDeposit.updates.some(({ status }) => status === "RPC_UNAVAILABLE"), "recovery must surface RPC_UNAVAILABLE");
  assert(recoveredDeposit.updates.some(({ status }) => status === "CONFIRMED"), "recovery must finish CONFIRMED");
  const afterRecoveredDeposit = await accountBalances();
  const recoveredNotes = afterRecoveredDeposit.srNotes - beforePreSubmitFailure.srNotes;
  assert.equal(recoveredNotes, resilienceExpectedNotes, "recovered deposit must execute exactly once");

  const cleanupPreviewPlan = buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "redeem",
    amount: recoveredNotes,
    quote: {
      product: "senior",
      path: "router",
      operation: "redeem",
      fields: { underlyingOut: "0" }
    },
    slippageBps: 0
  });
  const [cleanupUnderlying] = decodeWords(await rpc(
    "eth_call",
    [{ from: account, ...cleanupPreviewPlan.transaction }, "latest"]
  ));
  const cleanupRedeem = await browserExecute(buildExecutionPlan({
    config,
    product: "senior",
    path: "router",
    operation: "redeem",
    amount: recoveredNotes,
    quote: {
      product: "senior",
      path: "router",
      operation: "redeem",
      fields: { underlyingOut: cleanupUnderlying.toString() }
    },
    slippageBps: 0
  }));
  assert.equal(cleanupRedeem.ok, true, cleanupRedeem.message);
  const seniorFinal = await accountBalances();
  const seniorSuppliesFinal = await totalSupplies();
  assert.equal(seniorFinal.srNotes, seniorInitial.srNotes, "recovery cleanup must restore Senior note balance");
  assert.equal(seniorSuppliesFinal.srNotes, seniorSuppliesInitial.srNotes, "recovery cleanup must restore Senior note supply");
  assert.deepEqual(await routerBalances(), {
    usd: 0n, underlying: 0n, perpSr: 0n, perpJr: 0n, usdNotes: 0n, jrNotes: 0n, srNotes: 0n
  });

  const report = serializeBigInts({
    schemaVersion: 1,
    classification: "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION",
    chainId: manifest.chainId,
    account,
    contracts: {
      usdVault: contracts.usdVault,
      juniorVault: contracts.jrVault,
      singleAssetRouter: contracts.usdRouter,
      pairRouter: contracts.pairRouter,
      dexStrategy: contracts.dexStrategy,
      dexPool: contracts.dexPool,
      controller: contracts.controller
    },
    singleAsset: {
      deposit: { hash: singleDeposit.hash, amountIn: "100000000", notesOut: singleNotes },
      redeem: {
        hash: singleRedeem.hash,
        notesIn: singleNotes,
        usdDelta: afterSingleRedeem.usd - afterSingleDeposit.usd,
        notesRoundTrip: afterSingleRedeem.usdNotes === initial.usdNotes
      },
      balances: { initial, afterDeposit: afterSingleDeposit, afterRedeem: afterSingleRedeem },
      supplies: { initial: initialSupplies, afterRedeem: afterSingleSupplies }
    },
    pairRouter: {
      fixture: {
        juniorTargetHash,
        juniorRebalanceHash,
        juniorTargetDr,
        juniorRebalanceAmount,
        partialFillHash,
        maxInputPerSwap: partialFillLimit,
        requestedTrade: 10_000n
      },
      deposit: {
        hash: pairDeposit.hash,
        underlyingIn: 60_000n,
        actualUnderlyingSpent: beforePairDeposit.underlying - afterPairDeposit.underlying,
        underlyingRefund: 5_000n,
        usdNotesOut: pairUsdNotes,
        juniorNotesOut: pairJrNotes
      },
      minOutBoundary: {
        expectedUsdOut,
        expectedUnderlyingOut,
        attemptedMinUsdOut: expectedUsdOut + 1n,
        selector: revertSelector(boundaryFailure),
        protocolBroadcastDelta: 0,
        balancesUnchanged: true
      },
      redeem: { hash: pairRedeem.hash, usdOut: expectedUsdOut, underlyingOut: expectedUnderlyingOut },
      balances: { beforeDeposit: beforePairDeposit, afterDeposit: afterPairDeposit, afterRedeem: afterPairRedeem },
      supplies: { beforeDeposit: pairSuppliesBefore, afterDeposit: pairSuppliesAfterDeposit, afterRedeem: pairSuppliesAfterRedeem },
      controllerBalances: { before: controllerBeforePair, after: controllerAfterPair },
      perpJrHolderBalances: { before: perpJrHoldersBefore, after: perpJrHoldersAfter },
      retainedJuniorFee: retainedJr,
      session: { before: pairSessionBefore, afterDeposit: pairSessionAfterDeposit, afterRedeem: pairSessionAfterRedeem }
    },
    dexFailure: {
      disableHash,
      selector: revertSelector(dexFailure),
      protocolBroadcastDelta: 0,
      balancesUnchanged: true,
      sessionUnchanged: true
    },
    seniorRouter: {
      deposit: {
        hash: seniorDeposit.hash,
        underlyingIn: seniorDepositAmount,
        expectedNotes: seniorExpectedNotes,
        actualNotes: seniorNotes
      },
      minOutBoundary: {
        expectedUnderlying: seniorExpectedUnderlying,
        attemptedMinUnderlying: seniorExpectedUnderlying + 1n,
        selector: revertSelector(seniorBoundaryFailure),
        protocolBroadcastDelta: 0,
        balancesUnchanged: true
      },
      redeem: { hash: seniorRedeem.hash, notesIn: seniorNotes, underlyingOut: seniorExpectedUnderlying },
      resilience: {
        amountIn: resilienceAmount,
        expectedNotes: resilienceExpectedNotes,
        preSubmit: {
          errorCode: preSubmitFailure.code,
          broadcastDelta: 0,
          balancesUnchanged: true
        },
        confirmation: {
          hash: recoveredDeposit.hash,
          broadcastDelta: 1,
          statuses: recoveredDeposit.updates.map(({ status }) => status).filter(Boolean),
          notesOut: recoveredNotes,
          cleanupHash: cleanupRedeem.hash,
          cleanupUnderlying
        }
      },
      balances: {
        initial: seniorInitial,
        afterDeposit: seniorAfterDeposit,
        afterRedeem: seniorAfterRedeem,
        afterRecoveredDeposit,
        final: seniorFinal
      },
      supplies: { initial: seniorSuppliesInitial, final: seniorSuppliesFinal }
    },
    browser: {
      browser: version.Browser,
      sentTransactions: sentTransactions.map(({ hash, transaction }) => ({
        hash,
        to: transaction.to,
        selector: String(transaction.data || transaction.input || "0x").slice(0, 10)
      })),
      rpcMethods: [...new Set(rpcMethods)],
      injectedFailures
    },
    initialSession
  });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`local Router/DEX lifecycle: ${sentTransactions.length} browser transactions, exact boundary and rollback checks passed`);
} finally {
  try { await rpc("evm_revert", [snapshot]); } catch {}
  client?.close();
  frontend?.kill("SIGTERM");
  chrome?.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
