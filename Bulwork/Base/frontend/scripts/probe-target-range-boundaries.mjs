import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const scenario = process.env.RANGE_SCENARIO || "current";
const outputPath = resolve(frontendRoot, `fixtures/target-range-boundary-probes${scenario === "current" ? "" : `-${scenario}`}.json`);
const targetUrl = "https://app.2factor.finance";
const apiRoot = "https://api.2factor.finance/2factor/base";
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-range-boundary-"));
const children = [];
const chartAsOf = Number(process.env.CHART_AS_OF || 1_795_961_956);
const fixedNow = chartAsOf + 10;
const DAY = 86_400;
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const boundaries = [
  ["28d", 28 * DAY], ["30d", 30 * DAY], ["31d", 31 * DAY],
  ["90d", 90 * DAY], ["91d", 91 * DAY], ["92d", 92 * DAY],
  ["180d", 180 * DAY], ["181d", 181 * DAY], ["184d", 184 * DAY],
  ["365d", 365 * DAY], ["366d", 366 * DAY], ["1000d", 1000 * DAY]
];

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

async function readPublic(endpoint) {
  const response = await fetch(`${apiRoot}/${endpoint}`, { headers: { accept: "application/json" } });
  assert.equal(response.ok, true, `HTTP ${response.status} from ${endpoint}`);
  return await response.json();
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

function makeSyntheticHistory(base) {
  const template = structuredClone(base.data.rebalanceEvents.at(-1));
  const markers = [];
  let marker = 101;
  for (const [label, seconds] of boundaries) {
    for (const delta of [-1, 0, 1]) {
      markers.push({ label, seconds, delta, marker, timestamp: chartAsOf - seconds + delta });
      marker += 1;
    }
  }
  const events = markers.map((entry, index) => ({
    ...structuredClone(template),
    id: `cleanroom-boundary-${entry.marker}`,
    transactionHash: `0x${String(index + 1).padStart(64, "0")}`,
    blockTimestamp: String(entry.timestamp),
    perpJrVM: String(BigInt(entry.marker) * 10n ** 18n)
  }));
  events.push({
    ...structuredClone(template), id: "cleanroom-current", transactionHash: `0x${"f".repeat(64)}`,
    blockTimestamp: String(chartAsOf), perpJrVM: String(10n ** 18n)
  });
  return {
    response: { data: { rebalanceEvents: events.sort((left, right) => Number(left.blockTimestamp) - Number(right.blockTimestamp)) } },
    markers
  };
}

function chartRuntimeExpression() {
  return `(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return null;
    const fiberKey = Object.keys(canvas).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? canvas[fiberKey] : null;
    const levels = [];
    for (let depth = 0; fiber && depth < 16; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props) continue;
      const data = props.data;
      const options = props.options;
      if (!data && !options) continue;
      levels.push({
        depth,
        labels: Array.isArray(data?.labels) ? data.labels.map((value) => String(value)).slice(0, 200) : null,
        datasets: Array.isArray(data?.datasets) ? data.datasets.map((dataset) => ({
          label: dataset.label || null,
          data: Array.isArray(dataset.data) ? dataset.data.slice(0, 200).map((value) => value && typeof value === 'object' ? { x: value.x ?? null, y: value.y ?? null } : value) : null
        })) : null,
        xScale: options?.scales?.x ? { min: options.scales.x.min ?? null, max: options.scales.x.max ?? null, type: options.scales.x.type ?? null } : null
      });
    }
    return levels;
  })()`;
}

let client;
try {
  const [baseEvents, baseTokens] = await Promise.all([readPublic("rebalance-events"), readPublic("perp-tokens")]);
  const synthetic = makeSyntheticHistory(baseEvents);
  const neutralTokens = structuredClone(baseTokens);
  neutralTokens.data.perpJr.volatilityMultiplier = "1000000000000000000";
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
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const NativeDate = Date; const fixed = ${fixedNow * 1000}; class FixedDate extends NativeDate { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } } FixedDate.parse = NativeDate.parse; FixedDate.UTC = NativeDate.UTC; globalThis.Date = FixedDate; })();` });
  await client.send("Fetch.enable", { patterns: [
    { urlPattern: `${apiRoot}/rebalance-events*`, requestStage: "Request" },
    { urlPattern: `${apiRoot}/perp-tokens*`, requestStage: "Request" }
  ] });
  client.on("Fetch.requestPaused", async ({ requestId, request }) => {
    const payload = request.url.includes("rebalance-events") ? synthetic.response : neutralTokens;
    await client.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200,
      responseHeaders: [{ name: "content-type", value: "application/json" }, { name: "access-control-allow-origin", value: "*" }, { name: "cache-control", value: "no-store" }],
      body: Buffer.from(JSON.stringify(payload)).toString("base64")
    }).catch(() => client.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {}));
  });
  await client.send("Page.navigate", { url: `${targetUrl}/junior?cleanroom_range_matrix=1` });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const body = await client.evaluate(`document.body?.innerText || ''`);
    if (/CURRENT EXPOSURE\s+[0-9.]+x\s+7D EXPOSURE\s+[0-9.]+x/.test(body)) break;
    await delay(100);
  }
  const states = [];
  for (const range of ["1M", "3M", "6M", "1Y", "ALL"]) {
    const clicked = await client.evaluate(`(() => { const button = [...document.querySelectorAll('button')].find((node) => node.innerText.trim() === ${JSON.stringify(range)}); if (!button) return false; button.click(); return true; })()`);
    assert.equal(clicked, true, `missing range ${range}`);
    await delay(1000);
    states.push({ range, runtime: await client.evaluate(chartRuntimeExpression()) });
  }
  const report = {
    schemaVersion: 1,
    classification: "TARGET-BLACK-BOX/SINGLE-PAGE-RUNTIME-CHART-DATA/SYNTHETIC-PUBLIC-API-RESPONSE/NO-SOURCE",
    observedAt: new Date().toISOString(),
    browser: version.Browser,
    scenario,
    fixedNow: String(fixedNow),
    chartAsOf: String(chartAsOf),
    constraints: { sourceRead: false, bundleRead: false, walletUsed: false, signatureRequested: false, transactionBroadcast: false, serverStateMutation: false, responsesModifiedOnlyInsideLocalBrowser: true },
    markers: synthetic.markers.map((entry) => ({ ...entry, timestamp: String(entry.timestamp) })),
    states
  };
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target range boundary probes: ${states.length} ranges, ${synthetic.markers.length} unique markers, one page load`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
