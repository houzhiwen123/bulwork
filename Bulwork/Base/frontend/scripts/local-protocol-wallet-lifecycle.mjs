import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const repositoryRoot = resolve(frontendRoot, "..");
const manifestPath = resolve(
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || resolve(repositoryRoot, ".keeper/research-devnet/deployment.json")
);
const rpcUrl = process.env.FRONTEND_RPC_URL || "http://127.0.0.1:8545";
const expectedChainId = Number(process.env.FRONTEND_EXPECTED_CHAIN_ID || 8453);
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const evidenceDir = resolve(process.env.FRONTEND_EVIDENCE_DIR || resolve(frontendRoot, "fixtures"));
const reportPath = resolve(evidenceDir, "local-protocol-wallet-lifecycle.json");
const temporary = await mkdtemp(resolve(tmpdir(), "factor-protocol-wallet-"));
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const normalizeAddress = (value) => String(value).toLowerCase();
const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const addressWord = (value) => normalizeAddress(value).slice(2).padStart(64, "0");
const balanceOfData = (account) => `0x70a08231${addressWord(account)}`;

if (!existsSync(manifestPath)) throw new Error(`deployment manifest not found: ${manifestPath}`);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
assert(String(manifest.classification || "").includes("LOCAL-CLEANROOM"));
assert.equal(manifest.chainId, expectedChainId);
const account = manifest.roles.admin;
const contracts = manifest.contracts;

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

async function tokenBalance(token, owner = account) {
  return BigInt(await rpc("eth_call", [{ to: token, data: balanceOfData(owner) }, "latest"]));
}

async function balances() {
  const [underlying, perpJr, notes] = await Promise.all([
    tokenBalance(contracts.underlying),
    tokenBalance(contracts.perpJr),
    tokenBalance(contracts.jrVault)
  ]);
  return { underlying, perpJr, notes };
}

const serializeBalances = (value) => Object.fromEntries(
  Object.entries(value).map(([key, amount]) => [key, amount.toString()])
);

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

async function waitFor(client, expression, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await client.evaluate(expression)) return;
    await delay(50);
  }
  throw new Error(`timed out: ${expression}`);
}

async function setTrade(client, { direction, amount }) {
  await client.evaluate(`(() => {
    document.querySelector('[data-action="path"][data-value="vault"]').click();
    document.querySelector('[data-action="direction"][data-value=${JSON.stringify(direction)}]').click();
    const input = document.querySelector('[data-testid="amount-input"]');
    input.value = ${JSON.stringify(amount)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('[data-testid="preview-button"]').click();
  })()`);
  await waitFor(client, `(() => {
    const button = document.querySelector('[data-testid="submit-button"]');
    return button?.innerText === "REVIEW TRANSACTION" && !button.disabled;
  })()`);
  await client.evaluate(`document.querySelector('[data-testid="submit-button"]').click()`);
  try {
    await waitFor(client, `document.querySelector('[data-action="confirm-transaction"]')`);
  } catch (error) {
    const review = await client.evaluate(`document.querySelector('[data-testid="transaction-review"]')?.innerText || document.body.innerText`);
    throw new Error(`${error.message}\n${review}`);
  }
}

async function confirmTrade(client) {
  await client.evaluate(`document.querySelector('[data-action="confirm-transaction"]').click()`);
  await waitFor(
    client,
    `document.querySelector('[data-testid="transaction-review"] .transaction-review-head span')?.innerText === "CONFIRMED"`,
    60_000
  );
}

