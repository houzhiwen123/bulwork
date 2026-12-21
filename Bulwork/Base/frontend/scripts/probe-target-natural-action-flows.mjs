import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const outputPath = resolve(frontendRoot, "fixtures/target-natural-action-flows.json");
const targetOrigin = "https://app.2factor.finance";
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temporary = await mkdtemp(resolve(tmpdir(), "twofactor-natural-actions-"));
const accounts = {
  tranche: "0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b",
  perp: "0x5A42a1667D2e9656e364385fB1B982faD805cdCa"
};
const scenarios = [
  { id: "portfolio-tranche", path: "/portfolio", account: accounts.tranche },
  { id: "keepers", path: "/keepers", account: accounts.tranche },
  { id: "keepers-advanced", path: "/keepers/advanced", account: accounts.tranche },
  { id: "junior", path: "/junior", account: accounts.perp },
  { id: "senior", path: "/senior", account: accounts.perp }
];
const children = [];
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

function providerSource(initialAccount) {
  return `(() => {
    let account = sessionStorage.getItem('__twoFactorNaturalActionAccount') || ${JSON.stringify(initialAccount)};
    const listeners = new Map();
    const calls = [];
    const blocked = new Set(['eth_sendTransaction','eth_sendRawTransaction','eth_signTransaction','eth_sign','personal_sign','eth_signTypedData','eth_signTypedData_v3','eth_signTypedData_v4','wallet_addEthereumChain','wallet_requestPermissions']);
    const summarize = (method, params) => {
      const first = Array.isArray(params) ? params[0] : null;
      return {
        method,
        to: typeof first?.to === 'string' ? first.to : null,
        from: typeof first?.from === 'string' ? first.from : null,
        selector: typeof first?.data === 'string' ? first.data.slice(0, 10) : null,
        value: typeof first?.value === 'string' ? first.value : null,
        blockTag: Array.isArray(params) && typeof params[1] === 'string' ? params[1] : null,
        parameterCount: Array.isArray(params) ? params.length : 0,
        blocked: blocked.has(method)
      };
    };
    const emit = (event, value) => { for (const listener of listeners.get(event) || []) listener(value); };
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
        calls.push(summarize(method, params));
        if (blocked.has(method) || /sendRaw|sign/i.test(method)) throw Object.assign(new Error('read-only provider refuses signatures and transactions'), { code: 4001 });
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
    Object.defineProperty(window, '__twoFactorNaturalActionCalls', { value: calls });
    Object.defineProperty(window, '__setTwoFactorNaturalActionAccount', { value: (next) => { account = next; sessionStorage.setItem('__twoFactorNaturalActionAccount', next); emit('accountsChanged', [next]); } });
    const detail = { info: {
      uuid: '00000000-0000-4000-8000-000000000003', name: 'Natural Actions Read-Only',
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="%236b5cff"/></svg>',
      rdns: 'finance.cleanroom.naturalactions'
    }, provider };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', announce);
    queueMicrotask(announce);
    window.dispatchEvent(new Event('ethereum#initialized'));
  })();`;
}

function controlSnapshotExpression() {
  return `(() => {
    const nodes = [];
    const visit = (root, shadowDepth = 0) => {
      for (const node of root.querySelectorAll('*')) {
        nodes.push({ node, shadowDepth });
        if (node.shadowRoot) visit(node.shadowRoot, shadowDepth + 1);
      }
    };
    visit(document);
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const controls = nodes.filter(({ node }) =>
      ['BUTTON','A','INPUT','SELECT','TEXTAREA'].includes(node.tagName) || ['button','link','tab','textbox','dialog'].includes(node.getAttribute('role'))
    ).map(({ node, shadowDepth }) => ({
      tag: node.tagName.toLowerCase(),
      role: node.getAttribute('role'),
      text: clean(node.innerText || node.textContent).slice(0, 240),
      ariaLabel: clean(node.getAttribute('aria-label')),
      title: clean(node.getAttribute('title')),
      placeholder: clean(node.getAttribute('placeholder')),
      type: clean(node.getAttribute('type')),
      value: 'value' in node ? clean(node.value).slice(0, 120) : '',
      disabled: Boolean(node.disabled || node.getAttribute('aria-disabled') === 'true'),
      href: node.href || '',
      shadowDepth
    })).filter((entry, index, all) => {
      const key = JSON.stringify(entry);
      return all.findIndex((candidate) => JSON.stringify(candidate) === key) === index;
    });
    const clickableCandidates = nodes.filter(({ node }) =>
      getComputedStyle(node).cursor === 'pointer' && !['A','BUTTON'].includes(node.tagName)
    ).map(({ node, shadowDepth }) => ({
      tag: node.tagName.toLowerCase(),
      text: clean(node.innerText || node.textContent).slice(0, 160),
      ariaLabel: clean(node.getAttribute('aria-label')),
      className: typeof node.className === 'string' ? clean(node.className).slice(0, 220) : '',
      html: node.outerHTML.slice(0, 500),
      shadowDepth
    })).filter((entry) => entry.text.length <= 160).slice(0, 160);
    return {
      path: location.pathname,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 28000),
      controls,
      clickableCandidates,
      dialogText: nodes.filter(({ node }) => node.getAttribute('role') === 'dialog' || node.tagName === 'DIALOG').map(({ node }) => clean(node.innerText || node.textContent)).filter(Boolean),
      providerCallCount: globalThis.__twoFactorNaturalActionCalls?.length || 0
    };
  })()`;
}

