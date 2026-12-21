import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const reportPath = resolve(frontendRoot, "fixtures/local-production-wallet.json");
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "factor-production-wallet-"));
const address = (value) => `0x${BigInt(value).toString(16).padStart(40, "0")}`;
const account = address(99);
const alternateAccount = address(100);
const contracts = {
  controller: address(1), underlying: address(2), perpSr: address(3), perpJr: address(4),
  srVault: address(5), jrVault: address(6), underlyingRouter: address(7), usd: address(8), usdVault: address(9),
  manager: address(10), firstBondSr: address(11), firstBondJr: address(12)
};
const bondID = `0x${0x1234n.toString(16).padStart(64, "0")}`;
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const historyTimestamps = [1_000_000, ...Array.from({ length: 10 }, (_, index) => 6_184_000 + index * 86_400)];
const historyEvents = historyTimestamps.map((blockTimestamp, index) => ({
  blockTimestamp: String(blockTimestamp),
  subDR: "1050000000000000000", vmDR: "1000000000000000000",
  perpJrVM: String(1_330_000_000_000_000_000n + BigInt(index) * 500_000_000_000_000n),
  perpSrReserveValue: "100000000", perpJrReserveValue: "300000000",
  perpSrPrice: String(10_000_000_000_000n + BigInt(index) * 2_600_000_000n),
  perpJrPrice: "10000000000000", underlyingPrice: "82000000000000000000000",
  rebalanceValue: String(20_000 + index * 500), isPerpSrPayer: false
}));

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

class CdpClient {
  constructor(url) { this.url = url; this.nextId = 1; this.pending = new Map(); }
  async connect() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result || {});
    });
    await new Promise((resolveOpen, reject) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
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

async function waitFor(client, expression, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await client.evaluate(expression)) return;
    await delay(50);
  }
  const diagnostic = await client.evaluate(`(() => ({
    title: document.title,
    body: document.body?.innerText?.slice(0, 2000) || "",
    review: document.querySelector('[data-testid="transaction-review"]')?.innerText || "",
    submit: document.querySelector('[data-testid="submit-button"]')?.innerText || ""
  }))()`);
  throw new Error(`timed out: ${expression}\n${JSON.stringify(diagnostic)}`);
}

const mime = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" };
const serverPort = await freePort();
const debugPort = await freePort();
const server = createHttpServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, `http://${request.headers.host}`).pathname);
  const json = (body) => {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(body));
  };
  if (pathname === "/api/config") {
    json({
      connected: true, schemaVersion: 1, classification: "LOCAL-CLEANROOM/PRODUCTION-CANDIDATE",
      transactionMode: "enabled", chainId: 8453, chainHex: "0x2105", explorerUrl: "https://basescan.org",
      contracts,
      products: { junior: { vault: contracts.jrVault, perp: contracts.perpJr }, senior: { vault: contracts.srVault, perp: contracts.perpSr }, usd: { vault: contracts.usdVault, perp: contracts.perpSr } },
      fixedTermBonds: [{ senior: contracts.firstBondSr, junior: contracts.firstBondJr, inventoryIndex: 0 }],
      decimals: { underlying: 8, usd: 6, perp: 8, notes: 18 }
    });
    return;
  }
  if (pathname === "/api/runtime") {
    json({
      connected: true,
      classification: "LOCAL-CLEANROOM/PRODUCTION-WALLET-FIXTURE",
      blockNumber: 1,
      state: {
        subDrWad: "1000000000000000000", vmDrWad: "1000000000000000000",
        userOpsPaused: false, systemOpsPaused: false,
        srTotalSupply: "100000000", jrTotalSupply: "100000000",
        srReserveValue: "100000000", jrReserveValue: "100000000",
        srVmWad: "0", jrVmWad: "1333333333333333333",
        underlyingPriceWad: "82000000000000000000000"
      },
      reserves: { senior: { underlyingBal: "0", tranches: [] }, junior: { underlyingBal: "0", tranches: [] } },
      vaults: {
        junior: { tvl: "0", paused: false }, senior: { tvl: "0", paused: false }, usd: { tvl: "1000000000000000000", totalSupply: "1000000000000000000", paused: null }
      },
      fixedTermBonds: [{
        inventoryIndex: 0,
        bondID,
        maturityDate: "1790000000",
        isMature: true,
        secondsToMaturity: "0",
        senior: { token: contracts.firstBondSr, totalSupply: "100000000000", trancheClaim: "0" },
        junior: { token: contracts.firstBondJr, totalSupply: "100000000000", trancheClaim: "1143907" }
      }]
    });
    return;
  }
  if (pathname === "/api/history") {
    json({
      connected: true,
      classification: "LOCAL-CLEANROOM/HISTORY-FIXTURE",
      asOfTimestamp: String(historyTimestamps.at(-1) + 100),
      events: historyEvents
    });
    return;
  }
  if (pathname === "/api/quote") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    json({
      classification: "SYNTHETIC-LOCAL ETH_CALL", chainId: 8453,
      product: input.product, path: input.path, operation: input.operation, amount: input.amount,
      target: contracts.controller,
      calldata: `0x00a9fae0${"0".repeat(256)}`,
      fields: input.path === "vault"
        ? input.operation === "redeem"
          ? input.product === "usd"
            ? { underlyingOut: "4376288", perpOut: "630632100" }
            : { underlyingOut: "0", perpOut: "3992878900" }
          : { underlyingIn: "50000000", perpIn: "50000000", notesOut: "90000000" }
        : input.operation === "redeem"
          ? { underlyingOut: "137000", srTotalFee: "0", srProtocolFee: "0", jrTotalFee: "24668775771025119", jrProtocolFee: "0" }
          : input.product === "senior"
            ? { srOut: "90000000", jrOut: "0", srTotalFee: "10000000000000000", srProtocolFee: "0", jrTotalFee: "0", jrProtocolFee: "0" }
            : { srOut: "0", jrOut: "90000000", srTotalFee: "0", srProtocolFee: "0", jrTotalFee: "10000000000000000", jrProtocolFee: "0" },
      limits: null, availability: null,
      boundary: { minOut: "90000000", exact: { status: "SUCCESS" }, plusOne: { status: "REVERT", selector: "0xbc3944e7" } },
      simulation: { status: "SUCCESS", output: "0x", selector: null }
    });
    return;
  }
  const relative = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  let file = join(frontendRoot, relative);
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(frontendRoot, "index.html");
  response.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  createReadStream(file).pipe(response);
});

const chrome = spawn(chromePath, [
  "--headless=new", "--disable-background-networking", "--disable-default-apps", "--disable-extensions",
  "--disable-gpu", "--disable-sync", "--no-first-run", "--remote-allow-origins=*",
  `--remote-debugging-port=${debugPort}`, `--user-data-dir=${resolve(temporary, "chrome")}`, "about:blank"
], { stdio: "ignore" });

