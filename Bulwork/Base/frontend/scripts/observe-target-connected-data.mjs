import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const targetUrl = String(process.env.TARGET_FRONTEND_URL || "https://app.2factor.finance").replace(/\/$/, "");
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const reportPath = resolve(frontendRoot, "fixtures/target-connected-data-observations.json");
const screenshotRoot = resolve(frontendRoot, "fixtures/target-connected-data");
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-target-connected-data-"));
const children = [];
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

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

function sanitizeUrl(value) {
  const url = new URL(value);
  return `${url.origin}${url.pathname}${url.search ? "?<redacted>" : ""}`;
}

function requestSemantics(request) {
  if (!request.postData) return null;
  try {
    const payload = JSON.parse(request.postData);
    const entries = Array.isArray(payload) ? payload : [payload];
    return entries.map((entry) => {
      const ethCall = entry?.method === "eth_call" && entry?.params?.[0] && typeof entry.params[0] === "object"
        ? {
            id: entry.id ?? null,
            to: entry.params[0].to || null,
            selector: typeof entry.params[0].data === "string" ? entry.params[0].data.slice(0, 10) : null,
            calldataBytes: typeof entry.params[0].data === "string" ? Math.max(0, (entry.params[0].data.length - 2) / 2) : 0,
            blockTag: typeof entry.params[1] === "string" ? entry.params[1] : entry.params[1]?.blockHash || null
          }
        : null;
      return {
        jsonrpc: entry?.jsonrpc || null,
        method: entry?.method || null,
        operationName: entry?.operationName || null,
        queryName: typeof entry?.query === "string" ? entry.query.match(/(?:query|mutation)\s+([A-Za-z0-9_]+)/)?.[1] || null : null,
        parameterCount: Array.isArray(entry?.params) ? entry.params.length : entry?.variables ? Object.keys(entry.variables).length : 0,
        ethCall
      };
    });
  } catch {
    return [{ bodySha256: sha256(request.postData), bodyBytes: Buffer.byteLength(request.postData) }];
  }
}

function jsonShape(value, depth = 0) {
  if (depth >= 6) return Array.isArray(value) ? { type: "array", length: value.length } : typeof value;
  if (Array.isArray(value)) {
    return {
      type: "array",
      length: value.length,
      sample: value.slice(0, 3).map((entry) => jsonShape(entry, depth + 1))
    };
  }
  if (value && typeof value === "object") {
    return {
      type: "object",
      keys: Object.keys(value).sort(),
      fields: Object.fromEntries(Object.entries(value).slice(0, 24).map(([key, entry]) => [key, jsonShape(entry, depth + 1)]))
    };
  }
  return { type: value === null ? "null" : typeof value, value: typeof value === "string" && value.length > 120 ? `${value.slice(0, 120)}…` : value };
}

function publicProtocolData(url, value) {
  if (!url.startsWith("https://api.2factor.finance/2factor/base/")) return null;
  const endpoint = new URL(url).pathname.split("/").pop();
  if (endpoint === "perp-controller") return value?.data?.perpController || null;
  if (endpoint === "perp-tokens") return value?.data || null;
  if (endpoint === "rebalance-events") {
    return (value?.data?.rebalanceEvents || []).map((entry) => ({
      blockTimestamp: entry.blockTimestamp,
      subDR: entry.subDR,
      vmDR: entry.vmDR,
      perpJrVM: entry.perpJrVM,
      perpSrReserveValue: entry.perpSrReserveValue,
      perpJrReserveValue: entry.perpJrReserveValue,
      perpSrPrice: entry.perpSrPrice,
      perpJrPrice: entry.perpJrPrice,
      underlyingPrice: entry.underlyingPrice,
      rebalanceValue: entry.rebalanceValue,
      isPerpSrPayer: entry.isPerpSrPayer
    }));
  }
  if (endpoint === "bonds" || endpoint === "bonds-older") {
    return (value?.data?.bonds || []).map((entry) => ({
      maturityDate: entry.maturityDate,
      isMature: entry.isMature,
      openPrice: entry.openPrice,
      closePrice: entry.closePrice,
      srTrancheRatio: entry.srTrancheRatio,
      srClaim: entry.srClaim,
      jrClaim: entry.jrClaim,
      srSupply: entry.srSupply,
      jrSupply: entry.jrSupply,
      underlyingBalance: entry.underlyingBalance
    }));
  }
  return null;
}

