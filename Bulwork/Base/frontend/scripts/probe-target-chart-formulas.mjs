import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const reportPath = resolve(frontendRoot, "fixtures/target-chart-formula-probes.json");
const targetUrl = "https://app.2factor.finance";
const apiRoot = "https://api.2factor.finance/2factor/base";
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-chart-formulas-"));
const children = [];
const DAY = 86_400;
const YEAR_DAYS = 365.25;
const fixedNow = 1_795_961_966;
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const clone = (value) => structuredClone(value);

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

function signedFundingPercent(event) {
  const sign = event.isPerpSrPayer ? -1 : 1;
  return sign * Number(event.rebalanceValue) / Number(event.perpSrReserveValue) * YEAR_DAYS * 100;
}

function fundingResponse(base, values) {
  const response = clone(base);
  const events = response.data.rebalanceEvents;
  for (let index = 0; index < 7; index++) {
    const event = events[events.length - 7 + index];
    const value = values[index];
    event.perpSrReserveValue = "100000000";
    event.rebalanceValue = String(value.amount);
    event.isPerpSrPayer = Boolean(value.payer);
  }
  return response;
}

function exposureResponse(baseEvents, baseTokens, values, timestamps = null) {
  const eventsResponse = clone(baseEvents);
  const events = eventsResponse.data.rebalanceEvents;
  for (let index = 0; index < 7; index++) {
    const event = events[events.length - 7 + index];
    event.perpJrVM = String(BigInt(values[index]) * 10n ** 18n);
    if (timestamps) event.blockTimestamp = String(timestamps[index]);
  }
  const tokensResponse = clone(baseTokens);
  tokensResponse.data.perpJr.volatilityMultiplier = String(BigInt(values.at(-1)) * 10n ** 18n);
  return { eventsResponse, tokensResponse };
}

function syntheticRangeResponse(base, ageSeconds, spike) {
  const template = clone(base.data.rebalanceEvents.at(-1));
  const make = (timestamp, vm, id) => ({
    ...clone(template),
    id: `cleanroom-range-${id}`,
    transactionHash: `0x${String(id).padStart(64, "0")}`,
    blockTimestamp: String(timestamp),
    perpJrVM: String(BigInt(vm) * 10n ** 18n)
  });
  return {
    data: {
      rebalanceEvents: [
        make(fixedNow - ageSeconds, spike ? 2 : 1, 1),
        make(fixedNow - DAY, 1, 2),
        make(fixedNow - 10, 1, 3)
      ].sort((left, right) => Number(left.blockTimestamp) - Number(right.blockTimestamp))
    }
  };
}

function extractMetrics(path, bodyText) {
  if (path === "/senior") {
    const match = bodyText.match(/APY\s+(-?[0-9.]+%)\s+7D ANNUALIZED YIELD\s+(-?[0-9.]+%)/);
    return match ? { current: match[1], sevenDay: match[2] } : null;
  }
  const match = bodyText.match(/CURRENT EXPOSURE\s+(-?[0-9.]+x)\s+7D EXPOSURE\s+(-?[0-9.]+x)/);
  return match ? { current: match[1], sevenDay: match[2] } : null;
}

