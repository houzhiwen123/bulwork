import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const reportPath = resolve(frontendRoot, "fixtures/local-walletconnect-browser.json");
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "factor-walletconnect-browser-"));
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const account = "0x0000000000000000000000000000000000000063";
const alternateAccount = "0x0000000000000000000000000000000000000064";
const address = (value) => `0x${BigInt(value).toString(16).padStart(40, "0")}`;
const contracts = {
  controller: address(1), underlying: address(2), perpSr: address(3), perpJr: address(4),
  srVault: address(5), jrVault: address(6), underlyingRouter: address(7), usd: address(8),
  usdVault: address(9), manager: address(10)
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
    await delay(40);
  }
  const diagnostic = await client.evaluate(`({
    body: document.body?.innerText?.slice(0, 1200) || "",
    mock: window.__walletConnectMock || null
  })`);
  throw new Error(`timed out: ${expression}\n${JSON.stringify(diagnostic)}`);
}

const fakeWalletConnectModule = `
const account = ${JSON.stringify(account)};
const listeners = new Map();
const mock = window.__walletConnectMock = window.__walletConnectMock || {
  moduleLoads: 0, attempts: 0, aborted: 0, disconnects: 0, requests: [], statuses: []
};
mock.moduleLoads += 1;
const emit = (event, value) => (listeners.get(event) || []).forEach((listener) => listener(value));
mock.emit = emit;
mock.disconnect = () => emit("disconnect", { message: "Synthetic WalletConnect disconnect" });
export async function createWalletConnectProvider({ projectId, metadata, onDisplayUri, onStatus, signal }) {
  if (projectId !== "browser-regression-project") throw new Error("unexpected project id");
  if (metadata?.url !== location.origin) throw new Error("unexpected metadata URL");
  mock.attempts += 1;
  const attempt = mock.attempts;
  const status = (value) => { mock.statuses.push(value.phase); onStatus?.(value); };
  status({ phase: "initializing" });
  await new Promise((resolvePairing, rejectPairing) => {
    const timer = setTimeout(resolvePairing, 220);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      mock.aborted += 1;
      rejectPairing(new Error("WalletConnect connection was cancelled"));
    }, { once: true });
    status({ phase: "pairing" });
    onDisplayUri?.({ uri: "wc:synthetic@2", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>' });
  });
  if (attempt === 1) throw new Error("first attempt should have been cancelled");
  status({ phase: "connected", account });
  return {
    async request({ method, params = [] }) {
      mock.requests.push({ method, params });
      if (method === "eth_chainId") return "0x2105";
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [account];
      if (method === "eth_getBalance") return "0x0";
      if (method === "eth_call") return "0x" + "0".repeat(64);
      throw new Error("unexpected WalletConnect method: " + method);
    },
    on(event, listener) {
      const values = listeners.get(event) || [];
      values.push(listener);
      listeners.set(event, values);
      return this;
    },
    removeListener(event, listener) {
      listeners.set(event, (listeners.get(event) || []).filter((value) => value !== listener));
      return this;
    },
    async disconnect() { mock.disconnects += 1; emit("disconnect", { message: "Disconnected" }); }
  };
}
`;

