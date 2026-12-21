import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const repositoryRoot = resolve(frontendRoot, "..");
const targetUrl = "https://app.2factor.finance/senior";
const rpcUrl = "https://api.2factor.finance/rpc/base";
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputPath = resolve(frontendRoot, "fixtures/target-apy-rpc-observations.json");
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-apy-rpc-"));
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

function word(data, byteOffset) {
  return BigInt(`0x${data.slice(2 + byteOffset * 2, 2 + (byteOffset + 32) * 2) || "0"}`);
}

function decodeAggregate3(data) {
  if (!data.startsWith("0x82ad56cb")) return [];
  const argsOffset = 4;
  const arrayStart = argsOffset + Number(word(data, argsOffset));
  const length = Number(word(data, arrayStart));
  const arrayHead = arrayStart + 32;
  const calls = [];
  for (let index = 0; index < length; index++) {
    const tupleStart = arrayHead + Number(word(data, arrayHead + index * 32));
    const address = `0x${word(data, tupleStart).toString(16).padStart(64, "0").slice(-40)}`;
    const allowFailure = word(data, tupleStart + 32) !== 0n;
    const bytesStart = tupleStart + Number(word(data, tupleStart + 64));
    const bytesLength = Number(word(data, bytesStart));
    const callDataStart = 2 + (bytesStart + 32) * 2;
    const callData = `0x${data.slice(callDataStart, callDataStart + bytesLength * 2)}`;
    calls.push({ index, address, allowFailure, selector: callData.slice(0, 10), calldataBytes: bytesLength, callData });
  }
  return calls;
}

async function rpcBatch(calls) {
  const output = [];
  for (let offset = 0; offset < calls.length; offset += 20) {
    const chunk = calls.slice(offset, offset + 20);
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chunk.map((call, index) => ({
        jsonrpc: "2.0", id: offset + index + 1, method: "eth_call",
        params: [{ to: call.address, data: call.callData }, "latest"]
      })))
    });
    assert.equal(response.ok, true, `RPC HTTP ${response.status}`);
    const payload = await response.json();
    const byId = new Map(payload.map((entry) => [entry.id, entry]));
    for (let index = 0; index < chunk.length; index++) output.push(byId.get(offset + index + 1));
  }
  return output;
}

const coverage = JSON.parse(await readFile(resolve(repositoryRoot, "evidence/target-final-function-coverage.json"), "utf8"));
const signaturesBySelector = new Map();
for (const entry of coverage.functions || []) {
  if (!signaturesBySelector.has(entry.selector)) signaturesBySelector.set(entry.selector, []);
  signaturesBySelector.get(entry.selector).push(`${entry.contract_label}.${entry.signature}`);
}

let client;
try {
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
  await client.send("Network.enable");
  const outerCalls = [];
  client.on("Network.requestWillBeSent", ({ request }) => {
    if (request.url !== rpcUrl || request.method !== "POST" || !request.postData) return;
    try {
      const payload = JSON.parse(request.postData);
      for (const entry of Array.isArray(payload) ? payload : [payload]) {
        const ethCall = entry?.method === "eth_call" ? entry.params?.[0] : null;
        if (!ethCall?.to || !ethCall?.data) continue;
        outerCalls.push({ to: ethCall.to, selector: ethCall.data.slice(0, 10), calldataBytes: (ethCall.data.length - 2) / 2, data: ethCall.data });
      }
    } catch {}
  });
  await client.send("Page.navigate", { url: targetUrl });
  const deadline = Date.now() + 30_000;
  let metrics = null;
  while (Date.now() < deadline) {
    const body = await client.evaluate(`document.body?.innerText || ''`);
    const match = body.match(/APY\s+(-?[0-9.]+%)\s+7D ANNUALIZED YIELD\s+(-?[0-9.]+%)/);
    if (match) {
      metrics = { current: match[1], sevenDay: match[2] };
      break;
    }
    await delay(200);
  }
  assert(metrics, "Senior metrics were not rendered");
  await delay(2500);
  const nested = outerCalls.flatMap((outer, outerIndex) => decodeAggregate3(outer.data).map((entry) => ({ ...entry, outerIndex })));
  const uniqueMap = new Map(nested.map((entry) => [`${entry.address.toLowerCase()}:${entry.callData}`, entry]));
  const unique = [...uniqueMap.values()];
  const results = await rpcBatch(unique);
  const calls = unique.map((entry, index) => {
    const result = results[index];
    const hex = typeof result?.result === "string" ? result.result.slice(2) : "";
    return {
      ...entry,
      signatures: signaturesBySelector.get(entry.selector) || [],
      success: !result?.error,
      error: result?.error ? { code: result.error.code, message: result.error.message, data: result.error.data || null } : null,
      resultBytes: hex.length / 2,
      resultWords: Array.from({ length: Math.min(8, Math.ceil(hex.length / 64)) }, (_, wordIndex) => `0x${hex.slice(wordIndex * 64, (wordIndex + 1) * 64)}`),
      resultSha256: hex ? sha256(Buffer.from(hex, "hex")) : null
    };
  });
  const report = {
    schemaVersion: 1,
    classification: "TARGET-PUBLIC-LIVE/READ-ONLY-RPC-CALL-GRAPH/NO-SOURCE",
    observedAt: new Date().toISOString(),
    browser: version.Browser,
    metrics,
    constraints: { sourceRead: false, bundleRead: false, walletUsed: false, signatureRequested: false, transactionBroadcast: false, storageMutation: false },
    outerCalls: outerCalls.map(({ data, ...entry }) => ({ ...entry, dataSha256: sha256(data) })),
    calls
  };
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target APY RPC observation: ${outerCalls.length} outer calls, ${calls.length} unique nested calls, APY ${metrics.current}`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