try {
  await new Promise((resolveListen) => server.listen(serverPort, "127.0.0.1", resolveListen));
  let version;
  for (let i = 0; i < 200; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (response.ok) { version = await response.json(); break; }
    } catch {}
    await delay(50);
  }
  assert(version?.Browser, "Chrome DevTools did not start");
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${serverPort}/junior`)}`, { method: "PUT" })).json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 1000 });
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const listeners = {};
    const transactionStoreKey = "factor-cleanroom:test-wallet-transactions";
    const allowanceStoreKey = "factor-cleanroom:test-wallet-allowances";
    const sendCountStoreKey = "factor-cleanroom:test-wallet-send-count";
    const sendLogStoreKey = "factor-cleanroom:test-wallet-send-log";
    const protocolFailureStoreKey = "factor-cleanroom:test-wallet-protocol-prepare-failure";
    const approvalFailureTokenStoreKey = "factor-cleanroom:test-wallet-approval-prepare-failure-token";
    const rejectNextSendStoreKey = "factor-cleanroom:test-wallet-reject-next-send";
    const connectFailureStoreKey = "factor-cleanroom:test-wallet-connect-failure";
    const switchFailureStoreKey = "factor-cleanroom:test-wallet-switch-failure";
    const accountStoreKey = "factor-cleanroom:test-wallet-account";
    const chainStoreKey = "factor-cleanroom:test-wallet-chain";
    const readStored = (key, fallback) => {
      try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    };
    let sent = Number(localStorage.getItem(sendCountStoreKey) || "0");
    const sentTransactions = new Map(Object.entries(readStored(transactionStoreKey, {})));
    const allowances = readStored(allowanceStoreKey, {});
    const sendLog = readStored(sendLogStoreKey, []);
    const blockHash = "0x" + "ab".repeat(32);
    let activeAccount = localStorage.getItem(accountStoreKey);
    if (activeAccount === null) activeAccount = ${JSON.stringify(account)};
    let activeChain = localStorage.getItem(chainStoreKey) || "0x2105";
    let transportConnected = true;
    window.__walletMode = localStorage.getItem("factor-cleanroom:test-wallet-mode") || "confirmed";
    const word = (value) => BigInt(value).toString(16).padStart(64, "0");
    const addressFromWord = (data, offset) => "0x" + data.slice(offset + 24, offset + 64).toLowerCase();
    const allowanceKey = (token, owner, spender) => [token, owner, spender].map((value) => String(value).toLowerCase()).join(":");
    const persistTransactions = () => localStorage.setItem(transactionStoreKey, JSON.stringify(Object.fromEntries(sentTransactions)));
    const emit = (event, payload) => (listeners[event] || []).forEach((listener) => listener(payload));
    window.__walletSetAccount = (next) => {
      activeAccount = next || "";
      localStorage.setItem(accountStoreKey, activeAccount);
      emit("accountsChanged", activeAccount ? [activeAccount] : []);
    };
    window.__walletSetChain = (next) => {
      activeChain = next;
      localStorage.setItem(chainStoreKey, activeChain);
      emit("chainChanged", activeChain);
    };
    window.__walletDisconnect = () => {
      transportConnected = false;
      const error = new Error("Provider transport disconnected");
      error.code = 4900;
      emit("disconnect", error);
    };
    window.__walletReconnect = () => {
      transportConnected = true;
      emit("connect", { chainId: activeChain });
    };
    window.__walletMessage = (payload) => emit("message", payload);
    window.__walletCalls = [];
    window.ethereum = {
      on(event, listener) { (listeners[event] ||= []).push(listener); },
      removeListener() {},
      async request({ method, params = [] }) {
        window.__walletCalls.push({ method, params });
        if (!transportConnected) {
          const error = new Error("Provider transport disconnected");
          error.code = 4900;
          throw error;
        }
        if (method === "eth_accounts") return activeAccount ? [activeAccount] : [];
        if (method === "eth_requestAccounts") {
          const failure = localStorage.getItem(connectFailureStoreKey);
          if (failure) {
            localStorage.removeItem(connectFailureStoreKey);
            const error = new Error(failure === "reject" ? "User rejected the request." : "Injected account request RPC failure");
            error.code = failure === "reject" ? 4001 : -32099;
            throw error;
          }
          if (!activeAccount) {
            activeAccount = ${JSON.stringify(account)};
            localStorage.setItem(accountStoreKey, activeAccount);
            emit("accountsChanged", [activeAccount]);
          }
          return [activeAccount];
        }
        if (method === "eth_chainId") return activeChain;
        if (method === "wallet_switchEthereumChain") {
          const failure = localStorage.getItem(switchFailureStoreKey);
          if (failure) {
            localStorage.removeItem(switchFailureStoreKey);
            const error = new Error(
              failure === "reject" ? "User rejected the request."
                : failure === "unknown-chain" ? "Unrecognized chain ID"
                  : "Injected chain switch RPC failure"
            );
            error.code = failure === "reject" ? 4001 : failure === "unknown-chain" ? 4902 : -32099;
            throw error;
          }
          window.__walletSetChain(params[0]?.chainId || "0x2105");
          return null;
        }
        if (method === "wallet_addEthereumChain") {
          window.__walletSetChain(params[0]?.chainId || "0x2105");
          return null;
        }
        if (method === "eth_call") {
          const call = params[0] || {};
          const data = call.data || "0x";
          if (data.startsWith("0xdd62ed3e")) {
            const owner = addressFromWord(data, 10);
            const spender = addressFromWord(data, 74);
            return "0x" + word(allowances[allowanceKey(call.to, owner, spender)] || 0);
          }
          if (data.startsWith("0x70a08231")) {
            const token = String(call.to || "").toLowerCase();
            const balances = {
              [${JSON.stringify(contracts.perpJr.toLowerCase())}]: 8524106100n,
              [${JSON.stringify(contracts.perpSr.toLowerCase())}]: 8079698500n,
              [${JSON.stringify(contracts.jrVault.toLowerCase())}]: 474271839185754n,
              [${JSON.stringify(contracts.usdVault.toLowerCase())}]: 10672408000000000000n,
              [${JSON.stringify(contracts.firstBondSr.toLowerCase())}]: 0n,
              [${JSON.stringify(contracts.firstBondJr.toLowerCase())}]: 7081000000n
            };
            return "0x" + word(balances[token] ?? 100000000n);
          }
          const failureToken = localStorage.getItem(approvalFailureTokenStoreKey);
          if (
            data.startsWith("0x095ea7b3") &&
            failureToken &&
            String(call.to || "").toLowerCase() === failureToken.toLowerCase()
          ) {
            localStorage.removeItem(approvalFailureTokenStoreKey);
            const error = new Error("injected approval preparation failure");
            error.code = -32097;
            throw error;
          }
          if (
            localStorage.getItem(protocolFailureStoreKey) === "1" &&
            !data.startsWith("0x095ea7b3") &&
            !data.startsWith("0xdd62ed3e") &&
            !data.startsWith("0x70a08231")
          ) {
            localStorage.removeItem(protocolFailureStoreKey);
            const error = new Error("injected protocol preparation failure after approval");
            error.code = -32098;
            throw error;
          }
          return "0x";
        }
        if (method === "eth_estimateGas") return "0x5208";
        if (method === "eth_sendTransaction") {
          if (localStorage.getItem(rejectNextSendStoreKey) === "1") {
            localStorage.removeItem(rejectNextSendStoreKey);
            const error = new Error("User rejected the request.");
            error.code = 4001;
            throw error;
          }
          sent += 1;
          localStorage.setItem(sendCountStoreKey, String(sent));
          const hash = "0x" + sent.toString(16).padStart(64, "0");
          const transaction = { ...params[0], hash, nonce: "0x" + (sent - 1).toString(16), input: params[0].data };
          sentTransactions.set(hash, transaction);
          persistTransactions();
          const data = transaction.data || "0x";
          const selector = data.slice(0, 10).toLowerCase();
          if (selector === "0x095ea7b3") {
            const spender = addressFromWord(data, 10);
            const amount = BigInt("0x" + data.slice(74, 138)).toString();
            allowances[allowanceKey(transaction.to, transaction.from, spender)] = amount;
            localStorage.setItem(allowanceStoreKey, JSON.stringify(allowances));
          }
          sendLog.push({ hash, to: transaction.to, selector, kind: selector === "0x095ea7b3" ? "approval" : "protocol" });
          localStorage.setItem(sendLogStoreKey, JSON.stringify(sendLog));
          return hash;
        }
        if (method === "eth_blockNumber") return "0x2";
        if (method === "eth_getTransactionByHash") {
          if (window.__walletMode === "replaced") return null;
          return sentTransactions.get(params[0]) || null;
        }
        if (method === "eth_getTransactionReceipt") {
          if (window.__walletMode === "pending" || window.__walletMode === "replaced") return null;
          if (window.__walletMode === "rpc-unavailable") {
            const error = new Error("injected receipt RPC failure");
            error.code = -32099;
            throw error;
          }
          return { transactionHash: params[0], status: window.__walletMode === "reverted" ? "0x0" : "0x1", blockNumber: "0x1", blockHash };
        }
        if (method === "eth_getBlockByHash") return window.__walletMode === "reorged" ? null : { number: "0x1", hash: blockHash };
        if (method === "eth_getTransactionCount") return window.__walletMode === "replaced" ? "0xffff" : "0x0";
        throw new Error("Unexpected mock wallet method " + method);
      }
    };
  })();` });
  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/junior` });
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
  await client.evaluate(`(() => {
    const amount = document.querySelector('[data-testid="amount-input"]');
    amount.value = "1";
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('[data-action="path"][data-value="direct"]').click();
    document.querySelector('[data-testid="preview-button"]').click();
  })()`);
  await waitFor(client, `document.querySelector('[data-testid="submit-button"]')?.innerText === "REVIEW TRANSACTION"`);
  await delay(150);
  await client.evaluate(`document.querySelector('[data-testid="submit-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-review"]')?.innerText.includes("ONCHAIN_MIN_OUT")`);
  const before = await client.evaluate(`window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length`);
  assert.equal(before, 0, "review must not submit a transaction");
  await client.evaluate(`(() => {
    const confirm = document.querySelector('[data-action="confirm-transaction"]');
    confirm.click();
    confirm.click();
  })()`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-review"]')?.innerText.includes("CONFIRMED")`);
  const observation = await client.evaluate(`(() => ({
    title: document.title,
    wallet: document.querySelector('[data-testid="wallet-button"]').innerText,
    review: document.querySelector('[data-testid="transaction-review"]').innerText,
    sendCount: window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length,
    methods: [...new Set(window.__walletCalls.map((item) => item.method))],
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
  }))()`);
  assert.equal(observation.sendCount, 2, "one approval and one protocol transaction expected");
  assert.equal(observation.horizontalOverflow, false);
  assert(observation.methods.includes("eth_call"));
  assert(observation.methods.includes("eth_estimateGas"));
  assert(observation.review.includes("CONFIRMED"));
  const journalBeforeReload = await client.evaluate(`(() => {
    const key = Object.keys(localStorage).find((item) => item.startsWith("factor-cleanroom:transaction-journal:v1:"));
    const journal = key ? JSON.parse(localStorage.getItem(key)) : null;
    return { key, recordCount: journal?.records?.length || 0, statuses: journal?.records?.map((record) => record.status) || [] };
  })()`);
  assert.equal(journalBeforeReload.recordCount, 2);
  assert(journalBeforeReload.statuses.every((status) => status === "CONFIRMED"));
  await client.send("Page.reload", { ignoreCache: true });
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-review"]')?.innerText.includes("CONFIRMED")`);
  const journalAfterReload = await client.evaluate(`(() => {
    const key = Object.keys(localStorage).find((item) => item.startsWith("factor-cleanroom:transaction-journal:v1:"));
    const journal = key ? JSON.parse(localStorage.getItem(key)) : null;
    return {
      recordCount: journal?.records?.length || 0,
      statuses: journal?.records?.map((record) => record.status) || [],
      recoveredReview: document.querySelector('[data-testid="transaction-review"]')?.innerText || ""
    };
  })()`);
  assert.equal(journalAfterReload.recordCount, 2);
  assert(journalAfterReload.recoveredReview.includes("CONFIRMED"));
  const observeRecoveryState = async ({ mode, seedStatus, expectedStatus }) => {
    await client.evaluate(`(() => {
      const key = Object.keys(localStorage).find((item) => item.startsWith("factor-cleanroom:transaction-journal:v1:"));
      const journal = JSON.parse(localStorage.getItem(key));
      const protocol = journal.records.find((record) => record.kind === "protocol");
      const approval = journal.records.find((record) => record.kind === "approval");
      if (approval?.status === "CONFIRMED") approval.finalized = true;
      Object.assign(protocol, {
        status: ${JSON.stringify(seedStatus)},
        resumeStatus: null,
        confirmations: 0,
        finalized: false,
        receipt: null,
        error: null,
        updatedAt: Date.now()
      });
      localStorage.setItem(key, JSON.stringify(journal));
      localStorage.setItem("factor-cleanroom:test-wallet-mode", ${JSON.stringify(mode)});
    })()`);
    await client.send("Page.reload", { ignoreCache: true });
    await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
    await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === ${JSON.stringify(expectedStatus)}`);
    const beforeClick = await client.evaluate(`window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length`);
    await client.evaluate(`document.querySelector('[data-testid="submit-button"]')?.click()`);
    await delay(50);
    return await client.evaluate(`(() => ({
      status: document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status,
      text: document.querySelector('[data-testid="transaction-recovery-banner"]')?.innerText || "",
      locked: document.querySelector('.app-shell')?.dataset.transactionLocked,
      submitDisabled: Boolean(document.querySelector('[data-testid="submit-button"]')?.disabled),
      submitText: document.querySelector('[data-testid="submit-button"]')?.innerText || "",
      sendDelta: window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length - ${beforeClick}
    }))()`);
  };
  const pendingRecovery = await observeRecoveryState({ mode: "pending", seedStatus: "PENDING", expectedStatus: "PENDING" });
  const rpcUnavailableRecovery = await observeRecoveryState({ mode: "rpc-unavailable", seedStatus: "PENDING", expectedStatus: "RPC_UNAVAILABLE" });
  const reorgedRecovery = await observeRecoveryState({ mode: "reorged", seedStatus: "REORGED", expectedStatus: "REORGED" });
  const revertedRecovery = await observeRecoveryState({ mode: "reverted", seedStatus: "PENDING", expectedStatus: "REVERTED" });
  const replacedRecovery = await observeRecoveryState({ mode: "replaced", seedStatus: "PENDING", expectedStatus: "REPLACED" });
  const confirmedRecovery = await observeRecoveryState({ mode: "confirmed", seedStatus: "REORGED", expectedStatus: "CONFIRMED" });
  const recoveryStates = {
    pending: pendingRecovery,
    rpcUnavailable: rpcUnavailableRecovery,
    reorged: reorgedRecovery,
    confirmed: confirmedRecovery,
    reverted: revertedRecovery,
    replaced: replacedRecovery
  };
  for (const observation of [recoveryStates.pending, recoveryStates.rpcUnavailable, recoveryStates.reorged]) {
    assert.equal(observation.locked, "true");
    assert.equal(observation.submitDisabled, true);
    assert.equal(observation.sendDelta, 0);
    assert(observation.text.includes("Do not resubmit"));
  }
  assert.equal(recoveryStates.confirmed.locked, "false");
  assert(recoveryStates.confirmed.text.includes("confirmed with 2 confirmations"));
  assert.equal(recoveryStates.reverted.locked, "false");
  assert(recoveryStates.reverted.text.includes("reverted onchain"));
  assert.equal(recoveryStates.reverted.sendDelta, 0);
  assert.equal(recoveryStates.replaced.locked, "false");
  assert(recoveryStates.replaced.text.includes("replaced or dropped"));
  assert.equal(recoveryStates.replaced.sendDelta, 0);
  await client.evaluate(`document.querySelector('[data-testid="trade-card"]').scrollIntoView({ block: "start" })`);
  await delay(100);
  const desktopImage = Buffer.from((await client.send("Page.captureScreenshot", { format: "png", fromSurface: true })).data, "base64");
  await client.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false, screenWidth: 390, screenHeight: 844 });
  await client.evaluate(`document.querySelector('[data-testid="trade-card"]').scrollIntoView({ block: "start" })`);
  await delay(100);
  const narrowOverflow = await client.evaluate(`document.documentElement.scrollWidth > innerWidth + 1`);
  assert.equal(narrowOverflow, false);
  const narrowImage = Buffer.from((await client.send("Page.captureScreenshot", { format: "png", fromSurface: true })).data, "base64");
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 1000 });
  await client.evaluate(`document.querySelector('[data-route="/portfolio"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="portfolio-connected"]')?.innerText.includes("Fixed-term Tranches")`);
  const portfolioObservation = await client.evaluate(`(() => ({
    text: document.querySelector('[data-testid="portfolio-connected"]').innerText,
    evidence: document.querySelector('[data-testid="portfolio-connected"]').dataset.evidence,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
  }))()`);
  assert.equal(portfolioObservation.horizontalOverflow, false);
  assert.equal(portfolioObservation.evidence, "TARGET-OBSERVED/LOCAL-CLEANROOM-INVENTORY");
  assert(portfolioObservation.text.includes("$13,615,186.19"));
  assert(portfolioObservation.text.includes("166.03886 BTC"));
  assert(portfolioObservation.text.includes("cbBTC-Jr"));
  assert(portfolioObservation.text.includes("cbBTC-Sr"));
  assert(portfolioObservation.text.includes("cbBTC-Jrt"));
  assert(portfolioObservation.text.includes("70.81"));
  assert(portfolioObservation.text.includes("REDEEM FIXED TRANCHES"));
  const portfolioDesktopImage = Buffer.from((await client.send("Page.captureScreenshot", { format: "png", fromSurface: true })).data, "base64");
  await client.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false, screenWidth: 390, screenHeight: 844 });
  const portfolioNarrowOverflow = await client.evaluate(`document.documentElement.scrollWidth > innerWidth + 1`);
  assert.equal(portfolioNarrowOverflow, false);
  const portfolioNarrowImage = Buffer.from((await client.send("Page.captureScreenshot", { format: "png", fromSurface: true })).data, "base64");
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 1000 });
  const sendCountBeforeFixedTerm = await client.evaluate(`window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length`);
  await client.evaluate(`document.querySelector('[data-action="fixed-term-open"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="fixed-term-modal"]')?.innerText.includes("0.00081 cbBTC")`);
  await client.evaluate(`document.querySelector('[data-action="fixed-term-review"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="fixed-term-modal"]')?.innerText.includes("0x43027cbf")`);
  const fixedTermPreSignature = await client.evaluate(`window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length`);
  assert.equal(fixedTermPreSignature, sendCountBeforeFixedTerm, "fixed-term review must not submit a transaction");
  await client.evaluate(`document.querySelector('[data-action="fixed-term-confirm"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="fixed-term-modal"]')?.innerText.includes("CONFIRMED")`);
  const fixedTermObservation = await client.evaluate(`(() => {
    const sends = window.__walletCalls.filter((item) => item.method === "eth_sendTransaction");
    const last = sends.at(-1)?.params?.[0];
    return {
      text: document.querySelector('[data-testid="fixed-term-modal"]').innerText,
      sendCount: sends.length,
      target: last?.to,
      selector: last?.data?.slice(0, 10),
      arrayLength: last?.data ? BigInt("0x" + last.data.slice(74, 138)).toString() : null,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
    };
  })()`);
  assert.equal(fixedTermObservation.sendCount, sendCountBeforeFixedTerm + 1);
  assert.equal(fixedTermObservation.target, contracts.manager);
  assert.equal(fixedTermObservation.selector, "0x43027cbf");
  assert.equal(fixedTermObservation.arrayLength, "1");
  assert.equal(fixedTermObservation.horizontalOverflow, false);
  await client.evaluate(`document.querySelector('[data-action="fixed-term-close"]').click()`);
  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/keepers/advanced` });
  await waitFor(client, `document.querySelector('[data-keeper="junior"] [data-action="keeper-open"]') && !document.querySelector('[data-keeper="junior"] [data-action="keeper-open"]').disabled`);
  await waitFor(client, `document.querySelector('[data-keeper="senior"] dd') && [...document.querySelectorAll('[data-keeper="senior"] dd')].some(node => node.textContent === "1 USD")`);
  const sendCountBeforeKeeper = await client.evaluate(`window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length`);
  await client.evaluate(`document.querySelector('[data-keeper="junior"] [data-action="keeper-open"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("Max")`);
  await client.evaluate(`[...document.querySelectorAll('[data-action="keeper-percent"]')].find((node) => node.innerText === "Max").click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("39.928789")`);
  await client.evaluate(`document.querySelector('[data-action="keeper-review"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("PROPORTIONAL · NO DEX")`);
  const juniorKeeperObservation = await client.evaluate(`(() => ({
    text: document.querySelector('[data-testid="keeper-withdraw-modal"]').innerText,
    noteBalance: document.querySelector('[data-keeper="junior"] [data-testid="keeper-wallet-state"] strong').innerText,
    sendCount: window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
  }))()`);
  assert.equal(juniorKeeperObservation.sendCount, sendCountBeforeKeeper, "keeper review must not send a transaction");
  assert.equal(juniorKeeperObservation.noteBalance, "0.000474");
  assert.equal(juniorKeeperObservation.horizontalOverflow, false);
  await client.evaluate(`document.querySelector('[data-action="keeper-close"]').click()`);
  await client.evaluate(`document.querySelector('[data-keeper="senior"] [data-action="keeper-open"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("Max")`);
  await client.evaluate(`[...document.querySelectorAll('[data-action="keeper-percent"]')].find((node) => node.innerText === "Max").click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("4.376288 USDC")`);
  await client.evaluate(`document.querySelector('[data-action="keeper-review"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("6.306321 cbBTC-Sr")`);
  const seniorKeeperObservation = await client.evaluate(`(() => ({
    text: document.querySelector('[data-testid="keeper-withdraw-modal"]').innerText,
    noteBalance: document.querySelector('[data-keeper="senior"] [data-testid="keeper-wallet-state"] strong').innerText,
    sendCount: window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
  }))()`);
  assert.equal(seniorKeeperObservation.sendCount, sendCountBeforeKeeper, "keeper review must remain pre-signature");
  assert.equal(seniorKeeperObservation.noteBalance, "10.672408");
  assert.equal(seniorKeeperObservation.horizontalOverflow, false);
  await client.evaluate(`document.querySelector('[data-action="keeper-close"]').click()`);
  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/senior` });
  await waitFor(client, `document.querySelector('[data-testid="trade-card"]')`);
  await client.evaluate(`document.querySelector('[data-action="direction"][data-value="redeem"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="trade-percent-controls"]')`);
  await client.evaluate(`[...document.querySelectorAll('[data-action="trade-percent"]')].find((node) => node.innerText === "MAX").click()`);
  await waitFor(client, `document.querySelector('[data-testid="submit-button"]')?.innerText === "REVIEW TRANSACTION"`);
  await client.evaluate(`document.querySelector('[data-testid="submit-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-review"]')?.innerText.includes("Minimum cbBTC to receive")`);
  const perpRedeemObservation = await client.evaluate(`(() => ({
    amount: document.querySelector('[data-testid="amount-input"]').value,
    text: document.querySelector('[data-testid="transaction-review"]').innerText,
    sendCount: window.__walletCalls.filter((item) => item.method === "eth_sendTransaction").length,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
  }))()`);
  assert.equal(perpRedeemObservation.amount, "80.796985");
  assert.equal(perpRedeemObservation.sendCount, sendCountBeforeKeeper, "perp review must remain pre-signature");
  assert.equal(perpRedeemObservation.horizontalOverflow, false);
  await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/senior` });
  await waitFor(client, `document.querySelector('[data-product="senior"] .chart-card')?.dataset.historyClassification?.startsWith("LOCAL-CLEANROOM")`);
  const historyObservation = await client.evaluate(`(() => {
    const chart = document.querySelector('[data-product="senior"] .chart-card');
    const allPoints = chart.querySelector('polyline').getAttribute('points');
    [...chart.querySelectorAll('[data-action="range"]')].find((node) => node.dataset.value === '1M').click();
    const monthPoints = document.querySelector('[data-product="senior"] .chart-card polyline').getAttribute('points');
    return {
      classification: document.querySelector('[data-product="senior"] .chart-card').dataset.historyClassification,
      metrics: [...document.querySelectorAll('[data-product="senior"] .metric-grid strong')].map((node) => node.innerText),
      allPointCount: allPoints.trim().split(/\\s+/).length,
      monthPointCount: monthPoints.trim().split(/\\s+/).length,
      changed: allPoints !== monthPoints,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1
    };
  })()`);
  assert.equal(historyObservation.changed, true);
  assert.equal(historyObservation.allPointCount, historyEvents.length);
  assert.equal(historyObservation.monthPointCount, historyEvents.length - 1);
  assert.equal(historyObservation.horizontalOverflow, false);
  assert(historyObservation.metrics.every((entry) => entry.endsWith("%")));

  const resetWalletHarness = async (path, { accountValue = account, chainValue = "0x2105" } = {}) => {
    await client.evaluate(`(() => {
      for (const key of Object.keys(localStorage)) {
        if (
          key.startsWith("factor-cleanroom:transaction-journal:v1:") ||
          key.startsWith("factor-cleanroom:test-wallet-")
        ) localStorage.removeItem(key);
      }
      localStorage.setItem("factor-cleanroom:test-wallet-mode", "confirmed");
      localStorage.setItem("factor-cleanroom:test-wallet-account", ${JSON.stringify(accountValue || "")});
      localStorage.setItem("factor-cleanroom:test-wallet-chain", ${JSON.stringify(chainValue)});
    })()`);
    await client.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}${path}` });
    const expected = accountValue
      ? chainValue === "0x2105" ? `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")` : `document.querySelector('[data-testid="wallet-button"]')?.innerText === "SWITCH TO BASE"`
      : `document.querySelector('[data-testid="wallet-button"]')?.innerText === "CONNECT"`;
    await waitFor(client, expected);
  };

  const walletHarnessState = async () => await client.evaluate(`(() => {
    const activeAccount = localStorage.getItem("factor-cleanroom:test-wallet-account") || ${JSON.stringify(account)};
    const activeChain = localStorage.getItem("factor-cleanroom:test-wallet-chain") || "0x2105";
    const prefix = "factor-cleanroom:transaction-journal:v1:" + Number(BigInt(activeChain)) + ":";
    const key = Object.keys(localStorage).find((item) => item.startsWith(prefix) && item.endsWith(":" + activeAccount.toLowerCase()));
    const journal = key ? JSON.parse(localStorage.getItem(key)) : { records: [] };
    const sendLog = JSON.parse(localStorage.getItem("factor-cleanroom:test-wallet-send-log") || "[]");
    return {
      sendLog,
      records: (journal?.records || []).map((record) => ({ kind: record.kind, status: record.status, finalized: record.finalized })),
      locked: document.querySelector('.app-shell')?.dataset.transactionLocked || null
    };
  })()`);

  const prepareMarketTrade = async (tradePath = "direct") => {
    await waitFor(client, `document.querySelector('[data-testid="trade-card"]')`);
    await client.evaluate(`(() => {
      document.querySelector('[data-action="direction"][data-value="mint"]').click();
      document.querySelector('[data-action="path"][data-value=${JSON.stringify(tradePath)}]').click();
      const amount = document.querySelector('[data-testid="amount-input"]');
      amount.value = "1";
      amount.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('[data-testid="preview-button"]').click();
    })()`);
    await waitFor(client, `(() => {
      const button = document.querySelector('[data-testid="submit-button"]');
      return button?.innerText === "REVIEW TRANSACTION" && !button.disabled;
    })()`);
    await client.evaluate(`document.querySelector('[data-testid="submit-button"]').click()`);
    await waitFor(client, `document.querySelector('[data-action="confirm-transaction"]')`);
  };

  const confirmMarketTrade = async () => {
    await client.evaluate(`document.querySelector('[data-action="confirm-transaction"]').click()`);
    await waitFor(
      client,
      `document.querySelector('[data-testid="transaction-review"] .transaction-review-head span')?.innerText === "CONFIRMED"`
    );
  };

  const executeMarketProduct = async ({ path, product }) => {
    await resetWalletHarness(path);
    await prepareMarketTrade();
    await confirmMarketTrade();
    await waitFor(client, `document.querySelector('.app-shell')?.dataset.transactionLocked === "false"`);
    const result = await walletHarnessState();
    assert.equal(result.sendLog.filter((entry) => entry.kind === "approval").length, 1);
    assert.equal(result.sendLog.filter((entry) => entry.kind === "protocol").length, 1);
    assert(result.records.every((record) => record.status === "CONFIRMED"));
    return { product, path, ...result };
  };

  const juniorPath = await executeMarketProduct({ path: "/junior", product: "junior" });
  const seniorPath = await executeMarketProduct({ path: "/senior", product: "senior" });

  await resetWalletHarness("/keepers/advanced");
  await waitFor(client, `document.querySelector('[data-keeper="senior"] [data-action="keeper-open"]')`);
  await client.evaluate(`document.querySelector('[data-keeper="senior"] [data-action="keeper-open"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("Max")`);
  await client.evaluate(`[...document.querySelectorAll('[data-action="keeper-percent"]')].find((node) => node.innerText === "Max").click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("4.376288 USDC")`);
  await client.evaluate(`document.querySelector('[data-action="keeper-review"]').click()`);
  await waitFor(client, `document.querySelector('[data-action="keeper-confirm"]')`);
  await client.evaluate(`document.querySelector('[data-action="keeper-confirm"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="keeper-withdraw-modal"]')?.innerText.includes("CONFIRMED")`);
  await waitFor(client, `document.querySelector('.app-shell')?.dataset.transactionLocked === "false"`);
  const usdPathState = await walletHarnessState();
  assert.equal(usdPathState.sendLog.filter((entry) => entry.kind === "approval").length, 0);
  assert.equal(usdPathState.sendLog.filter((entry) => entry.kind === "protocol").length, 1);
  assert(usdPathState.records.every((record) => record.status === "CONFIRMED"));
  const usdPath = { product: "usd", path: "/keepers/advanced", ...usdPathState };
  const productRecoveryMatrix = { junior: juniorPath, senior: seniorPath, usd: usdPath };

  await resetWalletHarness("/junior");
  await prepareMarketTrade();
  await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-protocol-prepare-failure", "1")`);
  await client.evaluate(`document.querySelector('[data-action="confirm-transaction"]').click()`);
  await waitFor(
    client,
    `document.querySelector('[data-testid="transaction-review"] .transaction-review-head span')?.innerText === "FAILED"`
  );
  const approvalRestartBeforeReload = await walletHarnessState();
  assert.equal(approvalRestartBeforeReload.sendLog.filter((entry) => entry.kind === "approval").length, 1);
  assert.equal(approvalRestartBeforeReload.sendLog.filter((entry) => entry.kind === "protocol").length, 0);
  assert.deepEqual(approvalRestartBeforeReload.records.map((record) => record.status), ["CONFIRMED"]);

  await client.send("Page.reload", { ignoreCache: true });
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "CONFIRMED"`);
  await prepareMarketTrade();
  await confirmMarketTrade();
  const approvalRestartAfterReload = await walletHarnessState();
  assert.equal(approvalRestartAfterReload.sendLog.filter((entry) => entry.kind === "approval").length, 1);
  assert.equal(approvalRestartAfterReload.sendLog.filter((entry) => entry.kind === "protocol").length, 1);
  assert.equal(approvalRestartAfterReload.locked, "false");
  const approvalRestartRecovery = {
    beforeReload: approvalRestartBeforeReload,
    afterReload: approvalRestartAfterReload,
    duplicateApprovals: approvalRestartAfterReload.sendLog.filter((entry) => entry.kind === "approval").length - 1
  };

  const executeVaultRestart = async ({ failurePoint }) => {
    await resetWalletHarness("/junior");
    await prepareMarketTrade("vault");
    if (failurePoint === "second-approval") {
      await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-approval-prepare-failure-token", ${JSON.stringify(contracts.perpJr)})`);
    } else {
      await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-protocol-prepare-failure", "1")`);
    }
    await client.evaluate(`document.querySelector('[data-action="confirm-transaction"]').click()`);
    await waitFor(
      client,
      `document.querySelector('[data-testid="transaction-review"] .transaction-review-head span')?.innerText === "FAILED"`
    );
    const beforeReload = await walletHarnessState();
    const expectedApprovalsBefore = failurePoint === "second-approval" ? 1 : 2;
    assert.equal(beforeReload.sendLog.filter((entry) => entry.kind === "approval").length, expectedApprovalsBefore);
    assert.equal(beforeReload.sendLog.filter((entry) => entry.kind === "protocol").length, 0);
    assert(beforeReload.records.every((record) => record.status === "CONFIRMED"));

    await client.send("Page.reload", { ignoreCache: true });
    await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
    await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "CONFIRMED"`);
    await prepareMarketTrade("vault");
    await confirmMarketTrade();
    const afterReload = await walletHarnessState();
    const approvals = afterReload.sendLog.filter((entry) => entry.kind === "approval");
    assert.equal(approvals.length, 2);
    assert.deepEqual(approvals.map((entry) => entry.to.toLowerCase()), [
      contracts.underlying.toLowerCase(),
      contracts.perpJr.toLowerCase()
    ]);
    assert.equal(afterReload.sendLog.filter((entry) => entry.kind === "protocol").length, 1);
    assert(afterReload.records.every((record) => record.status === "CONFIRMED"));
    return {
      failurePoint,
      beforeReload,
      afterReload,
      duplicateApprovals: approvals.length - 2
    };
  };

  const multiApprovalRestartRecovery = {
    afterFirstApproval: await executeVaultRestart({ failurePoint: "second-approval" }),
    afterBothApprovals: await executeVaultRestart({ failurePoint: "protocol" })
  };

  await resetWalletHarness("/junior");
  await prepareMarketTrade();
  await confirmMarketTrade();
  await client.evaluate(`(() => {
    const key = Object.keys(localStorage).find((item) => item.startsWith("factor-cleanroom:transaction-journal:v1:8453:") && item.endsWith(":" + ${JSON.stringify(account)}.toLowerCase()));
    const journal = JSON.parse(localStorage.getItem(key));
    const protocol = journal.records.find((record) => record.kind === "protocol");
    Object.assign(protocol, {
      status: "PENDING", resumeStatus: null, confirmations: 0, finalized: false,
      receipt: null, error: null, updatedAt: Date.now()
    });
    localStorage.setItem(key, JSON.stringify(journal));
    localStorage.setItem("factor-cleanroom:test-wallet-mode", "pending");
  })()`);
  await client.send("Page.reload", { ignoreCache: true });
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "PENDING"`);
  const sendCountBeforeBindingSwitches = await client.evaluate(`JSON.parse(localStorage.getItem("factor-cleanroom:test-wallet-send-log") || "[]").length`);
  const bindingObservation = async () => await client.evaluate(`(() => ({
    wallet: document.querySelector('[data-testid="wallet-button"]')?.innerText || "",
    recoveryStatus: document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status || null,
    locked: document.querySelector('.app-shell')?.dataset.transactionLocked || null,
    sendCount: JSON.parse(localStorage.getItem("factor-cleanroom:test-wallet-send-log") || "[]").length
  }))()`);
  const basePrimary = await bindingObservation();
  assert.equal(basePrimary.recoveryStatus, "PENDING");
  assert.equal(basePrimary.locked, "true");

  await client.evaluate(`window.__walletSetAccount(${JSON.stringify(alternateAccount)})`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0064")`);
  await waitFor(client, `document.querySelector('.app-shell')?.dataset.transactionLocked === "false"`);
  const alternate = await bindingObservation();
  assert.equal(alternate.recoveryStatus, null);
  assert.equal(alternate.locked, "false");

  await client.evaluate(`window.__walletSetAccount(${JSON.stringify(account)})`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "PENDING"`);
  const restoredAccount = await bindingObservation();
  assert.equal(restoredAccount.locked, "true");

  await client.evaluate(`window.__walletSetChain("0x1")`);
  await waitFor(client, `document.querySelector('[data-testid="submit-button"]')?.innerText === "SWITCH TO BASE"`);
  await waitFor(client, `document.querySelector('.app-shell')?.dataset.transactionLocked === "false"`);
  const wrongChain = await bindingObservation();
  assert.equal(wrongChain.recoveryStatus, null);
  assert.equal(wrongChain.locked, "false");

  await client.evaluate(`window.__walletSetChain("0x2105")`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "PENDING"`);
  const restoredChain = await bindingObservation();
  assert.equal(restoredChain.locked, "true");

  await client.evaluate(`window.__walletSetAccount(null)`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText === "CONNECT"`);
  await waitFor(client, `document.querySelector('.app-shell')?.dataset.transactionLocked === "false"`);
  const disconnected = await bindingObservation();
  assert.equal(disconnected.recoveryStatus, null);
  assert.equal(disconnected.locked, "false");

  await client.evaluate(`window.__walletSetAccount(${JSON.stringify(account)})`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "PENDING"`);
  const reconnected = await bindingObservation();
  assert.equal(reconnected.locked, "true");
  assert.equal(reconnected.sendCount, sendCountBeforeBindingSwitches);
  const journalBindingIsolation = {
    primaryAccount: account,
    alternateAccount,
    basePrimary,
    alternate,
    restoredAccount,
    wrongChain,
    restoredChain,
    disconnected,
    reconnected,
    sendDelta: reconnected.sendCount - sendCountBeforeBindingSwitches
  };

  await resetWalletHarness("/junior");
  await prepareMarketTrade();
  await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-reject-next-send", "1")`);
  await client.evaluate(`document.querySelector('[data-action="confirm-transaction"]').click()`);
  await waitFor(
    client,
    `document.querySelector('[data-testid="transaction-review"] .transaction-review-head span')?.innerText === "FAILED"`
  );
  const rejected = await walletHarnessState();
  const rejectedUi = await client.evaluate(`(() => ({
    text: document.querySelector('[data-testid="transaction-review"]')?.innerText || "",
    submitDisabled: Boolean(document.querySelector('[data-testid="submit-button"]')?.disabled),
    locked: document.querySelector('.app-shell')?.dataset.transactionLocked || null
  }))()`);
  assert.equal(rejected.sendLog.length, 0);
  assert.equal(rejected.records.length, 0);
  assert.equal(rejectedUi.locked, "false");
  assert.equal(rejectedUi.submitDisabled, false);
  await client.evaluate(`document.querySelector('[data-testid="submit-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-action="confirm-transaction"]')`);
  await confirmMarketTrade();
  const afterRejectedRetry = await walletHarnessState();
  assert.deepEqual(afterRejectedRetry.sendLog.map((entry) => entry.kind), ["approval", "protocol"]);
  assert(afterRejectedRetry.records.every((record) => record.status === "CONFIRMED"));
  const walletRejectionRecovery = { rejected, rejectedUi, afterRetry: afterRejectedRetry };

  const walletFaultState = async () => await client.evaluate(`(() => {
    const journalKeys = Object.keys(localStorage).filter((key) => key.startsWith("factor-cleanroom:transaction-journal:v1:"));
    const records = journalKeys.flatMap((key) => JSON.parse(localStorage.getItem(key) || "{}").records || []);
    return {
      wallet: document.querySelector('[data-testid="wallet-button"]')?.innerText || "",
      error: document.querySelector('[data-testid="wallet-error-banner"]')?.innerText || null,
      recoveryStatus: document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status || null,
      locked: document.querySelector('.app-shell')?.dataset.transactionLocked || null,
      sendLog: JSON.parse(localStorage.getItem("factor-cleanroom:test-wallet-send-log") || "[]"),
      recordCount: records.length,
      methods: window.__walletCalls.map((entry) => entry.method)
    };
  })()`);

  await resetWalletHarness("/junior", { accountValue: null });
  await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-connect-failure", "reject")`);
  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-error-banner"]')?.innerText.includes("Wallet request rejected by user")`);
  const connectRejected = await walletFaultState();
  assert.equal(connectRejected.wallet, "CONNECT");
  assert.equal(connectRejected.locked, "false");
  assert.equal(connectRejected.sendLog.length, 0);
  assert.equal(connectRejected.recordCount, 0);
  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
  const connectRecovered = await walletFaultState();
  assert.equal(connectRecovered.error, null);
  assert.equal(connectRecovered.sendLog.length, 0);
  assert.equal(connectRecovered.recordCount, 0);
  const connectionRequestRecovery = { rejected: connectRejected, recovered: connectRecovered };

  await resetWalletHarness("/junior", { chainValue: "0x1" });
  await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-switch-failure", "reject")`);
  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-error-banner"]')?.innerText.includes("Wallet request rejected by user")`);
  const switchRejected = await walletFaultState();
  assert.equal(switchRejected.wallet, "SWITCH TO BASE");
  assert.equal(switchRejected.sendLog.length, 0);
  assert.equal(switchRejected.recordCount, 0);
  await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-switch-failure", "rpc")`);
  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-error-banner"]')?.innerText.includes("Injected chain switch RPC failure")`);
  const switchRpcFailure = await walletFaultState();
  assert.equal(switchRpcFailure.wallet, "SWITCH TO BASE");
  assert.equal(switchRpcFailure.sendLog.length, 0);
  assert.equal(switchRpcFailure.recordCount, 0);
  await client.evaluate(`localStorage.setItem("factor-cleanroom:test-wallet-switch-failure", "unknown-chain")`);
  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0x0000")`);
  const switchRecovered = await walletFaultState();
  assert.equal(switchRecovered.error, null);
  assert.equal(switchRecovered.sendLog.length, 0);
  assert.equal(switchRecovered.recordCount, 0);
  assert(switchRecovered.methods.includes("wallet_switchEthereumChain"));
  assert(switchRecovered.methods.includes("wallet_addEthereumChain"));
  const networkSwitchRecovery = { rejected: switchRejected, rpcFailure: switchRpcFailure, recoveredViaAddChain: switchRecovered };

  await resetWalletHarness("/junior");
  await prepareMarketTrade();
  await confirmMarketTrade();
  await client.evaluate(`(() => {
    const key = Object.keys(localStorage).find((item) => item.startsWith("factor-cleanroom:transaction-journal:v1:8453:") && item.endsWith(":" + ${JSON.stringify(account)}.toLowerCase()));
    const journal = JSON.parse(localStorage.getItem(key));
    const protocol = journal.records.find((record) => record.kind === "protocol");
    Object.assign(protocol, {
      status: "PENDING", resumeStatus: null, confirmations: 0, finalized: false,
      receipt: null, error: null, updatedAt: Date.now()
    });
    localStorage.setItem(key, JSON.stringify(journal));
    localStorage.setItem("factor-cleanroom:test-wallet-mode", "pending");
  })()`);
  await client.send("Page.reload", { ignoreCache: true });
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "PENDING"`);
  const transportBefore = await walletFaultState();
  await client.evaluate(`window.__walletMessage({ type: "eth_subscription", data: { subscription: "0x1", result: "0x2" } })`);
  await delay(100);
  const afterMessage = await walletFaultState();
  assert.equal(afterMessage.recoveryStatus, transportBefore.recoveryStatus);
  assert.equal(afterMessage.locked, transportBefore.locked);
  assert.equal(afterMessage.sendLog.length, transportBefore.sendLog.length);
  assert.equal(afterMessage.recordCount, transportBefore.recordCount);
  await client.evaluate(`window.__walletDisconnect()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText === "CONNECT"`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-error-banner"]')?.innerText.includes("Provider transport disconnected")`);
  const disconnectedTransport = await walletFaultState();
  assert.equal(disconnectedTransport.recoveryStatus, null);
  assert.equal(disconnectedTransport.locked, "false");
  assert.equal(disconnectedTransport.recordCount, transportBefore.recordCount);
  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-error-banner"]')?.innerText.includes("Provider transport disconnected")`);
  const offlineRetry = await walletFaultState();
  assert.equal(offlineRetry.sendLog.length, transportBefore.sendLog.length);
  assert.equal(offlineRetry.recordCount, transportBefore.recordCount);
  await client.evaluate(`window.__walletReconnect()`);
  await waitFor(client, `document.querySelector('[data-testid="transaction-recovery-banner"]')?.dataset.status === "PENDING"`);
  const reconnectedTransport = await walletFaultState();
  assert.equal(reconnectedTransport.error, null);
  assert.equal(reconnectedTransport.locked, "true");
  assert.equal(reconnectedTransport.sendLog.length, transportBefore.sendLog.length);
  assert.equal(reconnectedTransport.recordCount, transportBefore.recordCount);
  const providerTransportRecovery = {
    before: transportBefore,
    afterMessage,
    disconnected: disconnectedTransport,
    offlineRetry,
    reconnected: reconnectedTransport,
    sendDelta: reconnectedTransport.sendLog.length - transportBefore.sendLog.length
  };

  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(resolve(dirname(reportPath), "production-wallet-desktop.png"), desktopImage);
  await writeFile(resolve(dirname(reportPath), "production-wallet-narrow.png"), narrowImage);
  await writeFile(resolve(dirname(reportPath), "production-wallet-portfolio-desktop.png"), portfolioDesktopImage);
  await writeFile(resolve(dirname(reportPath), "production-wallet-portfolio-narrow.png"), portfolioNarrowImage);
  await writeFile(reportPath, `${JSON.stringify({
    schemaVersion: 1,
    classification: "SYNTHETIC-LOCAL/PRODUCTION-UI",
    browser: version.Browser,
    account,
    observation,
    duplicateSubmitProtection: {
      confirmClicks: 2,
      expectedWalletTransactions: 2,
      actualWalletTransactions: observation.sendCount,
      duplicateWalletTransactions: observation.sendCount - 2
    },
    journalBeforeReload,
    journalAfterReload,
    recoveryStates,
    approvalRestartRecovery,
    multiApprovalRestartRecovery,
    journalBindingIsolation,
    walletRejectionRecovery,
    connectionRequestRecovery,
    networkSwitchRecovery,
    providerTransportRecovery,
    productRecoveryMatrix,
    narrowOverflow,
    portfolioObservation,
    portfolioNarrowOverflow,
    fixedTermObservation,
    juniorKeeperObservation,
    seniorKeeperObservation,
    perpRedeemObservation,
    historyObservation,
    screenshots: {
      desktop: { file: "production-wallet-desktop.png", sha256: sha256(desktopImage) },
      narrow: { file: "production-wallet-narrow.png", sha256: sha256(narrowImage) },
      portfolioDesktop: { file: "production-wallet-portfolio-desktop.png", sha256: sha256(portfolioDesktopImage) },
      portfolioNarrow: { file: "production-wallet-portfolio-narrow.png", sha256: sha256(portfolioNarrowImage) }
    }
  }, null, 2)}\n`);
  client.close();
  console.log("production wallet regression: quote, review, approval, submission and confirmation passed");
} finally {
  const serverClosed = new Promise((resolveClose) => server.close(resolveClose));
  server.closeAllConnections();
  if (chrome.exitCode === null) {
    const exited = new Promise((resolveExit) => chrome.once("exit", resolveExit));
    chrome.kill("SIGTERM");
    await Promise.race([exited, delay(2_000)]);
    if (chrome.exitCode === null) {
      chrome.kill("SIGKILL");
      await new Promise((resolveExit) => chrome.once("exit", resolveExit));
    }
  }
  await serverClosed;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rm(temporary, { recursive: true, force: true });
      break;
    } catch (error) {
      if (attempt === 2) throw error;
      await delay(100);
    }
  }
}
