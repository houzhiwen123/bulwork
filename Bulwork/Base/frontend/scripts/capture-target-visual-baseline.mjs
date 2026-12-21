import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, extname, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const targetRoot = resolve(process.env.TARGET_FRONTEND_ARCHIVE || resolve(frontendRoot, "../../app"));
const liveTargetUrl = String(process.env.TARGET_FRONTEND_URL || "").replace(/\/$/, "");
const reportPath = resolve(frontendRoot, liveTargetUrl ? "fixtures/target-live-visual-baseline.json" : "fixtures/target-visual-baseline.json");
const screenshotDirectory = liveTargetUrl ? "target-live-visual" : "target-visual";
const screenshotRoot = resolve(frontendRoot, "fixtures", screenshotDirectory);
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-target-visual-"));
const children = [];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

const routes = [
  ["markets", "/"],
  ["junior", "/junior"],
  ["senior", "/senior"],
  ["portfolio", "/portfolio"],
  ["dashboard", "/dash"],
  ["keepers", "/keepers"],
  ["keepers-advanced", "/keepers/advanced"],
  ["keepers-activity", "/keepers/activity"]
];
const viewports = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "narrow", width: 390, height: 844 }
];
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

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
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) {
        const value = await response.json();
        if (!predicate || predicate(value)) return value;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`timed out waiting for ${url}${lastError ? `: ${lastError.message}` : ""}`);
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

async function waitForTargetRoute(client, path, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await client.evaluate(`({
      ready: document.readyState,
      path: location.pathname,
      rootChildren: document.querySelector('#root')?.children.length || 0,
      textLength: document.body.innerText.length
    })`);
    if (state.ready === "complete" && state.path === path && state.rootChildren > 0 && state.textLength > 10) return state;
    await delay(100);
  }
  throw new Error(`timed out waiting for target route ${path}`);
}

function startArchiveServer(port) {
  const server = createServer(async (request, response) => {
    try {
      const requestPath = decodeURIComponent(new URL(request.url || "/", `http://${request.headers.host}`).pathname);
      const assetName = requestPath.startsWith("/assets/") ? basename(requestPath) : requestPath.slice(1);
      const candidate = assetName && !assetName.includes("/") ? resolve(targetRoot, assetName) : null;
      let filePath = candidate;
      if (!filePath) filePath = resolve(targetRoot, "index.html");
      try {
        const fileStat = await stat(filePath);
        if (!fileStat.isFile()) throw new Error("not a file");
      } catch {
        filePath = resolve(targetRoot, "index.html");
      }
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": mimeTypes[extname(filePath)] || "application/octet-stream",
        "x-content-type-options": "nosniff"
      });
      createReadStream(filePath).pipe(response);
    } catch (error) {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(String(error));
    }
  });
  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolveServer(server));
  });
}

function routeObservationExpression() {
  return `(() => {
    const pick = (selectors) => selectors.map((selector) => document.querySelector(selector)).find(Boolean);
    const element = pick([
      '.markets_grid_container', '.asset_page_grid_container', '.portfolio_grid_container',
      '.dashboard_grid_container', '.keeperv2_grid', '.keeperv2_container',
      '.fragments_app_content_container', 'main', '#root > div'
    ]);
    const nav = pick(['.main_app_grid_column_1', '.left_nav', 'nav']);
    const top = pick(['.fragments_app_header', '.main_app_header', '.top_nav', 'header']);
    const style = (node) => node ? (() => {
      const value = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        className: node.className,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        display: value.display,
        gridTemplateColumns: value.gridTemplateColumns,
        background: value.backgroundColor,
        color: value.color,
        borderColor: value.borderColor,
        borderRadius: value.borderRadius,
        fontFamily: value.fontFamily,
        fontSize: value.fontSize,
        lineHeight: value.lineHeight,
        padding: value.padding,
        margin: value.margin
      };
    })() : null;
    const labels = [...document.querySelectorAll('button,a,h1,h2,h3,h4,th')]
      .map((node) => node.innerText.trim())
      .filter(Boolean)
      .slice(0, 120);
    return {
      title: document.title,
      path: location.pathname,
      viewport: { width: innerWidth, height: innerHeight },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      body: style(document.body),
      nav: style(nav),
      top: style(top),
      content: style(element),
      rootClasses: [...document.querySelectorAll('#root [class]')].slice(0, 200).map((node) => String(node.className)),
      labels,
      bodyText: document.body.innerText.slice(0, 12_000)
    };
  })()`;
}

let archiveServer;
try {
  if (!liveTargetUrl) {
    assert((await stat(targetRoot)).isDirectory(), `target archive not found: ${targetRoot}`);
    for (const required of ["index.html", "index-Bu0MMCvA.js", "index-C-YAVplY.css"]) {
      assert((await stat(resolve(targetRoot, required))).isFile(), `target archive missing ${required}`);
    }
  }

  const [serverPort, debuggingPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = liveTargetUrl || `http://127.0.0.1:${serverPort}`;
  if (!liveTargetUrl) archiveServer = await startArchiveServer(serverPort);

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
  const targetResponse = await fetch(`http://127.0.0.1:${debuggingPort}/json/new?${encodeURIComponent(baseUrl)}`, { method: "PUT" });
  const target = await targetResponse.json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await mkdir(screenshotRoot, { recursive: true });

  const observations = [];
  for (const viewport of viewports) {
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: viewport.width,
      screenHeight: viewport.height
    });
    for (const [id, path] of routes) {
      await client.send("Page.navigate", { url: `${baseUrl}${path}` });
      await waitForTargetRoute(client, path);
      await delay(900);
      const observation = await client.evaluate(routeObservationExpression());
      const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      const bytes = Buffer.from(screenshot.data, "base64");
      const relativeScreenshot = `${screenshotDirectory}/${id}-${viewport.name}.png`;
      await writeFile(resolve(frontendRoot, "fixtures", relativeScreenshot), bytes);
      observations.push({
        id,
        path,
        viewportName: viewport.name,
        screenshot: relativeScreenshot,
        screenshotSha256: sha256(bytes),
        ...observation
      });
    }
  }
  client.close();

  const sourceHashes = {};
  if (!liveTargetUrl) {
    for (const file of ["index.html", "index-Bu0MMCvA.js", "index-C-YAVplY.css"]) {
      sourceHashes[file] = sha256(await readFile(resolve(targetRoot, file)));
    }
  }
  const report = {
    schemaVersion: 1,
    classification: liveTargetUrl ? "TARGET-PUBLIC-LIVE/OBSERVED" : "TARGET-PUBLIC-ARCHIVE/OBSERVED",
    observedAt: new Date().toISOString(),
    source: liveTargetUrl || targetRoot,
    browser: version.Browser,
    sourceHashes,
    routes: observations
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target ${liveTargetUrl ? "live" : "archive"} visual baseline: ${observations.length} route/viewports captured`);
} finally {
  archiveServer?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