function publicRpcResults(url, semantics, value) {
  if (new URL(url).pathname !== "/rpc/base" || !Array.isArray(semantics)) return null;
  const responses = new Map((Array.isArray(value) ? value : [value]).map((entry) => [String(entry?.id), entry]));
  return semantics.filter((entry) => entry.ethCall).map((entry) => {
    const result = responses.get(String(entry.ethCall.id))?.result;
    const hex = typeof result === "string" && result.startsWith("0x") ? result.slice(2) : "";
    const words = [];
    for (let offset = 0; offset < Math.min(hex.length, 64 * 8); offset += 64) words.push(`0x${hex.slice(offset, offset + 64)}`);
    return {
      ...entry.ethCall,
      resultBytes: hex.length / 2,
      resultWords: words,
      resultSha256: hex ? sha256(Buffer.from(hex, "hex")) : null
    };
  });
}

function observationExpression() {
  return `(() => {
    const text = (node) => node?.innerText?.trim() || '';
    const deepNodes = [];
    const visit = (root) => {
      for (const node of root.querySelectorAll('*')) {
        deepNodes.push(node);
        if (node.shadowRoot) visit(node.shadowRoot);
      }
    };
    visit(document);
    const chartRoots = [...document.querySelectorAll('svg')].map((svg) => {
      const rect = svg.getBoundingClientRect();
      const paths = [...svg.querySelectorAll('path')];
      return {
        viewBox: svg.getAttribute('viewBox'),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        pathCount: paths.length,
        pathCommandLengths: paths.map((path) => (path.getAttribute('d') || '').length),
        labels: [...svg.querySelectorAll('text')].map(text).filter(Boolean).slice(0, 80)
      };
    }).filter((entry) => entry.rect.width > 240 && entry.rect.height > 100);
    const canvases = [...document.querySelectorAll('canvas')].map((canvas) => {
      const rect = canvas.getBoundingClientRect();
      return { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, width: canvas.width, height: canvas.height };
    }).filter((entry) => entry.rect.width > 240 && entry.rect.height > 100);
    const shadowSurfaces = deepNodes
      .filter((node) => node.shadowRoot || /^W3M-|^WUI-|^APPKIT-/i.test(node.tagName || ''))
      .map((node) => ({ tagName: node.tagName, text: text(node).slice(0, 4000) }))
      .filter((entry) => entry.text)
      .slice(0, 80);
    return {
      path: location.pathname,
      title: document.title,
      labels: [...document.querySelectorAll('button,a,h1,h2,h3,h4,th')].map(text).filter(Boolean).slice(0, 160),
      chartRoots,
      canvases,
      rangeLabels: [...document.querySelectorAll('button')].map(text).filter((value) => ['BACKTEST','LIVE','1W','1M','3M','6M','1Y','ALL'].includes(value)),
      dialogs: [...document.querySelectorAll('[role=dialog], [aria-modal=true]')].map((node) => ({
        text: text(node).slice(0, 4000),
        buttons: [...node.querySelectorAll('button,a')].map(text).filter(Boolean).slice(0, 80)
      })),
      shadowSurfaces,
      bodyText: document.body.innerText.slice(0, 16000)
    };
  })()`;
}

async function waitForRoute(client, path, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await client.evaluate(`({ ready: document.readyState, path: location.pathname, text: document.body.innerText.length })`);
    if (state.ready === "complete" && state.path === path && state.text > 10) return;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${path}`);
}

async function visibleOverlayTexts(client) {
  return await client.evaluate(`(() => [...new Set([...document.querySelectorAll('body *')].filter((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const text = node.innerText?.trim() || '';
    return text && text.length <= 500 && rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden'
      && style.display !== 'none' && (style.position === 'absolute' || style.position === 'fixed');
  }).map((node) => node.innerText.trim()))].sort())()`);
}

async function probePrimaryChart(client) {
  const rect = await client.evaluate(`(() => {
    const canvas = [...document.querySelectorAll('canvas')].find((node) => {
      const value = node.getBoundingClientRect();
      return value.width > 240 && value.height > 100;
    });
    if (!canvas) return null;
    const value = canvas.getBoundingClientRect();
    return { x: value.x, y: value.y, width: value.width, height: value.height };
  })()`);
  if (!rect) return { found: false, samples: [] };
  const baseline = new Set(await visibleOverlayTexts(client));
  const samples = [];
  for (const fraction of [0.03, 0.17, 0.33, 0.5, 0.67, 0.83, 0.97]) {
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: rect.x + rect.width * fraction,
      y: rect.y + rect.height * 0.5
    });
    await delay(120);
    const overlays = await visibleOverlayTexts(client);
    samples.push({ fraction, addedOverlayTexts: overlays.filter((entry) => !baseline.has(entry)) });
  }
  await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
  return { found: true, rect, samples };
}

async function probeAssetRanges(client, path) {
  const ranges = ["1M", "3M", "6M", "1Y", "ALL"];
  const states = [];
  for (const range of ranges) {
    const clicked = await client.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.innerText.trim() === ${JSON.stringify(range)});
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!clicked) continue;
    await delay(350);
    const canvasDataUrl = await client.evaluate(`document.querySelector('canvas')?.toDataURL('image/png') || null`);
    states.push({
      range,
      path,
      active: await client.evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.innerText.trim() === ${JSON.stringify(range)});
        return button ? { className: button.className, ariaPressed: button.getAttribute('aria-pressed') } : null;
      })()`),
      canvasSha256: canvasDataUrl ? sha256(canvasDataUrl) : null,
      canvasDataBytes: canvasDataUrl ? Buffer.byteLength(canvasDataUrl) : 0,
      chart: await probePrimaryChart(client)
    });
  }
  return states;
}