let client;
let activeResponses = new Map();
let navigationNonce = 0;
try {
  const cachedEndpoints = ["bonds", "bonds-older", "perp-controller", "reserve-tranches/jr", "reserve-tranches/sr", "transactions/jr", "transactions/sr"];
  const [baseEvents, baseTokens, ...cachedPayloads] = await Promise.all([
    readPublic("rebalance-events"), readPublic("perp-tokens"),
    ...cachedEndpoints.map(readPublic)
  ]);
  const publicCache = new Map(cachedEndpoints.map((endpoint, index) => [endpoint, cachedPayloads[index]]));
  assert(baseEvents.data.rebalanceEvents.length >= 7);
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
  await client.send("Fetch.enable", { patterns: [
    { urlPattern: `${apiRoot}/*`, requestStage: "Request" }
  ] });
  client.on("Fetch.requestPaused", async ({ requestId, request }) => {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const endpoint = pathname.slice(new URL(`${apiRoot}/`).pathname.length);
      const payload = activeResponses.get(endpoint) || (endpoint === "rebalance-events" ? baseEvents : endpoint === "perp-tokens" ? baseTokens : publicCache.get(endpoint));
      if (!payload) {
        await client.send("Fetch.continueRequest", { requestId });
        return;
      }
      await client.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [
          { name: "content-type", value: "application/json; charset=utf-8" },
          { name: "access-control-allow-origin", value: "*" },
          { name: "cache-control", value: "no-store" }
        ],
        body: Buffer.from(JSON.stringify(payload)).toString("base64")
      });
    } catch {
      await client.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
    }
  });
  const fixedDateSource = `(() => {
    const NativeDate = Date;
    const fixed = ${fixedNow * 1000};
    class FixedDate extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [fixed])); }
      static now() { return fixed; }
    }
    FixedDate.parse = NativeDate.parse;
    FixedDate.UTC = NativeDate.UTC;
    globalThis.Date = FixedDate;
  })();`;
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: fixedDateSource });
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  async function load(path, responses, range = null) {
    activeResponses = new Map(Object.entries(responses));
    let bodyText = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      navigationNonce += 1;
      await client.send("Page.navigate", { url: `${targetUrl}${path}?cleanroom_probe=${navigationNonce}` });
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        bodyText = await client.evaluate("document.body?.innerText || ''");
        if (extractMetrics(path, bodyText)) break;
        await delay(100);
      }
      if (extractMetrics(path, bodyText)) break;
    }
    assert(extractMetrics(path, bodyText), `metrics missing for ${path}: ${bodyText.slice(0, 500)}`);
    await delay(800);
    if (range) {
      const clicked = await client.evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.innerText.trim() === ${JSON.stringify(range)});
        if (!button) return false;
        button.click();
        return true;
      })()`);
      assert.equal(clicked, true, `missing range ${range}`);
      await delay(800);
    }
    const dataUrl = await client.evaluate("document.querySelector('canvas')?.toDataURL('image/png') || null");
    const runtimeChartData = await client.evaluate(`(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return null;
      const fiberKey = Object.keys(canvas).find((key) => key.startsWith('__reactFiber$'));
      const levels = [];
      let fiber = fiberKey ? canvas[fiberKey] : null;
      for (let depth = 0; fiber && depth < 12; depth++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        const data = props?.data;
        if (!data || !Array.isArray(data.datasets)) continue;
        levels.push({
          depth,
          labels: Array.isArray(data.labels) ? data.labels.map((value) => typeof value === 'object' ? JSON.stringify(value) : String(value)).slice(0, 120) : null,
          datasets: data.datasets.map((dataset) => ({
            label: dataset.label || null,
            length: Array.isArray(dataset.data) ? dataset.data.length : null,
            data: Array.isArray(dataset.data) ? dataset.data.slice(0, 120).map((value) => {
              if (value && typeof value === 'object') return { x: value.x ?? null, y: value.y ?? null };
              return value;
            }) : null
          }))
        });
      }
      return { canvasOwnKeys: Object.getOwnPropertyNames(canvas).filter((key) => !key.startsWith('__react')).slice(0, 40), levels };
    })()`);
    return {
      metrics: extractMetrics(path, bodyText),
      canvasSha256: dataUrl ? sha256(dataUrl) : null,
      canvasBytes: dataUrl ? Buffer.byteLength(dataUrl) : 0,
      runtimeChartData
    };
  }

  const fundingCases = [
    { id: "all-seven-low", values: Array.from({ length: 7 }, () => ({ amount: 10_000, payer: false })) },
    { id: "latest-high-prior-low", values: [...Array.from({ length: 6 }, () => ({ amount: 5_476, payer: false })), { amount: 38_330, payer: false }] },
    { id: "all-seven-negative", values: Array.from({ length: 7 }, () => ({ amount: 13_689, payer: true })) }
  ];
  const fundingObservations = [];
  for (const probe of fundingCases) {
    const response = fundingResponse(baseEvents, probe.values);
    const lastSeven = response.data.rebalanceEvents.slice(-7);
    fundingObservations.push({
      id: probe.id,
      latestRawPercent: signedFundingPercent(lastSeven.at(-1)),
      sevenPointMeanRawPercent: lastSeven.map(signedFundingPercent).reduce((sum, value) => sum + value, 0) / 7,
      observed: await load("/senior", { "rebalance-events": response, "perp-tokens": baseTokens })
    });
    console.log(`funding probe ${probe.id}: ${fundingObservations.at(-1).observed.metrics.current}`);
  }

  const regularTimes = Array.from({ length: 7 }, (_, index) => fixedNow - (6 - index) * DAY);
  const irregularTimes = [fixedNow - 6 * DAY, fixedNow - 5.9 * DAY, fixedNow - 5.8 * DAY, fixedNow - 5.7 * DAY, fixedNow - 5.6 * DAY, fixedNow - DAY, fixedNow].map(Math.trunc);
  const exposureCases = [
    { id: "flat-one", values: [1, 1, 1, 1, 1, 1, 1], timestamps: regularTimes },
    { id: "latest-spike", values: [1, 1, 1, 1, 1, 1, 7], timestamps: regularTimes },
    { id: "arithmetic-sequence-regular", values: [1, 2, 3, 4, 5, 6, 7], timestamps: regularTimes },
    { id: "arithmetic-sequence-irregular", values: [1, 2, 3, 4, 5, 6, 7], timestamps: irregularTimes },
    { id: "exact-seven-day-boundary", values: [7, 1, 1, 1, 1, 1, 1], timestamps: [fixedNow - 7 * DAY, ...regularTimes.slice(1)] }
  ];
  const exposureObservations = [];
  for (const probe of exposureCases) {
    const { eventsResponse, tokensResponse } = exposureResponse(baseEvents, baseTokens, probe.values, probe.timestamps);
    exposureObservations.push({
      id: probe.id,
      values: probe.values,
      timestamps: probe.timestamps.map(String),
      arithmeticMean: probe.values.reduce((sum, value) => sum + value, 0) / probe.values.length,
      latest: probe.values.at(-1),
      observed: await load("/junior", { "rebalance-events": eventsResponse, "perp-tokens": tokensResponse })
    });
    console.log(`exposure probe ${probe.id}: ${exposureObservations.at(-1).observed.metrics.current}/${exposureObservations.at(-1).observed.metrics.sevenDay}`);
  }

  const boundaryDefinitions = [
    { range: "1M", candidates: [{ label: "30d", seconds: 30 * DAY }, { label: "31d-calendar", seconds: 31 * DAY }] },
    { range: "3M", candidates: [{ label: "90d", seconds: 90 * DAY }, { label: "92d-calendar", seconds: 92 * DAY }] },
    { range: "6M", candidates: [{ label: "180d", seconds: 180 * DAY }, { label: "184d-calendar", seconds: 184 * DAY }] },
    { range: "1Y", candidates: [{ label: "365d-calendar", seconds: 365 * DAY }] },
    { range: "ALL", candidates: [{ label: "1000d-sentinel", seconds: 1000 * DAY }] }
  ];
  const rangeObservations = [];
  const neutralTokens = clone(baseTokens);
  neutralTokens.data.perpJr.volatilityMultiplier = "1000000000000000000";
  for (const definition of boundaryDefinitions) {
    for (const candidate of definition.candidates) {
      for (const delta of [-1, 0, 1]) {
        const ageSeconds = candidate.seconds + delta;
        const flat = await load("/junior", {
          "rebalance-events": syntheticRangeResponse(baseEvents, ageSeconds, false), "perp-tokens": neutralTokens
        }, definition.range);
        const spike = await load("/junior", {
          "rebalance-events": syntheticRangeResponse(baseEvents, ageSeconds, true), "perp-tokens": neutralTokens
        }, definition.range);
        rangeObservations.push({
          range: definition.range,
          candidate: candidate.label,
          deltaSeconds: delta,
          ageSeconds,
          included: flat.canvasSha256 !== spike.canvasSha256,
          flatCanvasSha256: flat.canvasSha256,
          spikeCanvasSha256: spike.canvasSha256,
          flatRuntimeChartData: flat.runtimeChartData,
          spikeRuntimeChartData: spike.runtimeChartData
        });
        console.log(`range probe ${definition.range} ${candidate.label} ${delta}: ${rangeObservations.at(-1).included}`);
      }
    }
  }

  const report = {
    schemaVersion: 1,
    classification: "TARGET-BLACK-BOX/SYNTHETIC-PUBLIC-API-RESPONSES/NO-SOURCE/NO-WALLET",
    observedAt: new Date().toISOString(),
    browser: version.Browser,
    fixedNow: String(fixedNow),
    sourceEventCount: baseEvents.data.rebalanceEvents.length,
    constraints: {
      targetSourceRead: false,
      targetBundleRead: false,
      walletUsed: false,
      signatureRequested: false,
      transactionBroadcast: false,
      serverStateMutation: false,
      responsesModifiedOnlyInsideLocalBrowser: true
    },
    fundingObservations,
    exposureObservations,
    rangeObservations
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target chart formula probes: ${fundingObservations.length} funding, ${exposureObservations.length} exposure, ${rangeObservations.length} boundaries`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
