const PROVIDER_KINDS = new Set(["injected", "walletconnect", "hardware", "synthetic"]);

function requireText(value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${label} is required`);
  return value.trim();
}

function requireProvider(provider) {
  if (!provider || typeof provider !== "object") throw new TypeError("EIP-1193 provider is required");
  for (const method of ["request", "on", "removeListener"]) {
    if (typeof provider[method] !== "function") throw new TypeError(`EIP-1193 provider.${method} is required`);
  }
  return provider;
}

function normalizeMetadata(metadata = {}) {
  const kind = requireText(metadata.kind, "provider kind").toLowerCase();
  if (!PROVIDER_KINDS.has(kind)) throw new TypeError(`unsupported provider kind: ${kind}`);
  const id = requireText(metadata.id, "provider id");
  return Object.freeze({
    id,
    kind,
    label: requireText(metadata.label || id, "provider label")
  });
}

export function createEip1193ProviderAdapter(provider, metadata) {
  const source = requireProvider(provider);
  const providerMetadata = normalizeMetadata(metadata);
  const subscriptions = new Set();
  let disposed = false;

  const ensureActive = () => {
    if (disposed) throw new Error("EIP-1193 provider adapter is disposed");
  };

  const adapter = {
    metadata: providerMetadata,
    request(args) {
      ensureActive();
      if (!args || typeof args !== "object") throw new TypeError("EIP-1193 request arguments are required");
      const method = requireText(args.method, "EIP-1193 request method");
      if (args.params !== undefined && !Array.isArray(args.params)) {
        throw new TypeError("EIP-1193 request params must be an array");
      }
      return source.request.call(source, args.params === undefined ? { method } : { method, params: args.params });
    },
    on(event, listener) {
      ensureActive();
      const normalizedEvent = requireText(event, "provider event");
      if (typeof listener !== "function") throw new TypeError("provider event listener is required");
      source.on.call(source, normalizedEvent, listener);
      subscriptions.add(Object.freeze({ event: normalizedEvent, listener }));
      return adapter;
    },
    removeListener(event, listener) {
      ensureActive();
      const normalizedEvent = requireText(event, "provider event");
      if (typeof listener !== "function") throw new TypeError("provider event listener is required");
      source.removeListener.call(source, normalizedEvent, listener);
      for (const subscription of subscriptions) {
        if (subscription.event === normalizedEvent && subscription.listener === listener) subscriptions.delete(subscription);
      }
      return adapter;
    },
    dispose() {
      if (disposed) return;
      for (const subscription of subscriptions) {
        source.removeListener.call(source, subscription.event, subscription.listener);
      }
      subscriptions.clear();
      disposed = true;
    }
  };
  return Object.freeze(adapter);
}

export function resolveInjectedWalletProvider(scope = globalThis) {
  if (!scope?.ethereum) return null;
  try {
    const providers = Array.isArray(scope.ethereum.providers) ? scope.ethereum.providers : [];
    const provider = providers.find((candidate) => candidate?.isMetaMask === true) || scope.ethereum;
    return createEip1193ProviderAdapter(provider, {
      id: "browser-injected",
      kind: "injected",
      label: "Browser wallet"
    });
  } catch {
    return null;
  }
}

export function createWalletConnector({ id, kind, label, connect, disconnect = null }) {
  const metadata = normalizeMetadata({ id, kind, label });
  if (typeof connect !== "function") throw new TypeError("wallet connector connect function is required");
  if (disconnect !== null && typeof disconnect !== "function") {
    throw new TypeError("wallet connector disconnect must be a function");
  }
  return Object.freeze({ ...metadata, connect, disconnect });
}

export async function activateWalletConnector(connector, context = {}) {
  if (!connector || typeof connector.connect !== "function") throw new TypeError("wallet connector is required");
  const provider = await connector.connect(context);
  return createEip1193ProviderAdapter(provider, connector);
}

export function normalizeWalletConnectConfig(config = {}) {
  const enabled = config.enabled === true;
  const projectId = typeof config.projectId === "string" ? config.projectId.trim() : "";
  const configured = projectId !== "";
  return Object.freeze({
    enabled: enabled && configured,
    configured,
    projectId: enabled && configured ? projectId : null,
    status: enabled ? (configured ? "CONFIGURED" : "PROJECT_ID_MISSING") : "DISABLED"
  });
}

export function createWalletConnectConnector({
  config,
  metadata,
  onDisplayUri,
  onStatus,
  loadRuntime = () => import("../vendor/walletconnect-runtime.js")
} = {}) {
  const walletConnect = normalizeWalletConnectConfig(config);
  if (!walletConnect.enabled) throw new Error(`WalletConnect is unavailable: ${walletConnect.status}`);
  if (typeof loadRuntime !== "function") throw new TypeError("WalletConnect runtime loader is required");
  let activeProvider = null;

  return createWalletConnector({
    id: "walletconnect",
    kind: "walletconnect",
    label: "WalletConnect",
    async connect(context = {}) {
      if (context.reason !== "explicit-user-action") {
        throw new Error("WalletConnect requires an explicit user action");
      }
      const runtime = await loadRuntime();
      if (typeof runtime?.createWalletConnectProvider !== "function") {
        throw new TypeError("WalletConnect runtime is invalid");
      }
      activeProvider = await runtime.createWalletConnectProvider({
        projectId: walletConnect.projectId,
        metadata,
        onDisplayUri,
        onStatus,
        signal: context.signal
      });
      return activeProvider;
    },
    async disconnect() {
      if (typeof activeProvider?.disconnect === "function") await activeProvider.disconnect();
      activeProvider = null;
    }
  });
}