const serverPort = await freePort();
const debugPort = await freePort();
const mime = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" };
const server = createHttpServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, `http://${request.headers.host}`).pathname);
  const json = (status, body) => {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(body));
  };
  if (pathname === "/api/config") {
    json(200, {
      connected: true, transactionMode: "enabled", chainId: 8453, chainHex: "0x2105",
      explorerUrl: "https://basescan.org", contracts,
      products: { junior: { vault: contracts.jrVault, perp: contracts.perpJr }, senior: { vault: contracts.srVault, perp: contracts.perpSr }, usd: { vault: contracts.usdVault, perp: contracts.perpSr } },
      fixedTermBonds: [], decimals: { underlying: 8, usd: 6, perp: 8, notes: 18 },
      walletConnect: { enabled: true, configured: true, projectId: "browser-regression-project", status: "CONFIGURED", provider: "@walletconnect/universal-provider", version: "2.26.1", license: "WalletConnect Community License" }
    });
    return;
  }
  if (pathname === "/api/runtime") {
    json(503, { connected: false, reason: "SYNTHETIC_BROWSER_REGRESSION" });
    return;
  }
  if (pathname === "/api/history") {
    json(200, { connected: false, events: [], reason: "SYNTHETIC_BROWSER_REGRESSION" });
    return;
  }
  if (pathname === "/vendor/walletconnect-runtime.js") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    response.end(fakeWalletConnectModule);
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
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${serverPort}/`)}`, { method: "PUT" })).json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const listeners = new Map();
    window.__injectedRequests = [];
    window.ethereum = {
      async request(args) {
        window.__injectedRequests.push(args.method);
        if (args.method === "eth_accounts") return [];
        if (args.method === "eth_chainId") return "0x2105";
        if (args.method === "eth_requestAccounts") return [${JSON.stringify(alternateAccount)}];
        throw new Error("unexpected injected method: " + args.method);
      },
      on(event, listener) { const values = listeners.get(event) || []; values.push(listener); listeners.set(event, values); },
      removeListener(event, listener) { listeners.set(event, (listeners.get(event) || []).filter((value) => value !== listener)); }
    };
  })()` });
  await client.send("Page.reload", { ignoreCache: true });
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText === "CONNECT"`);
  assert.equal(await client.evaluate(`window.__walletConnectMock`), undefined, "WalletConnect runtime loaded before user action");

  await client.evaluate(`document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelectorAll('[data-action="wallet-select"]').length === 2`);
  assert.equal(await client.evaluate(`window.__walletConnectMock`), undefined, "WalletConnect runtime loaded while only choosing a connector");
  const choices = await client.evaluate(`[...document.querySelectorAll('[data-action="wallet-select"]')].map((button) => button.innerText)`);
  assert(choices.some((value) => value.includes("Browser wallet")));
  assert(choices.some((value) => value.includes("WalletConnect")));

  await client.evaluate(`document.querySelector('[data-action="wallet-select"][data-value="walletconnect"]').click()`);
  await waitFor(client, `document.querySelector('[data-testid="walletconnect-qr"] svg') !== null`);
  await client.evaluate(`document.querySelector('[data-action="wallet-cancel"]').click(); document.querySelector('[data-testid="wallet-button"]').click()`);
  await waitFor(client, `document.querySelectorAll('[data-action="wallet-select"]').length === 2`);
  await client.evaluate(`document.querySelector('[data-action="wallet-select"][data-value="walletconnect"]').click()`);
  await waitFor(client, `window.__walletConnectMock?.attempts === 2 && document.querySelector('[data-testid="walletconnect-qr"] svg') !== null`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0063")`);

  const connected = await client.evaluate(`({
    label: document.querySelector('[data-testid="wallet-button"]').innerText,
    mock: { ...window.__walletConnectMock, emit: undefined, disconnect: undefined },
    injectedRequests: window.__injectedRequests
  })`);
  assert.equal(connected.mock.moduleLoads, 1);
  assert.equal(connected.mock.attempts, 2);
  assert.equal(connected.mock.aborted, 1);
  assert.equal(connected.mock.requests.some(({ method }) => method === "eth_sendTransaction"), false);

  await client.evaluate(`window.__walletConnectMock.emit("accountsChanged", [${JSON.stringify(alternateAccount)}])`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText.includes("0064")`);
  await client.evaluate(`window.__walletConnectMock.disconnect()`);
  await waitFor(client, `document.querySelector('[data-testid="wallet-button"]')?.innerText === "CONNECT"`);

  const observation = await client.evaluate(`({
    finalLabel: document.querySelector('[data-testid="wallet-button"]').innerText,
    error: document.querySelector('[data-testid="wallet-error-banner"]')?.innerText || null,
    modalOpen: Boolean(document.querySelector('[data-testid="wallet-connect-modal"]')),
    mock: { ...window.__walletConnectMock, emit: undefined, disconnect: undefined }
  })`);
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify({
    schemaVersion: 1,
    classification: "SYNTHETIC-LOCAL/WALLETCONNECT-BROWSER",
    browser: version.Browser,
    provider: "@walletconnect/universal-provider",
    version: "2.26.1",
    choices,
    beforeExplicitAction: { runtimeLoaded: false },
    cancelledPairing: { attempts: 1, aborts: 1 },
    connected,
    accountChange: { from: account, to: alternateAccount },
    observation,
    realRelayOrDevice: "NOT_RUN"
  }, null, 2)}\n`);
  client.close();
  console.log("WalletConnect browser regression: selection, QR, cancellation, connection, account event and disconnect passed");
} finally {
  await new Promise((resolveClose) => server.close(resolveClose));
  if (chrome.exitCode === null) {
    const exited = new Promise((resolveExit) => chrome.once("exit", resolveExit));
    chrome.kill("SIGTERM");
    await Promise.race([exited, delay(2_000)]);
    if (chrome.exitCode === null) {
      chrome.kill("SIGKILL");
      await new Promise((resolveExit) => chrome.once("exit", resolveExit));
    }
  }
  await rm(temporary, { recursive: true, force: true });
}