async function waitForPage(client, scenario, timeoutMs = 60_000) {
  const suffix = scenario.account.slice(-4).toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await client.evaluate(`({ path: location.pathname, text: document.body.innerText, ready: document.readyState })`);
    if (state.ready === "complete" && state.path === scenario.path && state.text.toLowerCase().includes(suffix) && !state.text.includes("Loading...")) return;
    await delay(250);
  }
  throw new Error(`timed out waiting for ${scenario.id}`);
}

async function navigateScenario(client, scenario) {
  await client.evaluate(`globalThis.__setTwoFactorNaturalActionAccount(${JSON.stringify(scenario.account)})`);
  await client.send("Page.navigate", { url: `${targetOrigin}${scenario.path}` });
  await waitForPage(client, scenario);
  await delay(1_500);
}

async function clickDeepExact(client, text, index = 0, fromEnd = false) {
  return await client.evaluate(`(() => {
    const deep = (root, output = []) => { for (const node of root.querySelectorAll('*')) { output.push(node); if (node.shadowRoot) deep(node.shadowRoot, output); } return output; };
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const matches = deep(document).filter((node) => ['BUTTON','A'].includes(node.tagName) || node.getAttribute('role') === 'button')
      .filter((node) => clean(node.innerText || node.textContent) === ${JSON.stringify(text)} && !node.disabled && node.getAttribute('aria-disabled') !== 'true');
    const chosen = ${fromEnd ? `matches.at(-(${index} + 1))` : `matches[${index}]`};
    if (!chosen) return { clicked: false, count: matches.length };
    chosen.click();
    return { clicked: true, count: matches.length, tag: chosen.tagName.toLowerCase(), text: clean(chosen.innerText || chosen.textContent) };
  })()`);
}

async function clickDeepSelector(client, selector) {
  return await client.evaluate(`(() => {
    const roots = [document];
    while (roots.length) {
      const root = roots.shift();
      const match = root.querySelector(${JSON.stringify(selector)});
      if (match) { match.click(); return { clicked: true, tag: match.tagName.toLowerCase(), id: match.id, className: match.className }; }
      for (const node of root.querySelectorAll('*')) if (node.shadowRoot) roots.push(node.shadowRoot);
    }
    return { clicked: false };
  })()`);
}

async function clickActionSubmit(client) {
  return await client.evaluate(`(() => {
    const deep = (root, output = []) => { for (const node of root.querySelectorAll('*')) { output.push(node); if (node.shadowRoot) deep(node.shadowRoot, output); } return output; };
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const candidates = deep(document).filter((node) => node.tagName === 'BUTTON' || node.getAttribute('role') === 'button')
      .filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true')
      .map((node) => ({ node, text: clean(node.innerText || node.textContent) }))
      .filter(({ text }) => /^(REDEEM|WITHDRAW|CONFIRM|APPROVE|CONTINUE|SWAP)(\\b|$)/i.test(text));
    const chosen = candidates.at(-1);
    if (!chosen) return { clicked: false, candidates: candidates.map((entry) => entry.text) };
    chosen.node.click();
    return { clicked: true, text: chosen.text, candidates: candidates.map((entry) => entry.text) };
  })()`);
}

