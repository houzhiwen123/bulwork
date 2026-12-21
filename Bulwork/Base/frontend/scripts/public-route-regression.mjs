import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const reportPath = resolve(frontendRoot, process.env.FRONTEND_ROUTE_REPORT || "fixtures/local-public-route-matrix.json");
const screenshotRoot = resolve(frontendRoot, "fixtures/local-visual");
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-route-regression-"));
const children = [];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

const routes = [
  {
    id: "markets",
    path: "/",
    testId: "markets-page",
    expected: ["Markets", "cbBTC Junior", "cbBTC Senior", "VIEW ASSET"]
  },
  {
    id: "junior",
    path: "/junior",
    testId: "asset-page",
    expected: ["cbBTC Junior", "CURRENT EXPOSURE", "ENTER AN AMOUNT"]
  },
  {
    id: "senior",
    path: "/senior",
    testId: "asset-page",
    expected: ["cbBTC Senior", "APY", "ENTER AN AMOUNT"]
  },
  {
    id: "portfolio-disconnected",
    path: "/portfolio",
    testId: "portfolio-disconnected",
    expected: ["Portfolio", "Connect your wallet to view your portfolio."]
  },
  {
    id: "dashboard",
    path: "/dash",
    testId: "dashboard-page",
    expected: ["Dashboard", "PERP RESERVE AUM", "MULTIPLIER DR", "SYSTEM DR"]
  },
  {
    id: "keepers-get-started",
    path: "/keepers",
    testId: "keeper-public-card",
    expected: ["Keepers", "Get Started", "Manage Vaults", "Activity", "Both Keepers", "cbBTC-Jr Keeper", "cbBTC-Sr Keeper"]
  },
  {
    id: "keepers-manage-vaults",
    path: "/keepers/advanced",
    testId: "keeper-advanced-card",
    expected: ["Manage Vaults", "YOUR POSITION", "Wallet not connected", "DEPOSIT", "WITHDRAW"]
  },
  {
    id: "keepers-activity",
    path: "/keepers/activity",
    testId: "keeper-activity-table",
    expected: ["Activity", "ALL ACTIVITY", "KEEPER", "AMOUNT", "NO LOCAL ACTIVITY"]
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

async function waitForRoute(client, testId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await client.evaluate(`document.readyState === "complete" && Boolean(document.querySelector('[data-testid=${JSON.stringify(testId)}]'))`)) return;
    await delay(75);
  }
  throw new Error(`timed out waiting for route test id: ${testId}`);
}

async function observeRoute(client, baseUrl, route) {
  await client.send("Page.navigate", { url: `${baseUrl}${route.path}` });
  await waitForRoute(client, route.testId);
  const observation = await client.evaluate(`(() => {
    const bodyText = document.body.innerText;
    const readStyle = (node) => node ? (() => {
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
    const forbiddenInteractiveLabels = [...document.querySelectorAll("button,a")]
      .filter((element) => !(element instanceof HTMLButtonElement && element.disabled))
      .map((element) => element.innerText.trim())
      .filter((value) => /^(CONNECT|DEPOSIT|WITHDRAW|DUAL DEPOSIT|DUAL WITHDRAW|APPROVE|SIGN|BROADCAST)$/i.test(value));
    const routeTabs = [...document.querySelectorAll('[data-testid="keeper-route-tabs"] a')].map((element) => ({ label: element.innerText.trim(), active: element.classList.contains("is-active") }));
    return {
      title: document.title,
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      archivedDashboardMetric: ${JSON.stringify(route.id)} === "dashboard" && (bodyText.includes("$363,009.50") || bodyText.includes("+12.36%")),
      expectedText: ${JSON.stringify(route.expected)}.map((value) => ({ value, present: bodyText.includes(value) })),
      testIdCount: document.querySelectorAll('[data-testid=${JSON.stringify(route.testId)}]').length,
      publicKeeperCardCount: document.querySelectorAll('[data-testid="keeper-public-card"]').length,
      advancedCardCount: document.querySelectorAll('[data-testid="keeper-advanced-card"]').length,
      activityHeaders: [...document.querySelectorAll('[data-testid="keeper-activity-table"] th')].filter((element) => getComputedStyle(element).display !== "none").map((element) => element.innerText.trim()),
      routeTabs,
      forbiddenInteractiveLabels,
      localSafetyScope: document.querySelector('.app-shell')?.dataset.transactionMode === "preview",
      body: readStyle(document.body),
      nav: readStyle(document.querySelector('.sidebar')),
      top: readStyle(document.querySelector('.topbar')),
      network: readStyle(document.querySelector('.network-bar')),
      content: readStyle(document.querySelector('.content')),
      routeRoot: readStyle(document.querySelector('[data-testid=${JSON.stringify(route.testId)}]')),
      labels: [...document.querySelectorAll('button,a,h1,h2,h3,h4,th')].map((node) => node.innerText.trim()).filter(Boolean).slice(0, 120)
    };
  })()`);
  assert.equal(observation.horizontalOverflow, false, `${route.id}: horizontal overflow`);
  assert.equal(observation.forbiddenInteractiveLabels.length, 0, `${route.id}: transaction control unexpectedly interactive`);
  if (observation.viewport.width > 760) assert.equal(observation.localSafetyScope, true, `${route.id}: desktop safety scope missing`);
  assert(observation.testIdCount > 0, `${route.id}: route root missing`);
  assert.equal(observation.archivedDashboardMetric, false, "target snapshot cannot supply local dashboard figures");
  for (const item of observation.expectedText) assert.equal(item.present, true, `${route.id}: missing ${item.value}`);
  if (route.path === "/keepers") assert.equal(observation.publicKeeperCardCount, 3);
  if (route.path === "/keepers/advanced") assert.equal(observation.advancedCardCount, 2);
  if (route.path === "/keepers/activity") {
    assert.deepEqual(observation.activityHeaders, observation.viewport.width <= 760 ? ["ALL ACTIVITY⌄", "KEEPER", "AMOUNT"] : ["ALL ACTIVITY⌄", "KEEPER", "AMOUNT", "WALLET / DEX"]);
  }
  if (route.path.startsWith("/keepers")) {
    assert.equal(observation.routeTabs.length, 3);
    assert.equal(observation.routeTabs.filter((tab) => tab.active).length, 1);
  }
  return observation;
}

