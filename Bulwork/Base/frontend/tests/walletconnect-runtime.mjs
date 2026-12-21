import assert from "node:assert/strict";
import {
  WALLETCONNECT_BASE_CHAIN,
  WALLETCONNECT_RUNTIME_VERSION,
  createWalletConnectProvider,
  renderWalletConnectQr
} from "../src/walletconnect-runtime.js";

const account = "0x00000000000000000000000000000000000000aa";

function fakeUniversal({ approveBase = true, approveSend = true } = {}) {
  const listeners = new Map();
  const requests = [];
  const statuses = [];
  const provider = {
    session: null,
    requests,
    statuses,
    on(event, listener) {
      const entries = listeners.get(event) || new Set();
      entries.add(listener);
      listeners.set(event, entries);
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
    },
    emit(event, value) {
      for (const listener of listeners.get(event) || []) listener(value);
    },
    async connect(options) {
      provider.connectOptions = options;
      provider.emit("display_uri", "wc:test-pairing@2?relay-protocol=irn&symKey=abc");
      provider.session = {
        topic: "topic",
        namespaces: {
          eip155: {
            accounts: approveBase ? [`eip155:8453:${account}`] : [`eip155:1:${account}`],
            chains: approveBase ? ["eip155:8453"] : ["eip155:1"],
            methods: approveSend ? ["eth_sendTransaction"] : ["personal_sign"],
            events: ["accountsChanged", "chainChanged"]
          }
        }
      };
      return provider.session;
    },
    async request(args, chain) {
      requests.push({ args, chain });
      return "0x1234";
    },
    async disconnect() {
      provider.session = null;
      provider.disconnected = true;
    },
    async cleanupPendingPairings(options) {
      provider.cleanupOptions = options;
    }
  };
  return provider;
}

assert.equal(WALLETCONNECT_RUNTIME_VERSION, "2.26.1");
assert.equal(WALLETCONNECT_BASE_CHAIN.caipId, "eip155:8453");
const svg = renderWalletConnectQr("wc:test@2?relay-protocol=irn&symKey=abc");
assert.match(svg, /^<svg/);
assert.match(svg, /viewBox=/);
assert.doesNotMatch(svg, /symKey=abc/);

const universal = fakeUniversal();
const displayEvents = [];
const statusEvents = [];
let factoryOptions = null;
const provider = await createWalletConnectProvider({
  projectId: "test-project-id",
  metadata: {
    name: "Factor test",
    description: "Synthetic WalletConnect test",
    url: "https://example.invalid",
    icons: []
  },
  onDisplayUri: (event) => displayEvents.push(event),
  onStatus: (event) => statusEvents.push(event),
  providerFactory: async (options) => {
    factoryOptions = options;
    return universal;
  }
});

assert.equal(factoryOptions.projectId, "test-project-id");
assert.equal(factoryOptions.disableProviderPing, true);
assert.equal(factoryOptions.telemetryEnabled, false);
assert.equal(universal.connectOptions.namespaces.eip155.chains[0], "eip155:8453");
assert.ok(universal.connectOptions.namespaces.eip155.methods.includes("eth_sendTransaction"));
assert.equal(displayEvents.length, 1);
assert.match(displayEvents[0].svg, /^<svg/);
assert.deepEqual(statusEvents.map((event) => event.phase), ["initializing", "pairing", "connected"]);
assert.equal(await provider.request({ method: "eth_chainId" }), "0x2105");
assert.deepEqual(await provider.request({ method: "eth_accounts" }), [account]);
assert.deepEqual(await provider.request({ method: "eth_requestAccounts" }), [account]);
assert.equal(universal.requests.length, 0, "local account and chain queries must not issue relay RPC requests");
assert.equal(await provider.request({ method: "eth_call", params: [] }), "0x1234");
assert.deepEqual(universal.requests, [{ args: { method: "eth_call", params: [] }, chain: "eip155:8453" }]);
await provider.disconnect();
assert.equal(universal.disconnected, true);
assert.equal(statusEvents.at(-1).phase, "disconnected");

await assert.rejects(
  createWalletConnectProvider({
    projectId: "test-project-id",
    metadata: { url: "https://example.invalid" },
    providerFactory: async () => fakeUniversal({ approveBase: false })
  }),
  /did not approve a Base account/
);
await assert.rejects(
  createWalletConnectProvider({
    projectId: "test-project-id",
    metadata: { url: "https://example.invalid" },
    providerFactory: async () => fakeUniversal({ approveSend: false })
  }),
  /did not approve eth_sendTransaction/
);
await assert.rejects(createWalletConnectProvider(), /projectId is required/);

const cancelledUniversal = fakeUniversal();
cancelledUniversal.connect = async function connect(options) {
  cancelledUniversal.connectOptions = options;
  cancelledUniversal.emit("display_uri", "wc:cancel@2?relay-protocol=irn&symKey=abc");
  return new Promise(() => {});
};
const abortController = new AbortController();
const cancelled = createWalletConnectProvider({
  projectId: "test-project-id",
  metadata: { url: "https://example.invalid" },
  signal: abortController.signal,
  providerFactory: async () => cancelledUniversal
});
abortController.abort();
await assert.rejects(cancelled, /connection was cancelled/);
assert.deepEqual(cancelledUniversal.cleanupOptions, { deletePairings: true });

console.log("frontend WalletConnect runtime checks: ok");
