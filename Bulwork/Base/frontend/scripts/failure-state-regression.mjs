import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const manifestPath = resolve(
  frontendRoot,
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || "../.keeper/research-devnet/deployment.json"
);
const rpcUrl = process.env.FRONTEND_RPC_URL || "http://127.0.0.1:8545";
const reportPath = resolve(
  frontendRoot,
  process.env.FRONTEND_FAILURE_REPORT || "fixtures/local-failure-state-matrix.json"
);
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-failure-regression-"));
const childProcesses = [];
const httpServers = [];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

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

async function waitForEndpoint(url, predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      const payload = await response.json();
      if (!predicate || predicate(payload, response.status)) return { payload, status: response.status };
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  close() {
    this.socket?.close();
  }
}

async function waitForEvaluation(client, expression, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await client.evaluate(expression)) return;
    await delay(75);
  }
  throw new Error(`timed out waiting for browser expression: ${expression}`);
}

async function navigate(client, url, expectedText) {
  await client.send("Page.navigate", { url });
  await waitForEvaluation(
    client,
    `document.readyState === "complete" && Boolean(document.querySelector('[data-testid="trade-card"]')) && (document.body.innerText.includes(${JSON.stringify(expectedText)}) || document.querySelector('.app-shell')?.dataset.runtime === ${JSON.stringify(expectedText)} || document.querySelector('.app-shell')?.dataset.runtimeStatus === ${JSON.stringify(expectedText)})`
  );
}

async function commonObservation(client) {
  return await client.evaluate(`(() => {
    const card = document.querySelector('[data-testid="trade-card"]');
    const value = card.getBoundingClientRect();
    return {
      viewport: { width: innerWidth, height: innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      tradeCard: { left: value.left, right: value.right, width: value.width },
      cardInsideHorizontalViewport: value.left >= -1 && value.right <= innerWidth + 1,
      safetyLabels: document.querySelector('.app-shell')?.dataset.transactionMode === "preview"
    };
  })()`);
}

async function assertCommon(observation, id) {
  assert.equal(observation.horizontalOverflow, false, `${id}: horizontal overflow`);
  assert.equal(observation.cardInsideHorizontalViewport, true, `${id}: trade card outside viewport`);
  assert.equal(observation.safetyLabels, true, `${id}: wallet/broadcast safety labels missing`);
}

function startFrontend(port, extraEnvironment) {
  const child = spawn(process.execPath, [resolve(frontendRoot, "server.mjs")], {
    cwd: frontendRoot,
    env: { ...process.env, PORT: String(port), ...extraEnvironment },
    stdio: "ignore"
  });
  childProcesses.push(child);
  return `http://127.0.0.1:${port}`;
}

function startPausedFixtureServer(port, payload) {
  const mime = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8"
  };
  const server = createHttpServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, `http://${request.headers.host}`).pathname);
    if (pathname === "/api/runtime") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(payload));
      return;
    }
    if (pathname === "/api/quote") {
      response.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ classification: "SYNTHETIC-LOCAL", error: "PAUSED_FIXTURE_READ_ONLY" }));
      return;
    }
    const relative = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
    let file = join(frontendRoot, relative);
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(frontendRoot, "index.html");
    response.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    createReadStream(file).pipe(response);
  });
  server.listen(port, "127.0.0.1");
  httpServers.push(server);
  return `http://127.0.0.1:${port}`;
}

async function setQuoteInputs(client, { path = "vault", amount, perpAmount }) {
  await client.evaluate(`(() => {
    const path = document.querySelector('[data-action="path"][data-value="${path}"]');
    path.click();
    const amount = document.querySelector('[data-testid="amount-input"]');
    amount.value = ${JSON.stringify(amount)};
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    ${perpAmount === undefined ? "" : `const perp = document.querySelector('[data-testid="perp-input"]'); perp.value = ${JSON.stringify(perpAmount)}; perp.dispatchEvent(new Event("input", { bubbles: true }));`}
    document.querySelector('[data-testid="preview-button"]').click();
    return true;
  })()`);
}

