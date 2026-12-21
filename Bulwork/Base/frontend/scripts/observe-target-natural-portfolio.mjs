import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const targetUrl = "https://app.2factor.finance";
const publicRpcUrl = "https://api.2factor.finance/rpc/base";
const targetUnderlyingOracle = "0x636af09c85a5b6c939a2bda70f7f2f5ac3d1682a";
const getValidPriceSelector = "0x27c17194";
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const reportPath = resolve(frontendRoot, "fixtures/target-natural-portfolio-observations.json");
const screenshotRoot = resolve(frontendRoot, "fixtures/target-natural-portfolio");
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-natural-portfolio-"));
const accounts = [
  { id: "perp-holder", address: "0x5A42a1667D2e9656e364385fB1B982faD805cdCa" },
  { id: "tranche-holder", address: "0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b" }
];
const children = [];
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

async function readPublicSnapshot() {
  const apiRoot = "https://api.2factor.finance/2factor/base";
  const read = async (endpoint) => {
    const response = await fetch(`${apiRoot}/${endpoint}`, { headers: { accept: "application/json" } });
    assert.equal(response.ok, true, `HTTP ${response.status} from ${endpoint}`);
    return await response.json();
  };
  const [tokens, bonds] = await Promise.all([read("perp-tokens"), read("bonds")]);
  return {
    observedAt: new Date().toISOString(),
    tokens: tokens.data,
    bonds: (bonds.data?.bonds || []).map((bond) => ({
      id: bond.id,
      maturityDate: bond.maturityDate,
      isMature: bond.isMature,
      openPrice: bond.openPrice,
      closePrice: bond.closePrice,
      srTrancheRatio: bond.srTrancheRatio,
      srClaim: bond.srClaim,
      jrClaim: bond.jrClaim,
      srSupply: bond.srSupply,
      jrSupply: bond.jrSupply,
      underlyingBalance: bond.underlyingBalance,
      seniorTranche: bond.seniorTranche,
      juniorTranche: bond.juniorTranche
    }))
  };
}

async function readPublicOracleSnapshot() {
  const rpc = async (method, params) => {
    const response = await fetch(publicRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    assert.equal(response.ok, true, `HTTP ${response.status} from public Base RPC`);
    const payload = await response.json();
    assert.equal(payload.error, undefined, payload.error?.message || "public Base RPC error");
    return payload.result;
  };
  const [blockNumber, priceHex] = await Promise.all([
    rpc("eth_blockNumber", []),
    rpc("eth_call", [{ to: targetUnderlyingOracle, data: getValidPriceSelector }, "latest"])
  ]);
  return {
    observedAt: new Date().toISOString(),
    blockNumber: BigInt(blockNumber).toString(),
    oracle: targetUnderlyingOracle,
    selector: getValidPriceSelector,
    priceWad: BigInt(priceHex).toString()
  };
}

async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolvePort(address.port));
    });
  });
}

async function waitForJson(url, predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) {
        const value = await response.json();
        if (!predicate || predicate(value)) return value;
      }
    } catch {}
    await delay(100);
  }
  throw new Error(`timed out waiting for ${url}`);
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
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

  close() {
    this.socket?.close();
  }
}

function providerSource(initialAccount) {
  return `(() => {
    let account = ${JSON.stringify(initialAccount)};
    const listeners = new Map();
    const calls = [];
    const blocked = new Set(['eth_sendTransaction','eth_signTransaction','eth_sign','personal_sign','eth_signTypedData','eth_signTypedData_v3','eth_signTypedData_v4','wallet_addEthereumChain','wallet_requestPermissions']);
    const emit = (event, value) => { for (const listener of listeners.get(event) || []) listener(value); };
    const rpc = async (method, params) => {
      const response = await fetch('https://api.2factor.finance/rpc/base', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] })
      });
      const payload = await response.json();
      if (payload.error) throw Object.assign(new Error(payload.error.message || 'read-only RPC error'), payload.error);
      return payload.result;
    };
    const provider = {
      isMetaMask: true,
      isConnected: () => true,
      request: async ({ method, params }) => {
        calls.push({ method, parameterCount: Array.isArray(params) ? params.length : 0 });
        if (blocked.has(method) || /send|sign/i.test(method)) throw Object.assign(new Error('read-only provider refuses signatures and transactions'), { code: 4001 });
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'eth_chainId') return '0x2105';
        if (method === 'net_version') return '8453';
        if (method === 'wallet_switchEthereumChain') return null;
        if (method === 'wallet_getCapabilities') return {};
        return rpc(method, params);
      },
      on: (event, listener) => { const values = listeners.get(event) || []; values.push(listener); listeners.set(event, values); },
      removeListener: (event, listener) => listeners.set(event, (listeners.get(event) || []).filter((value) => value !== listener))
    };
    Object.defineProperty(window, 'ethereum', { configurable: false, enumerable: true, value: provider });
    Object.defineProperty(window, '__twoFactorNaturalCalls', { value: calls });
    Object.defineProperty(window, '__setTwoFactorNaturalAccount', { value: (next) => { account = next; emit('accountsChanged', [next]); } });
    const detail = { info: {
      uuid: '00000000-0000-4000-8000-000000000002', name: 'Natural Holder Read-Only',
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="%236b5cff"/></svg>',
      rdns: 'finance.cleanroom.naturalholder'
    }, provider };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', announce);
    queueMicrotask(announce);
    window.dispatchEvent(new Event('ethereum#initialized'));
  })();`;
}

