import assert from "node:assert/strict";
import {
  activateWalletConnector,
  createEip1193ProviderAdapter,
  createWalletConnector,
  createWalletConnectConnector,
  normalizeWalletConnectConfig,
  resolveInjectedWalletProvider
} from "../src/wallet-provider.js";

function trackingProvider() {
  const requests = [];
  const listeners = new Map();
  return {
    requests,
    listeners,
    async request(args) {
      requests.push(args);
      return args.method === "eth_chainId" ? "0x2105" : [];
    },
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
    }
  };
}

assert.throws(() => createEip1193ProviderAdapter(null, { id: "bad", kind: "injected" }), /provider is required/);
assert.throws(() => createEip1193ProviderAdapter({ request() {} }, { id: "bad", kind: "injected" }), /provider\.on is required/);
assert.equal(resolveInjectedWalletProvider({}), null);
assert.equal(resolveInjectedWalletProvider({ ethereum: { request() {} } }), null);

const injectedSource = trackingProvider();
const injected = createEip1193ProviderAdapter(injectedSource, {
  id: "injected-test",
  kind: "injected",
  label: "Injected test"
});
assert.equal(injected.metadata.kind, "injected");
assert.equal(injectedSource.requests.length, 0, "adapter construction must not issue RPC requests");
assert.equal(await injected.request({ method: "eth_chainId" }), "0x2105");
assert.deepEqual(injectedSource.requests, [{ method: "eth_chainId" }]);
assert.throws(() => injected.request({ method: "eth_call", params: {} }), /params must be an array/);

let observedAccount = null;
const accountListener = (accounts) => { observedAccount = accounts[0]; };
injected.on("accountsChanged", accountListener);
injectedSource.emit("accountsChanged", ["0x0000000000000000000000000000000000000001"]);
assert.equal(observedAccount, "0x0000000000000000000000000000000000000001");
injected.removeListener("accountsChanged", accountListener);
assert.equal(injectedSource.listeners.get("accountsChanged").size, 0);

const disposedListener = () => {};
injected.on("disconnect", disposedListener);
injected.dispose();
assert.equal(injectedSource.listeners.get("disconnect").size, 0);
assert.throws(() => injected.request({ method: "eth_chainId" }), /adapter is disposed/);

const walletConnectSource = trackingProvider();
let connectorCalls = 0;
const walletConnectConnector = createWalletConnector({
  id: "walletconnect-test",
  kind: "walletconnect",
  label: "WalletConnect test",
  async connect(context) {
    connectorCalls += 1;
    assert.equal(context.reason, "explicit-user-action");
    return walletConnectSource;
  }
});
const walletConnect = await activateWalletConnector(walletConnectConnector, { reason: "explicit-user-action" });
assert.equal(connectorCalls, 1);
assert.equal(walletConnect.metadata.kind, "walletconnect");
assert.equal(walletConnectSource.requests.length, 0, "connector activation must not request accounts or send transactions");

const browserSource = trackingProvider();
const browser = resolveInjectedWalletProvider({ ethereum: browserSource });
assert.equal(browser.metadata.kind, "injected");
assert.equal(browserSource.requests.length, 0);

const alternateSource = trackingProvider();
const metamaskSource = trackingProvider();
metamaskSource.isMetaMask = true;
const multiWalletSource = trackingProvider();
multiWalletSource.providers = [alternateSource, metamaskSource];
const selectedMetaMask = resolveInjectedWalletProvider({ ethereum: multiWalletSource });
assert.equal(await selectedMetaMask.request({ method: "eth_chainId" }), "0x2105");
assert.equal(metamaskSource.requests.length, 1, "MetaMask must be selected from a multi-wallet provider list");
assert.equal(alternateSource.requests.length, 0);
assert.equal(multiWalletSource.requests.length, 0);

assert.deepEqual(normalizeWalletConnectConfig(), {
  enabled: false,
  configured: false,
  projectId: null,
  status: "DISABLED"
});
assert.deepEqual(normalizeWalletConnectConfig({ enabled: true }), {
  enabled: false,
  configured: false,
  projectId: null,
  status: "PROJECT_ID_MISSING"
});
assert.deepEqual(normalizeWalletConnectConfig({ enabled: true, projectId: " project-id " }), {
  enabled: true,
  configured: true,
  projectId: "project-id",
  status: "CONFIGURED"
});

let runtimeLoads = 0;
let runtimeConnects = 0;
const runtimeSource = trackingProvider();
runtimeSource.disconnect = async () => { runtimeSource.disconnected = true; };
const sdkConnector = createWalletConnectConnector({
  config: { enabled: true, projectId: "project-id" },
  metadata: { url: "https://example.invalid" },
  loadRuntime: async () => {
    runtimeLoads += 1;
    return {
      async createWalletConnectProvider(options) {
        runtimeConnects += 1;
        assert.equal(options.projectId, "project-id");
        return runtimeSource;
      }
    };
  }
});
assert.equal(runtimeLoads, 0, "WalletConnect runtime must remain lazy before explicit activation");
await assert.rejects(activateWalletConnector(sdkConnector, { reason: "automatic-startup" }), /explicit user action/);
assert.equal(runtimeLoads, 0);
const sdkProvider = await activateWalletConnector(sdkConnector, { reason: "explicit-user-action" });
assert.equal(runtimeLoads, 1);
assert.equal(runtimeConnects, 1);
assert.equal(sdkProvider.metadata.kind, "walletconnect");
assert.equal(runtimeSource.requests.length, 0, "connector activation must not duplicate account or transaction requests");
await sdkConnector.disconnect();
assert.equal(runtimeSource.disconnected, true);
assert.throws(
  () => createWalletConnectConnector({ config: { enabled: false, projectId: "project-id" } }),
  /WalletConnect is unavailable: DISABLED/
);

console.log("frontend wallet-provider readiness checks: ok");

