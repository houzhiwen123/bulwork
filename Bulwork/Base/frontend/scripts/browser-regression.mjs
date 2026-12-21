import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const manifestPath = resolve(
  frontendRoot,
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || "../.keeper/research-devnet/deployment.json"
);
const rpcUrl = process.env.FRONTEND_RPC_URL || "http://127.0.0.1:8545";
const reportPath = resolve(
  frontendRoot,
  process.env.FRONTEND_BROWSER_REPORT || "fixtures/local-browser-layout.json"
);
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const abiLockPath = resolve(frontendRoot, "abi/read-only-abi.lock.json");
const quoteFixturePath = resolve(frontendRoot, "fixtures/local-vault-pair-quotes.json");
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-browser-regression-"));
const children = [];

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
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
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

async function navigate(client, url) {
  await client.send("Page.navigate", { url });
  await waitForEvaluation(
    client,
    `document.readyState === "complete" && document.querySelector('.app-shell')?.dataset.runtime === "LOCAL-CLEANROOM RPC" && Boolean(document.querySelector('[data-testid="trade-card"]'))`
  );
}

async function runQuote(client, baseUrl, scenario) {
  await navigate(client, `${baseUrl}/${scenario.product}`);
  await client.evaluate(`document.querySelector('[data-action="path"][data-value="vault"]')?.click()`);
  await waitForEvaluation(client, `Boolean(document.querySelector('[data-testid="perp-input"]'))`);
  const input = JSON.stringify({ amount: scenario.amount, perpAmount: scenario.perpAmount });
  await client.evaluate(`(() => {
    const values = ${input};
    const amount = document.querySelector('[data-testid="amount-input"]');
    const perp = document.querySelector('[data-testid="perp-input"]');
    const preview = document.querySelector('[data-testid="preview-button"]');
    if (!amount || !perp || !preview) throw new Error("quote controls missing");
    amount.value = values.amount;
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    perp.value = values.perpAmount;
    perp.dispatchEvent(new Event("input", { bubbles: true }));
    preview.click();
    return true;
  })()`);
  await waitForEvaluation(
    client,
    `document.querySelector('[data-testid="quote-note"]')?.innerText.includes("限制腿 ${scenario.expectedLeg}") && document.querySelector('[data-testid="preview-button"]')?.innerText === "PREVIEW QUOTE"`
  );
  const observed = await client.evaluate(`(() => {
    const card = document.querySelector('[data-testid="trade-card"]');
    const amount = document.querySelector('[data-testid="amount-input"]');
    const perp = document.querySelector('[data-testid="perp-input"]');
    const output = document.querySelector('[data-testid="quote-output"]');
    const note = document.querySelector('[data-testid="quote-note"]');
    const trace = document.querySelector('[data-testid="quote-trace"]');
    const rect = (element) => {
      const value = element.getBoundingClientRect();
      return { left: value.left, right: value.right, top: value.top, bottom: value.bottom, width: value.width, height: value.height };
    };
    return {
      title: document.title,
      output: output.innerText,
      note: note.innerText,
      calldata: trace.querySelector("code").textContent,
      selector: trace.querySelector("code").textContent.slice(0, 10),
      viewport: { width: innerWidth, height: innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      card: rect(card),
      amountInput: rect(amount),
      perpInput: rect(perp),
      controlsInsideViewport: [card, amount, perp].every((element) => {
        const value = element.getBoundingClientRect();
        return value.left >= -1 && value.right <= innerWidth + 1;
      }),
      safetyLabels: document.querySelector('.app-shell')?.dataset.transactionMode === "preview",
      stableDomIds: ["trade-card", "amount-input", "perp-input", "quote-output", "quote-note", "preview-button", "quote-trace"].every((id) => Boolean(document.querySelector('[data-testid="' + id + '"]')))
    };
  })()`);

  assert.equal(observed.horizontalOverflow, false, `${scenario.id}: page overflows horizontally`);
  assert.equal(observed.controlsInsideViewport, true, `${scenario.id}: quote controls leave the viewport`);
  assert.equal(observed.safetyLabels, true, `${scenario.id}: safety labels missing`);
  assert.equal(observed.stableDomIds, true, `${scenario.id}: stable DOM ids missing`);
  assert.equal(observed.selector, "0x33bce7f7", `${scenario.id}: selector changed`);
  assert(observed.note.includes(`限制腿 ${scenario.expectedLeg}`));
  assert(observed.note.includes(`余额 ${scenario.expectedAvailability}`));
  assert.equal(observed.output, scenario.expectedOutput);
  return { id: scenario.id, product: scenario.product, expectedLeg: scenario.expectedLeg, ...observed };
}