function observationExpression() {
  return `(() => {
    const text = (node) => node?.innerText?.trim() || '';
    return {
      path: location.pathname,
      bodyText: document.body.innerText.slice(0, 24000),
      tables: [...document.querySelectorAll('table')].map((table) => [...table.querySelectorAll('tr')].map((row) => [...row.querySelectorAll('th,td')].map(text))),
      cards: [...document.querySelectorAll('section,article')].map((node) => text(node)).filter(Boolean).slice(0, 80),
      labels: [...document.querySelectorAll('button,a,h1,h2,h3,h4,th')].map(text).filter(Boolean).slice(0, 200)
    };
  })()`;
}

async function waitForPortfolio(client, address, timeoutMs = 30_000) {
  const suffix = address.slice(-4).toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await client.evaluate(`({ path: location.pathname, text: document.body.innerText, ready: document.readyState })`);
    if (state.ready === "complete" && state.path === "/portfolio" && state.text.toLowerCase().includes(suffix) && !state.text.includes("Loading...")) return;
    await delay(250);
  }
  throw new Error(`timed out waiting for portfolio account ${address}`);
}

let client;
try {
  const [publicBefore, publicOracleBefore] = await Promise.all([readPublicSnapshot(), readPublicOracleSnapshot()]);
  const debuggingPort = await freePort();
  const chrome = spawn(chromePath, [
    "--headless=new", "--disable-default-apps", "--disable-extensions", "--disable-gpu", "--disable-sync",
    "--hide-scrollbars", "--metrics-recording-only", "--mute-audio", "--no-first-run", "--remote-allow-origins=*",
    `--remote-debugging-port=${debuggingPort}`, `--user-data-dir=${resolve(temporary, "chrome-profile")}`, "about:blank"
  ], { stdio: "ignore" });
  children.push(chrome);
  const version = await waitForJson(`http://127.0.0.1:${debuggingPort}/json/version`, (value) => Boolean(value.Browser));
  const targetResponse = await fetch(`http://127.0.0.1:${debuggingPort}/json/new?about:blank`, { method: "PUT" });
  const target = await targetResponse.json();
  client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: providerSource(accounts[0].address) });
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await client.send("Page.navigate", { url: `${targetUrl}/portfolio` });
  const loadedDeadline = Date.now() + 30_000;
  while (Date.now() < loadedDeadline) {
    const loaded = await client.evaluate(`document.readyState === 'complete' && document.body.innerText.length > 10`);
    if (loaded) break;
    await delay(200);
  }
  const connect = await client.evaluate(`(async () => {
    const deep = (root, output = []) => { for (const node of root.querySelectorAll('*')) { output.push(node); if (node.shadowRoot) deep(node.shadowRoot, output); } return output; };
    const control = [...document.querySelectorAll('button,a,[role=button]')].find((node) => node.innerText.trim() === 'CONNECT');
    if (!control) return { connectFound: false, walletFound: false };
    control.click();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const node = deep(document).find((entry) => entry.innerText?.trim() === 'Natural Holder Read-Only');
    if (!node) return { connectFound: true, walletFound: false };
    (node.closest('button,[role=button],wui-list-wallet') || node).click();
    return { connectFound: true, walletFound: true };
  })()`);
  const alreadyConnected = await client.evaluate(`document.body.innerText.toLowerCase().includes(${JSON.stringify(accounts[0].address.slice(-4).toLowerCase())})`);
  if ((!connect.connectFound || !connect.walletFound) && !alreadyConnected) {
    const diagnostic = await client.evaluate(`({ text: document.body.innerText.slice(0, 1000), labels: [...document.querySelectorAll('button,a,[role=button]')].map((node) => node.innerText.trim()).filter(Boolean).slice(0, 80) })`);
    throw new Error(`natural read-only wallet connect failed: ${JSON.stringify({ connect, diagnostic })}`);
  }
  await mkdir(screenshotRoot, { recursive: true });
  const observations = [];
  for (const [index, account] of accounts.entries()) {
    if (index > 0) await client.evaluate(`globalThis.__setTwoFactorNaturalAccount(${JSON.stringify(account.address)})`);
    await waitForPortfolio(client, account.address);
    await delay(2500);
    const observation = await client.evaluate(observationExpression());
    const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const bytes = Buffer.from(screenshot.data, "base64");
    const screenshotName = `${account.id}.png`;
    await writeFile(resolve(screenshotRoot, screenshotName), bytes);
    observations.push({
      ...account,
      observation,
      screenshot: `target-natural-portfolio/${screenshotName}`,
      screenshotSha256: sha256(bytes)
    });
  }
  const providerCalls = await client.evaluate(`globalThis.__twoFactorNaturalCalls || []`);
  const [publicAfter, publicOracleAfter] = await Promise.all([readPublicSnapshot(), readPublicOracleSnapshot()]);
  const report = {
    schemaVersion: 1,
    classification: "TARGET-PUBLIC-LIVE/NATURAL-HOLDER/READ-ONLY/NO-SIGNATURE",
    observedAt: new Date().toISOString(),
    browser: version.Browser,
    constraints: {
      naturalPublicAddresses: true,
      privateKeyUsed: false,
      signatureRequested: false,
      transactionBroadcast: false,
      storageMutation: false,
      targetSourceRead: false,
      targetBundleRead: false
    },
    connect: { ...connect, alreadyConnected },
    observations,
    providerCalls,
    publicBefore,
    publicAfter,
    publicOracleBefore,
    publicOracleAfter
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target natural portfolio: ${observations.length} natural holders observed read-only`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