let client;
try {
  const debuggingPort = await freePort();
  const chrome = spawn(chromePath, [
    "--headless=new",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-gpu",
    "--disable-sync",
    "--hide-scrollbars",
    "--metrics-recording-only",
    "--mute-audio",
    "--no-first-run",
    "--remote-allow-origins=*",
    `--remote-debugging-port=${debuggingPort}`,
    `--user-data-dir=${resolve(temporary, "chrome-profile")}`,
    "about:blank"
  ], { stdio: "ignore" });
  children.push(chrome);

  const version = await waitForJson(`http://127.0.0.1:${debuggingPort}/json/version`, (value) => Boolean(value.Browser));
  const targetResponse = await fetch(`http://127.0.0.1:${debuggingPort}/json/new?${encodeURIComponent(targetUrl)}`, { method: "PUT" });
  const target = await targetResponse.json();
  client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 2_000_000 });

  const requests = new Map();
  const responses = new Map();
  const completed = [];
  client.on("Network.requestWillBeSent", ({ requestId, request, type, documentURL }) => {
    if (!request.url.startsWith("http")) return;
    requests.set(requestId, {
      requestId,
      route: new URL(documentURL || targetUrl).pathname,
      url: sanitizeUrl(request.url),
      origin: new URL(request.url).origin,
      method: request.method,
      resourceType: type,
      semantics: requestSemantics(request)
    });
  });
  client.on("Network.responseReceived", ({ requestId, response, type }) => {
    if (!requests.has(requestId)) return;
    responses.set(requestId, {
      status: response.status,
      mimeType: response.mimeType,
      resourceType: type,
      encodedDataLength: response.encodedDataLength
    });
  });
  client.on("Network.loadingFinished", async ({ requestId, encodedDataLength }) => {
    const request = requests.get(requestId);
    const response = responses.get(requestId);
    if (!request || !response) return;
    const record = { ...request, ...response, encodedDataLength };
    if (/json|graphql/i.test(response.mimeType) && encodedDataLength <= 1_000_000) {
      try {
        const body = await client.send("Network.getResponseBody", { requestId });
        const decoded = body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body;
        record.responseSha256 = sha256(decoded);
        record.responseBytes = Buffer.byteLength(decoded);
        try {
          const parsed = JSON.parse(decoded);
          record.responseShape = jsonShape(parsed);
          record.publicProtocolData = publicProtocolData(request.url.replace("?<redacted>", ""), parsed);
          record.publicRpcResults = publicRpcResults(request.url.replace("?<redacted>", ""), request.semantics, parsed);
        } catch {}
      } catch {}
    }
    completed.push(record);
  });

  await mkdir(screenshotRoot, { recursive: true });
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const routeObservations = [];
  for (const path of ["/junior", "/senior", "/dash", "/keepers/advanced"]) {
    await client.send("Page.navigate", { url: `${targetUrl}${path}` });
    await waitForRoute(client, path);
    await delay(2500);
    const observation = await client.evaluate(observationExpression());
    if (path === "/junior" || path === "/senior") observation.rangeStates = await probeAssetRanges(client, path);
    routeObservations.push(observation);
  }

  await client.send("Page.navigate", { url: `${targetUrl}/junior` });
  await waitForRoute(client, "/junior");
  await delay(1200);
  const connectClick = await client.evaluate(`(() => {
    const control = [...document.querySelectorAll('button,a,[role=button]')].find((node) => node.innerText.trim() === 'CONNECT');
    if (!control) return { found: false };
    control.click();
    return { found: true, tagName: control.tagName, className: control.className };
  })()`);
  await delay(1800);
  const afterConnect = await client.evaluate(observationExpression());
  const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
  const screenshotBytes = Buffer.from(screenshot.data, "base64");
  await writeFile(resolve(screenshotRoot, "connect-entry-desktop.png"), screenshotBytes);

  const readOnlyProviderSource = `(() => {
    const account = '0x000000000000000000000000000000000000dEaD';
    const listeners = new Map();
    const calls = [];
    const blocked = new Set(['eth_sendTransaction','eth_signTransaction','eth_sign','personal_sign','eth_signTypedData','eth_signTypedData_v3','eth_signTypedData_v4','wallet_addEthereumChain','wallet_requestPermissions']);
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
        if (blocked.has(method) || /send|sign/i.test(method)) throw Object.assign(new Error('read-only synthetic provider refuses signatures and transactions'), { code: 4001 });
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
    Object.defineProperty(window, '__twoFactorReadOnlyProviderCalls', { configurable: false, enumerable: false, value: calls });
    const detail = { info: {
      uuid: '00000000-0000-4000-8000-000000000001',
      name: 'Cleanroom Read-Only Wallet',
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="%236b5cff"/><path d="M9 16h14M16 9v14" stroke="white" stroke-width="2"/></svg>',
      rdns: 'finance.cleanroom.readonly'
    }, provider };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', announce);
    queueMicrotask(announce);
    window.dispatchEvent(new Event('ethereum#initialized'));
  })();`;
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: readOnlyProviderSource });
  await client.send("Page.navigate", { url: `${targetUrl}/portfolio` });
  await waitForRoute(client, "/portfolio");
  await delay(1600);
  const syntheticConnect = await client.evaluate(`(async () => {
    const deep = (root, output = []) => {
      for (const node of root.querySelectorAll('*')) {
        output.push(node);
        if (node.shadowRoot) deep(node.shadowRoot, output);
      }
      return output;
    };
    const clickText = (label) => {
      const node = deep(document).find((entry) => entry.innerText?.trim() === label && ['BUTTON','WUI-LIST-WALLET','WUI-WALLET-IMAGE','WUI-FLEX'].includes(entry.tagName));
      if (!node) return false;
      (node.closest('button,[role=button],wui-list-wallet') || node).click();
      return true;
    };
    const connect = [...document.querySelectorAll('button,a,[role=button]')].find((node) => node.innerText.trim() === 'CONNECT');
    if (!connect) return { connectFound: false, walletFound: false };
    connect.click();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const walletFound = clickText('Cleanroom Read-Only Wallet');
    return { connectFound: true, walletFound };
  })()`);
  await delay(2500);
  const syntheticConnectedObservation = await client.evaluate(observationExpression());
  const syntheticProviderCalls = await client.evaluate(`globalThis.__twoFactorReadOnlyProviderCalls || []`);
  const syntheticScreenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
  const syntheticScreenshotBytes = Buffer.from(syntheticScreenshot.data, "base64");
  await writeFile(resolve(screenshotRoot, "synthetic-connected-portfolio-desktop.png"), syntheticScreenshotBytes);

  await delay(500);
  const publicRequests = completed
    .filter((entry) => !entry.url.startsWith(`${targetUrl}/`) || ["Fetch", "XHR"].includes(entry.resourceType))
    .sort((left, right) => `${left.origin}${left.url}`.localeCompare(`${right.origin}${right.url}`));
  const report = {
    schemaVersion: 1,
    classification: "TARGET-PUBLIC-LIVE/OBSERVED/NO-WALLET",
    observedAt: new Date().toISOString(),
    source: targetUrl,
    browser: version.Browser,
    constraints: {
      freshProfile: true,
      walletExtension: false,
      accountRequested: false,
      signatureRequested: false,
      transactionBroadcast: false,
      responseBodiesStored: false,
      sanitizedPublicProtocolDataStored: true
    },
    routes: routeObservations,
    connectEntry: {
      click: connectClick,
      observation: afterConnect,
      screenshot: "target-connected-data/connect-entry-desktop.png",
      screenshotSha256: sha256(screenshotBytes)
    },
    syntheticConnected: {
      classification: "TARGET-OBSERVED/SYNTHETIC-READ-ONLY-PROVIDER",
      account: "0x000000000000000000000000000000000000dEaD",
      connect: syntheticConnect,
      observation: syntheticConnectedObservation,
      providerCalls: syntheticProviderCalls,
      screenshot: "target-connected-data/synthetic-connected-portfolio-desktop.png",
      screenshotSha256: sha256(syntheticScreenshotBytes),
      restrictions: ["NO_PRIVATE_KEY", "SIGNATURES_REJECTED", "TRANSACTIONS_REJECTED", "READ_METHODS_ONLY"]
    },
    publicRequests
  };
  assert.equal(report.routes.length, 4);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target connected/data observation: ${routeObservations.length} routes, ${publicRequests.length} public requests`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