try {
  const rpcResponse = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })
  });
  const rpcPayload = await rpcResponse.json();
  assert.equal(rpcPayload.result, "0x2105", "local Base-compatible research devnet is not available");

  const [serverPort, debuggingPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${serverPort}`;
  const frontendServer = spawn(process.execPath, [resolve(frontendRoot, "server.mjs")], {
    cwd: frontendRoot,
    env: {
      ...process.env,
      PORT: String(serverPort),
      FRONTEND_DEPLOYMENT_MANIFEST: manifestPath,
      FRONTEND_RPC_URL: rpcUrl
    },
    stdio: "ignore"
  });
  children.push(frontendServer);
  await waitForJson(`${baseUrl}/api/runtime`, (value) => value.connected === true);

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
  const targetResponse = await fetch(
    `http://127.0.0.1:${debuggingPort}/json/new?${encodeURIComponent(`${baseUrl}/junior`)}`,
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
  const scenarios = [
    { id: "junior-underlying-limited", product: "junior", amount: "0.001", perpAmount: "0.002", expectedLeg: "UNDERLYING", expectedAvailability: "SUFFICIENT", expectedOutput: "0.001" },
    { id: "senior-perp-limited", product: "senior", amount: "0.002", perpAmount: "0.001", expectedLeg: "PERP", expectedAvailability: "SUFFICIENT", expectedOutput: "0.001" },
    { id: "junior-zero-boundary", product: "junior", amount: "0", perpAmount: "0.001", expectedLeg: "ZERO", expectedAvailability: "SUFFICIENT", expectedOutput: "0" }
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
    const results = [];
    for (const scenario of scenarios) results.push(await runQuote(client, baseUrl, scenario));
    await client.evaluate(`(() => {
      document.querySelector('[data-testid="trade-card"]').scrollIntoView({ block: "start" });
      scrollBy(0, -140);
      return true;
    })()`);
    await delay(100);
    const screenshot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const screenshotBytes = Buffer.from(screenshot.data, "base64");
    const screenshotFile = `browser-${viewport.name}.png`;
    await writeFile(resolve(dirname(reportPath), screenshotFile), screenshotBytes);
    viewportReports.push({
      ...viewport,
      screenshot: screenshotFile,
      screenshotSha256: sha256(screenshotBytes),
      scenarios: results
    });
  }
  client.close();

  const abiLockText = await readFile(abiLockPath);
  const quoteFixtureText = await readFile(quoteFixturePath);
  const report = {
    schemaVersion: 1,
    classification: "LOCAL-CLEANROOM/BNB-DESIGN",
    evidenceClass: "SYNTHETIC-LOCAL",
    purpose: "Repeatable real-browser read-only Vault quote and responsive-layout regression",
    browser: version.Browser,
    abiLockSha256: sha256(abiLockText),
    quoteFixtureSha256: sha256(quoteFixtureText),
    viewports: viewportReports
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`browser regression: ${viewports.length} viewports, ${viewports.length * scenarios.length} quotes, no horizontal overflow`);
} finally {
  for (const child of children.reverse()) {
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
