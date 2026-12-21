import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const reportPath = resolve(frontendRoot, process.env.TARGET_ROUTE_REPORT || "fixtures/target-public-route-observations.json");
const screenshotDir = process.env.TARGET_SCREENSHOT_DIR ? resolve(process.env.TARGET_SCREENSHOT_DIR) : null;
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const targetOrigin = "https://app.2factor.finance";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-target-route-observation-"));
const children = [];
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

const routes = [
  {
    path: "/portfolio",
    marker: "Connect your wallet to view your portfolio.",
    expected: ["Portfolio", "Connect your wallet to view your portfolio."]
  },
  {
    path: "/keepers",
    marker: "Both Keepers",
    expected: [
      "Keepers",
      "Get Started",
      "Manage Vaults",
      "Activity",
      "Both Keepers",
      "cbBTC-Jr Keeper",
      "cbBTC-Sr Keeper",
      "You hold cbBTC and want ~1x exposure",
      "You hold cbBTC and want more exposure",
      "You hold dollars and want stable yield",
      "~1.00x cbBTC",
      "~1.33x cbBTC",
      "6 – 10% APY"
    ]
  },
  {
    path: "/keepers/advanced",
    marker: "Wallet not connected",
    expected: [
      "Keepers",
      "Manage Vaults",
      "cbBTC-Jr Keeper",
      "cbBTC-Sr Keeper",
      "Both keepers",
      "YOUR POSITION",
      "Wallet not connected",
      "DEPOSIT",
      "WITHDRAW",
      "DUAL DEPOSIT",
      "DUAL WITHDRAW"
    ]
  },
  {
    path: "/keepers/activity",
    marker: "ALL ACTIVITY",
    expected: ["Keepers", "Activity", "ALL ACTIVITY", "KEEPER", "AMOUNT"],
    desktopOnly: ["WALLET"]
  }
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

async function waitForText(client, text, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await client.evaluate(`document.readyState === "complete" && document.body?.innerText.includes(${JSON.stringify(text)})`);
    if (ready) return;
    await delay(100);
  }
  throw new Error(`timed out waiting for rendered marker: ${text}`);
}

async function observeRoute(client, viewport, route) {
  let loaded = false;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await client.send("Page.navigate", { url: `${targetOrigin}${route.path}` });
    try {
      await waitForText(client, route.marker, 45_000);
      loaded = true;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!loaded) throw lastError;
  const expected = [...route.expected, ...(viewport.name === "desktop" ? route.desktopOnly || [] : [])];
  const observation = await client.evaluate(`(() => {
    const visible = (element) => Boolean(element && element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
    const texts = (selector) => [...document.querySelectorAll(selector)].filter(visible).map((element) => element.innerText.trim()).filter(Boolean);
    const bodyText = document.body.innerText;
    const firstTableRow = document.querySelector("table tr");
    return {
      title: document.title,
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      headings: texts("h1,h2,h3,h4"),
      buttons: texts("button").filter((value) => ["CONNECT", "DETAILS", "DEPOSIT", "WITHDRAW", "DUAL DEPOSIT", "DUAL WITHDRAW", "Show charts", "Show chart"].includes(value)),
      tableHeader: firstTableRow ? [...firstTableRow.children].map((cell) => cell.innerText.trim()) : [],
      expectedText: ${JSON.stringify(expected)}.map((value) => ({ value, present: bodyText.includes(value) }))
    };
  })()`);
  assert.equal(observation.viewport.width, viewport.width);
  assert.equal(observation.viewport.height, viewport.height);
  for (const item of observation.expectedText) assert.equal(item.present, true, `${route.path}: missing ${item.value}`);
  return observation;
}

try {
  const debuggingPort = await freePort();
  const chrome = spawn(chromePath, [
    "--headless=new",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-features=Translate,TranslateUI",
    "--disable-gpu",
    "--disable-sync",
    "--hide-scrollbars",
    "--lang=en-US",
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
  const targetResponse = await fetch(`http://127.0.0.1:${debuggingPort}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" });
  const target = await targetResponse.json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");

  const viewports = [{ name: "desktop", width: 1440, height: 1000 }, { name: "narrow", width: 390, height: 844 }];
  const observations = [];
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  for (const viewport of viewports) {
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: viewport.width,
      screenHeight: viewport.height
    });
    const routeObservations = [];
    for (const route of routes) {
      routeObservations.push({ path: route.path, ...(await observeRoute(client, viewport, route)) });
      if (screenshotDir) {
        const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
        const slug = route.path === "/" ? "markets" : route.path.slice(1).replaceAll("/", "-");
        await writeFile(resolve(screenshotDir, `${viewport.name}-${slug}.png`), Buffer.from(screenshot.data, "base64"));
      }
    }
    observations.push({ ...viewport, routes: routeObservations });
  }
  client.close();

  const report = {
    schemaVersion: 1,
    classification: "TARGET-CONFIRMED PUBLIC RENDERED UI",
    observedAt: new Date().toISOString(),
    targetOrigin,
    browser: version.Browser,
    method: "Fresh-profile headless Chrome; rendered text and layout only",
    sourceBoundary: {
      bundlesRead: false,
      sourceMapsRead: false,
      pageSourceRead: false,
      networkPayloadsInspected: false,
      targetAssetsCopied: false,
      walletConnected: false,
      signaturesRequested: false,
      transactionsBroadcast: false,
      liveActivityRowsStored: false
    },
    unknownStates: [
      "Connected Portfolio balances and position layout",
      "Connected Keeper deposit and withdrawal states",
      "Keeper modal transaction steps after NEXT",
      "Wallet-specific activity and capacity behavior"
    ],
    viewports: observations
  };
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target route observation: ${viewports.length} viewports, ${routes.length} public routes, no live activity rows stored`);
} finally {
  for (const child of children.reverse()) {
    if (child.exitCode !== null) continue;
    const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
    child.kill("SIGTERM");
    await Promise.race([exited, delay(2_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