const pausedPayload = {
  connected: true,
  classification: "LOCAL-CLEANROOM/BNB-DESIGN · SYNTHETIC-LOCAL PAUSE FIXTURE",
  chainId: 8453,
  blockNumber: 12,
  blockHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
  rpc: "LOOPBACK",
  controller: "0x0000000000000000000000000000000000000001",
  perpSr: "0x0000000000000000000000000000000000000002",
  perpJr: "0x0000000000000000000000000000000000000003",
  state: {
    subDrWad: "1000000000000000000",
    vmDrWad: "1000000000000000000",
    userOpsPaused: true,
    systemOpsPaused: true,
    srTotalSupply: "1",
    jrTotalSupply: "1"
  },
  reserves: {
    senior: { underlyingBal: "0", tranches: [] },
    junior: { underlyingBal: "0", tranches: [] }
  },
  vaults: {
    junior: { address: "0x0000000000000000000000000000000000000011", tvl: "0", totalSupply: "0", paused: true, keeper: "0x00000000000000000000000000000000000000a1" },
    senior: { address: "0x0000000000000000000000000000000000000012", tvl: "0", totalSupply: "0", paused: true, keeper: "0x00000000000000000000000000000000000000a1" },
    usd: { address: "0x0000000000000000000000000000000000000013", tvl: "0", totalSupply: "0", paused: null, keeper: null }
  },
  keeperTasks: []
};