const serverPort = await freePort();
const debugPort = await freePort();
const snapshot = await rpc("evm_snapshot");
const rpcMethods = [];
const sentTransactions = [];
let client;
let frontend;
let chrome;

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
        error: {
          code: Number(error.code || -32000),
          message: error.message || String(error),
          data: error.data ?? null
        }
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
    window.__localWalletCalls = [];
    window.ethereum = {
      on() {},
      removeListener() {},
      request({ method, params = [] }) {
        window.__localWalletCalls.push({ method, params });
        return new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          window.localRpcBridge(JSON.stringify({ id, method, params }));
        });
      }
    };
  })();` });
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 1000
  });
  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/junior` });
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);

  const initial = await balances();
  assert(initial.underlying >= 100_000_000n);
  assert(initial.perpJr >= 100_000_000n);

  await setTrade(client, { direction: "mint", amount: "1" });
  const depositReview = await client.evaluate(`document.querySelector('[data-testid="transaction-review"]').innerText`);
  assert(depositReview.includes("cbBTC"));
  assert(depositReview.includes("cbBTC-Jr"));
  await confirmTrade(client);
  const afterDeposit = await balances();
  assert.equal(initial.underlying - afterDeposit.underlying, 100_000_000n);
  assert.equal(initial.perpJr - afterDeposit.perpJr, 100_000_000n);
  assert.equal(afterDeposit.notes - initial.notes, 1_000_000_000_000_000_000n);
  const depositSendCount = sentTransactions.length;
  assert.equal(depositSendCount, 3, "deposit must send two approvals and one protocol transaction");

  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/portfolio` });
  await waitFor(client, `document.querySelector('[data-testid="portfolio-connected"]')`);
  const portfolioAfterDeposit = await client.evaluate(`document.querySelector('[data-testid="portfolio-connected"]').innerText`);
  assert(portfolioAfterDeposit.includes("119997.9908"), "portfolio must render the updated JR Perp balance");

  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/keepers/advanced` });
  await waitFor(client, `(() => {
    const value = document.querySelector('[data-keeper="junior"] [data-testid="keeper-wallet-state"] strong')?.innerText;
    return value && value !== "—";
  })()`);
  const jrVaultNoteDisplay = await client.evaluate(
    `document.querySelector('[data-keeper="junior"] [data-testid="keeper-wallet-state"] strong').innerText`
  );
  assert.equal(jrVaultNoteDisplay, "1.009999", "keeper position must render the updated JR Vault note balance");

  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/junior` });
  await waitFor(client, `document.querySelector('[data-testid="trade-card"]')`);
  await setTrade(client, { direction: "redeem", amount: "1" });
  await confirmTrade(client);
  const afterRedeem = await balances();
  assert.deepEqual(afterRedeem, initial, "deposit and exact redeem must restore all three user balances");
  assert.equal(sentTransactions.length, depositSendCount + 2, "redeem needs one exact approval and one protected exit");
  const [approved, exited] = sentTransactions.slice(depositSendCount).map(row => row.transaction);
  assert.equal(normalizeAddress(approved.to), normalizeAddress(contracts.jrVault));
  assert.equal(approved.data.toLowerCase(), `0x095ea7b3${addressWord(contracts.pairRouter)}${word(10n ** 18n)}`);
  assert.equal(normalizeAddress(exited.to), normalizeAddress(contracts.pairRouter));
  assert.equal(exited.data.slice(0, 10), "0x3b0b8ad8");
  const remaining = await rpc("eth_call", [{
    to: contracts.jrVault,
    data: `0xdd62ed3e${addressWord(account)}${addressWord(contracts.pairRouter)}`
  }, "latest"]);
  assert.equal(BigInt(remaining), 0n, "the router must consume only the exact note allowance");

  await setTrade(client, { direction: "redeem", amount: "0.01" });
  const failureBefore = await balances();
  const sendCountBeforeFailure = sentTransactions.length;
  await client.evaluate(`document.querySelector('[data-action="confirm-transaction"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-review"]')?.innerText.includes("FAILED")`);
  const failureText = await client.evaluate(`document.querySelector('[data-testid="transaction-review"]').innerText`);
  const failureAfter = await balances();
  assert.deepEqual(failureAfter, failureBefore, "failed final simulation must not change balances");
  assert.equal(sentTransactions.length, sendCountBeforeFailure, "failed final simulation must not broadcast");
  assert.match(failureText, /insufficient JR notes/i);

  const journal = await client.evaluate(`(() => {
    const key = Object.keys(localStorage).find((item) => item.startsWith("factor-cleanroom:transaction-journal:v1:"));
    const payload = key ? JSON.parse(localStorage.getItem(key)) : null;
    return { key, records: payload?.records || [] };
  })()`);
  assert.equal(journal.records.length, 5);
  assert(journal.records.every((record) => record.status === "CONFIRMED"));
  assert.equal(journal.records.filter((record) => record.kind === "approval").length, 3);
  assert.equal(journal.records.filter((record) => record.kind === "protocol").length, 2);

  const screenshot = Buffer.from((await client.send("Page.captureScreenshot", { format: "png", fromSurface: true })).data, "base64");
  const screenshotFile = "local-protocol-wallet-lifecycle.png";
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(resolve(dirname(reportPath), screenshotFile), screenshot);
  await writeFile(reportPath, `${JSON.stringify({
    schemaVersion: 1,
    classification: "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION",
    chainId: manifest.chainId,
    account,
    deployment: { blockNumber: manifest.blockNumber, blockHash: manifest.blockHash },
    contracts: { underlying: contracts.underlying, perpJr: contracts.perpJr, jrVault: contracts.jrVault, pairRouter: contracts.pairRouter },
    vector: {
      deposit: { underlyingIn: "100000000", perpJrIn: "100000000", notesOut: "1000000000000000000" },
      redeem: { notesIn: "1000000000000000000", underlyingOut: "100000000", perpJrOut: "100000000" },
      failure: { notesIn: "10000000000000000", reason: "NATURAL_BALANCE_SHORT_BY_LOCKED_MINIMUM" }
    },
    balances: {
      initial: serializeBalances(initial),
      afterDeposit: serializeBalances(afterDeposit),
      afterRedeem: serializeBalances(afterRedeem),
      failureBefore: serializeBalances(failureBefore),
      failureAfter: serializeBalances(failureAfter)
    },
    transactionCount: sentTransactions.length,
    transactions: sentTransactions.map(({ hash, transaction }) => ({
      hash,
      to: transaction.to,
      selector: String(transaction.data || "0x").slice(0, 10)
    })),
    journal: {
      recordCount: journal.records.length,
      statuses: journal.records.map((record) => record.status),
      kinds: journal.records.map((record) => record.kind)
    },
    finalSimulationFailure: {
      text: failureText,
      broadcastCountBefore: sendCountBeforeFailure,
      broadcastCountAfter: sentTransactions.length,
      atomicBalances: serializeBalances(failureAfter)
    },
    browser: version.Browser,
    rpcMethods: [...new Set(rpcMethods)],
    portfolioAfterDeposit,
    jrVaultNoteDisplay,
    screenshot: { file: screenshotFile, sha256: sha256(screenshot) }
  }, null, 2)}\n`);
  console.log("local protocol wallet lifecycle: approval, deposit, redeem and atomic failure passed");
} finally {
  client?.close();
  for (const process of [chrome, frontend]) {
    if (process && process.exitCode === null) {
      const exited = new Promise((resolveExit) => process.once("exit", resolveExit));
      process.kill("SIGTERM");
      await Promise.race([exited, delay(2_000)]);
      if (process.exitCode === null) process.kill("SIGKILL");
    }
  }
  await rpc("evm_revert", [snapshot]).catch(() => false);
  await rm(temporary, { recursive: true, force: true });
}