try {
  const [serverPort, debuggingPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${serverPort}`;
  const frontendServer = spawn(process.execPath, [resolve(frontendRoot, "server.mjs")], {
    cwd: frontendRoot,
    env: { ...process.env, PORT: String(serverPort) },
    stdio: "ignore"
  });
  children.push(frontendServer);
  await waitForJson(`${baseUrl}/api/runtime`, (value) => typeof value.connected === "boolean");
  const [documentResponse, runtimeWrongMethod, quoteWrongMethod] = await Promise.all([
    fetch(baseUrl),
    fetch(`${baseUrl}/api/runtime`, { method: "POST" }),
    fetch(`${baseUrl}/api/quote`)
  ]);
  const httpBoundary = {
    bind: "127.0.0.1",
    contentSecurityPolicy: documentResponse.headers.get("content-security-policy"),
    permissionsPolicy: documentResponse.headers.get("permissions-policy"),
    referrerPolicy: documentResponse.headers.get("referrer-policy"),
    xContentTypeOptions: documentResponse.headers.get("x-content-type-options"),
    xFrameOptions: documentResponse.headers.get("x-frame-options"),
    runtimePostStatus: runtimeWrongMethod.status,
    quoteGetStatus: quoteWrongMethod.status
  };
  assert(httpBoundary.contentSecurityPolicy?.includes("default-src 'self'"));
  assert.equal(httpBoundary.xContentTypeOptions, "nosniff");
  assert.equal(httpBoundary.xFrameOptions, "DENY");
  assert.equal(httpBoundary.runtimePostStatus, 405);
  assert.equal(httpBoundary.quoteGetStatus, 405);

  const chrome = spawn(chromePath, [
    "--headless=new",
    "--disable-background-networking",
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
  const targetResponse = await fetch(`http://127.0.0.1:${debuggingPort}/json/new?${encodeURIComponent(`${baseUrl}/portfolio`)}`, { method: "PUT" });
  const target = await targetResponse.json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");

  const viewports = [{ name: "desktop", width: 1440, height: 1000 }, { name: "narrow", width: 390, height: 844 }];
  const viewportReports = [];
  await mkdir(dirname(reportPath), { recursive: true });
  await mkdir(screenshotRoot, { recursive: true });
  for (const viewport of viewports) {
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: viewport.width,
      screenHeight: viewport.height
    });
    const observations = [];
    for (const route of routes) {
      const observation = await observeRoute(client, baseUrl, route);
      const routeScreenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      const routeScreenshotBytes = Buffer.from(routeScreenshot.data, "base64");
      const relativeScreenshot = `local-visual/${route.id}-${viewport.name}.png`;
      await writeFile(resolve(frontendRoot, "fixtures", relativeScreenshot), routeScreenshotBytes);
      observations.push({
        id: route.id,
        path: route.path,
        screenshot: relativeScreenshot,
        screenshotSha256: sha256(routeScreenshotBytes),
        ...observation
      });
    }
    await client.send("Page.navigate", { url: `${baseUrl}/keepers` });
    await waitForRoute(client, "keeper-public-card");
    const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const screenshotBytes = Buffer.from(screenshot.data, "base64");
    const screenshotFile = `routes-${viewport.name}.png`;
    await writeFile(resolve(dirname(reportPath), screenshotFile), screenshotBytes);
    viewportReports.push({ ...viewport, screenshot: screenshotFile, screenshotSha256: sha256(screenshotBytes), routes: observations });
  }
  client.close();

  const report = {
    schemaVersion: 2,
    classification: "LOCAL-CLEANROOM/BNB-DESIGN",
    evidenceClass: "LOCAL-CLEANROOM RENDERED UI",
    purpose: "Full route-level regression for every implemented public/read-only surface",
    browser: version.Browser,
    httpBoundary,
    viewports: viewportReports
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`public route regression: ${viewports.length} viewports, ${routes.length} routes, no interactive transaction controls`);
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
