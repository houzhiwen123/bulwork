import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const outputPath = resolve(frontendRoot, "fixtures/target-apy-rounding-probes.json");
const targetUrl = "https://app.2factor.finance/senior";
const apiUrl = "https://api.2factor.finance/2factor/base/perp-tokens";
const rpcUrl = "https://api.2factor.finance/rpc/base";
const feePolicy = "0x1E3DbDc2aDF4d5fDd1efDFB9FF05e4154D0c00E8";
const computeSelector = "0x99d6cbe2";
const targetSystemRatio = 2_847_475_019_000_000_000n;
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-apy-rounding-"));
const children = [];
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const cases = [
  { id: "positive-below-half", srReserveValue: 100_000_000n, jrReserveValue: 299_789_900n },
  { id: "positive-above-half", srReserveValue: 100_000_000n, jrReserveValue: 299_790_000n },
  { id: "negative-beyond-half", srReserveValue: 100_000_000n, jrReserveValue: 269_705_000n },
  { id: "negative-inside-half", srReserveValue: 100_000_000n, jrReserveValue: 269_706_000n },
  { id: "balanced-zero", srReserveValue: 100_000_000n, jrReserveValue: 284_747_502n },
  { id: "positive-whole-state", srReserveValue: 100_000_000n, jrReserveValue: 300_000_000n },
  { id: "negative-whole-state", srReserveValue: 100_000_000n, jrReserveValue: 270_000_000n }
];
const word = (value) => BigInt(value).toString(16).padStart(64, "0");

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
    this.listeners = new Map();
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else pending.resolve(message.result || {});
        return;
      }
      for (const listener of this.listeners.get(message.method) || []) listener(message.params || {});
    });
    await new Promise((resolveOpen, reject) => {
      this.socket.addEventListener("open", resolveOpen, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) || [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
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

async function targetFundingState(srReserveValue, jrReserveValue) {
  const data = `${computeSelector}${word(srReserveValue)}${word(jrReserveValue)}${word(targetSystemRatio)}`;
  const response = await fetch(rpcUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: feePolicy, data }, "latest"] })
  });
  const payload = await response.json();
  assert(!payload.error && typeof payload.result === "string", JSON.stringify(payload.error));
  return {
    amount: BigInt(`0x${payload.result.slice(2, 66)}`),
    isPerpSrPayer: BigInt(`0x${payload.result.slice(66, 130)}`) !== 0n
  };
}

let client;
let activeTokens;
try {
  const baseResponse = await fetch(apiUrl, { headers: { accept: "application/json" } });
  assert.equal(baseResponse.ok, true);
  const baseTokens = await baseResponse.json();
  for (const probe of cases) probe.target = await targetFundingState(probe.srReserveValue, probe.jrReserveValue);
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
  await client.send("Fetch.enable", { patterns: [{ urlPattern: `${apiUrl}*`, requestStage: "Request" }] });
  client.on("Fetch.requestPaused", async ({ requestId }) => {
    try {
      await client.send("Fetch.fulfillRequest", {
        requestId, responseCode: 200,
        responseHeaders: [{ name: "content-type", value: "application/json" }, { name: "access-control-allow-origin", value: "*" }, { name: "cache-control", value: "no-store" }],
        body: Buffer.from(JSON.stringify(activeTokens)).toString("base64")
      });
    } catch {
      await client.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
    }
  });
  const observations = [];
  for (const [index, probe] of cases.entries()) {
    activeTokens = structuredClone(baseTokens);
    activeTokens.data.perpSr.reserveValue = probe.srReserveValue.toString();
    activeTokens.data.perpJr.reserveValue = probe.jrReserveValue.toString();
    await client.send("Page.navigate", { url: `${targetUrl}?cleanroom_apy=${index}` });
    const deadline = Date.now() + 20_000;
    let observed = null;
    while (Date.now() < deadline) {
      const body = await client.evaluate(`document.body?.innerText || ''`);
      const match = body.match(/APY\s+(-?[0-9.]+%)\s+7D ANNUALIZED YIELD\s+(-?[0-9.]+%)/);
      if (match) {
        observed = { current: match[1], sevenDay: match[2] };
        break;
      }
      await delay(100);
    }
    assert(observed, `metrics missing for ${probe.id}`);
    const sign = probe.target.isPerpSrPayer ? -1 : 1;
    const rawPercent36525 = sign * Number(probe.target.amount) / Number(probe.srReserveValue) * 365.25 * 100;
    const rawPercent365 = sign * Number(probe.target.amount) / Number(probe.srReserveValue) * 365 * 100;
    const dailyRate = sign * Number(probe.target.amount) / Number(probe.srReserveValue);
    const compoundedPercent36525 = (Math.pow(1 + dailyRate, 365.25) - 1) * 100;
    const compoundedPercent365 = (Math.pow(1 + dailyRate, 365) - 1) * 100;
    const expected36525 = `${compoundedPercent36525.toFixed(2)}%`;
    assert.equal(observed.current, expected36525, `${probe.id} does not match 365.25-day daily compounding`);
    observations.push({
      id: probe.id,
      srReserveValue: probe.srReserveValue.toString(),
      jrReserveValue: probe.jrReserveValue.toString(),
      targetFundingAmount: probe.target.amount.toString(),
      targetIsPerpSrPayer: probe.target.isPerpSrPayer,
      rawPercent36525,
      rawPercent365,
      compoundedPercent36525,
      compoundedPercent365,
      compoundedFormatted36525: expected36525,
      compoundedFormatted365: `${compoundedPercent365.toFixed(2)}%`,
      mathRound36525: `${Math.round(rawPercent36525).toFixed(2)}%`,
      mathRound365: `${Math.round(rawPercent365).toFixed(2)}%`,
      observed
    });
    console.log(`${probe.id}: raw ${rawPercent36525.toFixed(9)}%, observed ${observed.current}`);
    await delay(700);
  }
  const report = {
    schemaVersion: 1,
    classification: "TARGET-BLACK-BOX/SYNTHETIC-PUBLIC-API-RESPONSES/READ-ONLY-FEEPOLICY/NO-SOURCE",
    observedAt: new Date().toISOString(),
    browser: version.Browser,
    targetSystemRatio: targetSystemRatio.toString(),
    constraints: { sourceRead: false, bundleRead: false, walletUsed: false, signatureRequested: false, transactionBroadcast: false, serverStateMutation: false, responsesModifiedOnlyInsideLocalBrowser: true },
    observations
  };
  await writeFile(outputPath, `${JSON.stringify(report, (_, value) => typeof value === "bigint" ? value.toString() : value, 2)}\n`);
  console.log(`target APY rounding probes: ${observations.length} states`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