async function snapshotWithCalls(client, callStart = 0) {
  const snapshot = await client.evaluate(controlSnapshotExpression());
  return {
    snapshot: {
      path: snapshot.path,
      bodyText: snapshot.bodyText,
      dialogText: snapshot.dialogText,
      providerCallCount: snapshot.providerCallCount,
      controls: snapshot.controls.filter((control) =>
        control.tag === "input" || /REDEEM|WITHDRAW|MATURE|MAX|NEXT|SWAP|APPROVE|CLOSE|TRY AGAIN/i.test(control.text)
      )
    },
    providerCalls: await client.evaluate(`(globalThis.__twoFactorNaturalActionCalls || []).slice(${callStart})`)
  };
}

async function runFixedRedeemDiagnostic(client) {
  const scenario = scenarios.find((entry) => entry.id === "portfolio-tranche");
  await navigateScenario(client, scenario);
  const callStart = await client.evaluate(`globalThis.__twoFactorNaturalActionCalls?.length || 0`);
  const before = await snapshotWithCalls(client, callStart);
  const click = await clickDeepExact(client, "REDEEM FIXED TRANCHES");
  await delay(1_200);
  const after = await snapshotWithCalls(client, callStart);
  const redeem = await clickDeepExact(client, "REDEEM SELECTED");
  await delay(2_000);
  const afterRedeem = await snapshotWithCalls(client, callStart);
  return { id: "fixed-term-redeem", account: scenario.account, click, redeem, before, after, afterRedeem };
}

async function runKeeperWithdrawDiagnostic(client, withdrawIndex, id) {
  const scenario = scenarios.find((entry) => entry.id === "keepers-advanced");
  await navigateScenario(client, scenario);
  const callStart = await client.evaluate(`globalThis.__twoFactorNaturalActionCalls?.length || 0`);
  const before = await snapshotWithCalls(client, callStart);
  const open = await clickDeepExact(client, "WITHDRAW", withdrawIndex);
  await delay(1_200);
  const afterOpen = await snapshotWithCalls(client, callStart);
  const max = await clickDeepExact(client, "Max");
  await delay(1_500);
  const afterMax = await snapshotWithCalls(client, callStart);
  const next = await clickDeepExact(client, "NEXT");
  await delay(1_200);
  const afterNext = await snapshotWithCalls(client, callStart);
  const withdraw = await clickDeepExact(client, "WITHDRAW", 0, true);
  await delay(2_000);
  const afterWithdraw = await snapshotWithCalls(client, callStart);
  return { id, account: scenario.account, open, max, next, withdraw, before, afterOpen, afterMax, afterNext, afterWithdraw };
}

