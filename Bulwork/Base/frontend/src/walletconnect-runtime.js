import { UniversalProvider } from "@walletconnect/universal-provider";
import qrcode from "qrcode-generator";

export const WALLETCONNECT_RUNTIME_VERSION = "2.26.1";
export const WALLETCONNECT_BASE_CHAIN = Object.freeze({
  id: 8453,
  caipId: "eip155:8453",
  hexId: "0x2105"
});

const REQUIRED_METHODS = Object.freeze(["eth_sendTransaction"]);
const OPTIONAL_METHODS = Object.freeze([
  "eth_accounts",
  "eth_requestAccounts",
  "eth_call",
  "eth_estimateGas",
  "eth_getBalance",
  "eth_getBlockByNumber",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt"
]);
const EVENTS = Object.freeze(["accountsChanged", "chainChanged"]);

function requireText(value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${label} is required`);
  return value.trim();
}

function requireCallback(value, label) {
  if (value !== undefined && typeof value !== "function") throw new TypeError(`${label} must be a function`);
  return value || (() => {});
}

function normalizeMetadata(metadata = {}) {
  return {
    name: requireText(metadata.name || "Factor Cleanroom", "WalletConnect metadata name"),
    description: requireText(
      metadata.description || "Factor clean-room protocol interface",
      "WalletConnect metadata description"
    ),
    url: requireText(metadata.url, "WalletConnect metadata URL"),
    icons: Array.isArray(metadata.icons) ? metadata.icons.filter((icon) => typeof icon === "string" && icon) : []
  };
}

function namespaceEntries(session) {
  return Object.entries(session?.namespaces || {}).filter(([key]) => key === "eip155" || key.startsWith("eip155:"));
}

function baseAccounts(session) {
  const prefix = `${WALLETCONNECT_BASE_CHAIN.caipId}:`;
  const accounts = namespaceEntries(session)
    .flatMap(([, namespace]) => Array.isArray(namespace.accounts) ? namespace.accounts : [])
    .filter((account) => typeof account === "string" && account.startsWith(prefix))
    .map((account) => account.slice(prefix.length));
  return [...new Set(accounts)];
}

function approvedMethods(session) {
  return new Set(namespaceEntries(session).flatMap(([, namespace]) => namespace.methods || []));
}

function validateSession(session) {
  const accounts = baseAccounts(session);
  if (accounts.length === 0) throw new Error("WalletConnect session did not approve a Base account");
  const methods = approvedMethods(session);
  for (const method of REQUIRED_METHODS) {
    if (!methods.has(method)) throw new Error(`WalletConnect session did not approve ${method}`);
  }
  return accounts;
}

export function renderWalletConnectQr(uri) {
  const value = requireText(uri, "WalletConnect URI");
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  return qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true });
}

export async function createWalletConnectProvider({
  projectId,
  metadata,
  onDisplayUri,
  onStatus,
  signal,
  providerFactory = (options) => UniversalProvider.init(options)
} = {}) {
  const normalizedProjectId = requireText(projectId, "WalletConnect projectId");
  const displayUri = requireCallback(onDisplayUri, "WalletConnect display URI callback");
  const status = requireCallback(onStatus, "WalletConnect status callback");
  if (typeof providerFactory !== "function") throw new TypeError("WalletConnect provider factory is required");
  if (signal?.aborted) throw new Error("WalletConnect connection was cancelled");

  status({ phase: "initializing" });
  const universal = await providerFactory({
    projectId: normalizedProjectId,
    metadata: normalizeMetadata(metadata),
    disableProviderPing: true,
    telemetryEnabled: false,
    name: "factor-cleanroom-walletconnect"
  });
  if (!universal || typeof universal.connect !== "function" || typeof universal.request !== "function") {
    throw new TypeError("WalletConnect Universal Provider is invalid");
  }

  const uriListener = (uri) => {
    const normalizedUri = requireText(uri, "WalletConnect URI");
    displayUri({ uri: normalizedUri, svg: renderWalletConnectQr(normalizedUri) });
  };
  universal.on("display_uri", uriListener);

  try {
    if (signal?.aborted) {
      await universal.cleanupPendingPairings?.({ deletePairings: true });
      throw new Error("WalletConnect connection was cancelled");
    }
    let session = universal.session;
    if (!session) {
      status({ phase: "pairing" });
      const connectPromise = universal.connect({
        namespaces: {
          eip155: {
            chains: [WALLETCONNECT_BASE_CHAIN.caipId],
            methods: [...REQUIRED_METHODS],
            events: [...EVENTS],
            rpcMap: {}
          }
        },
        optionalNamespaces: {
          eip155: {
            chains: [WALLETCONNECT_BASE_CHAIN.caipId],
            methods: [...OPTIONAL_METHODS],
            events: [...EVENTS],
            rpcMap: {}
          }
        }
      });
      if (signal) {
        const abortPromise = new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            universal.cleanupPendingPairings?.({ deletePairings: true }).catch(() => {});
            reject(new Error("WalletConnect connection was cancelled"));
          }, { once: true });
        });
        session = await Promise.race([connectPromise, abortPromise]);
      } else {
        session = await connectPromise;
      }
    }
    const accounts = validateSession(session || universal.session);
    status({ phase: "connected", account: accounts[0] });

    const provider = {
      metadata: Object.freeze({ kind: "walletconnect", version: WALLETCONNECT_RUNTIME_VERSION }),
      request(args) {
        if (!args || typeof args !== "object") throw new TypeError("EIP-1193 request arguments are required");
        if (args.method === "eth_chainId") return Promise.resolve(WALLETCONNECT_BASE_CHAIN.hexId);
        if (args.method === "eth_accounts" || args.method === "eth_requestAccounts") {
          return Promise.resolve(baseAccounts(universal.session));
        }
        return universal.request(args, WALLETCONNECT_BASE_CHAIN.caipId);
      },
      on(event, listener) {
        universal.on(event, listener);
        return provider;
      },
      removeListener(event, listener) {
        universal.removeListener(event, listener);
        return provider;
      },
      async disconnect() {
        if (universal.session) await universal.disconnect();
        universal.removeListener("display_uri", uriListener);
        status({ phase: "disconnected" });
      }
    };
    return provider;
  } catch (error) {
    status({ phase: "error", error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    universal.removeListener("display_uri", uriListener);
  }
}