try {
  const rpcResponse = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })
  });
  assert.equal((await rpcResponse.json()).result, "0x2105", "local research devnet is unavailable");

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const incompatibleManifestPath = resolve(temporary, "incompatible-manifest.json");
  await writeFile(incompatibleManifestPath, `${JSON.stringify({ ...manifest, schemaVersion: 999 }, null, 2)}\n`);

  const ports = await Promise.all(Array.from({ length: 5 }, () => freePort()));
  const [livePort, outagePort, incompatiblePort, pausedPort, debuggingPort] = ports;
  const deadRpcPort = await freePort();
  const liveBase = startFrontend(livePort, {
    FRONTEND_DEPLOYMENT_MANIFEST: manifestPath,
    FRONTEND_RPC_URL: rpcUrl
  });
  const outageBase = startFrontend(outagePort, {
    FRONTEND_DEPLOYMENT_MANIFEST: manifestPath,
    FRONTEND_RPC_URL: `http://127.0.0.1:${deadRpcPort}`
  });
  const incompatibleBase = startFrontend(incompatiblePort, {
    FRONTEND_DEPLOYMENT_MANIFEST: incompatibleManifestPath,
    FRONTEND_RPC_URL: rpcUrl
  });
  const pausedBase = startPausedFixtureServer(pausedPort, pausedPayload);

  await Promise.all([
    waitForEndpoint(`${liveBase}/api/runtime`, (payload) => payload.connected === true),
    waitForEndpoint(`${outageBase}/api/runtime`, (payload, status) => status === 503 && payload.reason === "RUNTIME_READ_FAILED"),
    waitForEndpoint(`${incompatibleBase}/api/runtime`, (payload) => payload.reason === "DEPLOYMENT_MANIFEST_INCOMPATIBLE"),
    waitForEndpoint(`${pausedBase}/api/runtime`, (payload) => payload.state?.systemOpsPaused === true)
  ]);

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
  childProcesses.push(chrome);
  const version = (await waitForEndpoint(`http://127.0.0.1:${debuggingPort}/json/version`, (payload) => Boolean(payload.Browser))).payload;
  const targetResponse = await fetch(
    `http://127.0.0.1:${debuggingPort}/json/new?${encodeURIComponent(`${liveBase}/junior`)}`,
    { method: "PUT" }
  );
  const target = await targetResponse.json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send("Page.enable");
  await client.send("Runtime.enable");

  const viewports = [
    { name: "desktop", width: 1440, height: 1000 },
    { name: "narrow", width: 390, height: 844 }
  ];
  const viewportReports = [];
  await mkdir(dirname(reportPath), { recursive: true });
  for (const viewport of viewports) {
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: viewport.width,
      screenHeight: viewport.height
    });
    const states = [];

    await navigate(client, `${outageBase}/junior`, "RUNTIME_READ_FAILED");
    let observation = await commonObservation(client);
    await assertCommon(observation, "rpc-outage");
    states.push({ id: "rpc-outage", evidenceClass: "LOCAL-CLEANROOM CONFIGURATION", reason: "RUNTIME_READ_FAILED", ...observation });

    await navigate(client, `${incompatibleBase}/junior`, "DEPLOYMENT_MANIFEST_INCOMPATIBLE");
    observation = await commonObservation(client);
    await assertCommon(observation, "manifest-incompatible");
    states.push({ id: "manifest-incompatible", evidenceClass: "LOCAL-CLEANROOM CONFIGURATION", reason: "DEPLOYMENT_MANIFEST_INCOMPATIBLE", ...observation });

    await navigate(client, `${liveBase}/junior`, "LOCAL-CLEANROOM RPC");
    await setQuoteInputs(client, { amount: "200000", perpAmount: "200000" });
    await waitForEvaluation(client, `document.querySelector('[data-testid="quote-note"]')?.innerText.includes("INSUFFICIENT_BOTH")`);
    observation = await commonObservation(client);
    await assertCommon(observation, "insufficient-both");
    states.push({ id: "insufficient-both", evidenceClass: "SYNTHETIC-LOCAL VIEW", availability: "INSUFFICIENT_BOTH", selector: "0x33bce7f7", ...observation });

    await navigate(client, `${liveBase}/junior`, "LOCAL-CLEANROOM RPC");
    await setQuoteInputs(client, { path: "direct", amount: "200000" });
    await waitForEvaluation(client, `document.querySelector('[data-testid="quote-note"]')?.innerText.includes("0xe450d38c")`);
    observation = await commonObservation(client);
    await assertCommon(observation, "natural-local-revert");
    const revertSelector = await client.evaluate(`document.querySelector('[data-testid="quote-trace"]')?.textContent.includes("0xe450d38c") ? "0xe450d38c" : null`);
    assert.equal(revertSelector, "0xe450d38c");
    states.push({ id: "natural-local-revert", evidenceClass: "SYNTHETIC-LOCAL ETH_CALL", status: "REVERT", selector: revertSelector, calldataSelector: "0x00a9fae0", ...observation });

    await navigate(client, `${pausedBase}/junior`, "USER_OPS_PAUSED");
    await waitForEvaluation(client, `document.body.innerText.includes("SYSTEM_OPS_PAUSED") && document.body.innerText.includes("VAULT_PAUSED")`);
    observation = await commonObservation(client);
    await assertCommon(observation, "paused-state");
    states.push({
      id: "paused-state",
      evidenceClass: "SYNTHETIC-LOCAL PAUSE FIXTURE",
      userOpsPaused: true,
      systemOpsPaused: true,
      vaultPaused: true,
      ...observation
    });

    await client.evaluate(`(() => { document.querySelector('[data-testid="trade-card"]').scrollIntoView({ block: "start" }); scrollBy(0, -140); return true; })()`);
    await delay(100);
    const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const screenshotBytes = Buffer.from(screenshot.data, "base64");
    const screenshotFile = `failure-${viewport.name}.png`;
    await writeFile(resolve(dirname(reportPath), screenshotFile), screenshotBytes);
    viewportReports.push({
      ...viewport,
      screenshot: screenshotFile,
      screenshotSha256: sha256(screenshotBytes),
      states
    });
  }
  client.close();

  const report = {
    schemaVersion: 1,
    classification: "LOCAL-CLEANROOM/BNB-DESIGN",
    evidenceClass: "MIXED LOCAL-CLEANROOM / SYNTHETIC-LOCAL",
    purpose: "Read-only frontend failure-state and pause-presentation regression",
    browser: version.Browser,
    naturalLocalRevert: {
      operation: "junior direct mint",
      amountRaw: "20000000000000",
      status: "REVERT",
      selector: "0xe450d38c",
      evidenceClass: "SYNTHETIC-LOCAL ETH_CALL"
    },
    viewports: viewportReports
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`failure-state regression: ${viewports.length} viewports, ${viewports.length * 5} states, selector 0xe450d38c`);
} finally {
  for (const server of httpServers.reverse()) {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
  for (const child of childProcesses.reverse()) {
    if (child.exitCode !== null) continue;
    const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
    child.kill("SIGTERM");
    await Promise.race([exited, delay(2_000)]);
    if (child.exitCode === null) {
      child.kill("SIGKILL");
      await Promise.race([exited, delay(1_000)]);
    }
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