async function runPerpRedeemDiagnostic(client, scenarioId) {
  const scenario = scenarios.find((entry) => entry.id === scenarioId);
  await navigateScenario(client, scenario);
  const callStart = await client.evaluate(`globalThis.__twoFactorNaturalActionCalls?.length || 0`);
  const before = await snapshotWithCalls(client, callStart);
  const toggle = await clickDeepSelector(client, "#toggleSwapBtn");
  await delay(1_000);
  const afterToggle = await snapshotWithCalls(client, callStart);
  const max = await clickDeepExact(client, "MAX");
  await delay(2_000);
  const afterMax = await snapshotWithCalls(client, callStart);
  const submit = await clickActionSubmit(client);
  await delay(1_200);
  const afterSubmit = await snapshotWithCalls(client, callStart);
  const approve = await clickDeepExact(client, "APPROVE FUNDS");
  await delay(2_000);
  const afterApprove = await snapshotWithCalls(client, callStart);
  return { id: `${scenarioId}-perp-redeem`, account: scenario.account, toggle, max, submit, approve, before, afterToggle, afterMax, afterSubmit, afterApprove };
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
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: providerSource(scenarios[0].account) });
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await client.send("Page.navigate", { url: `${targetOrigin}${scenarios[0].path}` });
  await delay(2500);
  const connect = await client.evaluate(`(async () => {
    const deep = (root, output = []) => { for (const node of root.querySelectorAll('*')) { output.push(node); if (node.shadowRoot) deep(node.shadowRoot, output); } return output; };
    const control = [...document.querySelectorAll('button,a,[role=button]')].find((node) => node.innerText.trim() === 'CONNECT');
    if (!control) return { connectFound: false, walletFound: false };
    control.click();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const node = deep(document).find((entry) => entry.innerText?.trim() === 'Natural Actions Read-Only');
    if (!node) return { connectFound: true, walletFound: false };
    (node.closest('button,[role=button],wui-list-wallet') || node).click();
    return { connectFound: true, walletFound: true };
  })()`);
  await waitForPage(client, scenarios[0]);
  const observations = [];
  for (const [index, scenario] of scenarios.entries()) {
    if (index > 0) {
      await client.evaluate(`globalThis.__setTwoFactorNaturalActionAccount(${JSON.stringify(scenario.account)})`);
      await client.send("Page.navigate", { url: `${targetOrigin}${scenario.path}` });
      await waitForPage(client, scenario);
    }
    await delay(1800);
    observations.push({ ...scenario, snapshot: await client.evaluate(controlSnapshotExpression()) });
  }
  const flowDiagnostics = [
    await runFixedRedeemDiagnostic(client),
    await runKeeperWithdrawDiagnostic(client, 0, "keeper-junior-withdraw"),
    await runKeeperWithdrawDiagnostic(client, 1, "keeper-senior-withdraw"),
    await runPerpRedeemDiagnostic(client, "junior"),
    await runPerpRedeemDiagnostic(client, "senior")
  ];
  const providerCalls = await client.evaluate(`globalThis.__twoFactorNaturalActionCalls || []`);
  const terminalCalls = flowDiagnostics.flatMap((flow) =>
    (flow.afterRedeem || flow.afterWithdraw || flow.afterApprove)?.providerCalls || []
  );
  const transactionAttempts = terminalCalls.filter((call) => call.method === "eth_sendTransaction");
  const signatureAttempts = terminalCalls.filter((call) => /sign/i.test(call.method));
  const broadcastAttempts = terminalCalls.filter((call) => call.method === "eth_sendRawTransaction");
  assert.equal(flowDiagnostics.length, 5);
  assert.equal(transactionAttempts.length, 5);
  assert(transactionAttempts.every((call) => call.blocked));
  assert.equal(signatureAttempts.length, 0);
  assert.equal(broadcastAttempts.length, 0);
  assert(flowDiagnostics[0].afterRedeem.snapshot.bodyText.includes("User rejected the request."));
  assert(flowDiagnostics[1].afterWithdraw.snapshot.bodyText.includes("Signature declined"));
  assert(flowDiagnostics[2].afterWithdraw.snapshot.bodyText.includes("Signature declined"));
  assert(flowDiagnostics[3].afterSubmit.snapshot.bodyText.includes("Minimum cbBTC to receive:"));
  assert(flowDiagnostics[4].afterSubmit.snapshot.bodyText.includes("Minimum cbBTC to receive:"));
  const report = {
    schemaVersion: 2,
    classification: "TARGET-CONFIRMED/PUBLIC-LIVE/NATURAL-HOLDER/READ-ONLY/PRE-SIGNATURE",
    observedAt: new Date().toISOString(),
    browser: version.Browser,
    constraints: {
      naturalPublicAddresses: true,
      privateKeyUsed: false,
      signaturesAllowed: false,
      transactionBroadcastAllowed: false,
      storageMutation: false,
      targetSourceOrBundleRead: false
    },
    safetySummary: {
      blockedTransactionAttempts: transactionAttempts.length,
      signatureAttempts: signatureAttempts.length,
      broadcastAttempts: broadcastAttempts.length,
      postSignatureOrBroadcastState: "UNKNOWN"
    },
    connect,
    observations: observations.map((observation) => ({
      id: observation.id,
      path: observation.path,
      account: observation.account,
      bodyText: observation.snapshot.bodyText,
      controls: observation.snapshot.controls.filter((control) =>
        control.tag === "input" || /REDEEM|WITHDRAW|DEPOSIT|MAX|NEXT|SWAP|ENTER AN AMOUNT/i.test(control.text)
      )
    })),
    flowDiagnostics,
    providerCalls
  };
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`target natural action flows: ${observations.length} connected route states, ${flowDiagnostics.length} safe interaction probes`);
} finally {
  client?.close();
  for (const child of children) child.kill("SIGTERM");
  await delay(250);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
