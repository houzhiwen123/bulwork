import { verifyDirectExit } from "./keeper-exit.js";
import { currentMarket,fetchMarket,capacityText,statsHtml,feeHtml,singleInput,ensureQuote,recheckSingle,previewHtml } from "./keeper-display.js";
import { checkFee } from "./keeper-market.js";
import { createPairPanel, keeperRows, fillKeeperInputs } from "./pair-panel.js";
import { KEEPER_PUBLIC_SURFACE, ROUTES, TARGET_SNAPSHOT, assetForRoute, normalizeRoute } from "./model.js";
import { BASE_CHAIN, applySlippageBps, buildExecutionPlan, buildSingleAssetUsdPlan, buildFixedTermRedemptionPlan, createWalletClient, providerErrorMessage } from "./wallet.js";
import {
  activateWalletConnector,
  createWalletConnectConnector,
  createWalletConnector,
  resolveInjectedWalletProvider
} from "./wallet-provider.js";
import {
  readTransactionJournal,
  transactionBlocksSubmission,
  transactionNeedsPolling,
  transactionExplorerHref,
  transactionStatusMessage,
  upsertTransactionRecord,
  writeTransactionJournal
} from "./transaction-journal.js";
import {
  buildAssetHistory,
  formatExposure,
  formatPercent,
  trailingJuniorExposure,
  trailingSeniorYieldPercent
} from "./chart-data.js";

const app = document.querySelector("#app");
const injectedWalletConnector = globalThis.ethereum ? createWalletConnector({
  id: "browser-injected",
  kind: "injected",
  label: "Browser wallet",
  async connect() {
    return globalThis.ethereum;
  }
}) : null;
let activeWalletProvider = resolveInjectedWalletProvider(globalThis);
let activeWalletConnector = activeWalletProvider ? injectedWalletConnector : null;
let walletClient = createWalletClient(activeWalletProvider);
let walletConnectors = injectedWalletConnector ? [injectedWalletConnector] : [];
let walletEventSubscriptions = [];
let walletConnectionAbort = null;
let state = {
  route: normalizeRoute(location.pathname),
  chartRange: "ALL",
  panel: "overview",
  tradeDirection: "mint",
  tradePath: "direct",
  quoteAmount: "",
  quotePerpAmount: "",
  quote: null,
  quoteError: null,
  quoteLoading: false,
  quoteNonce: 0,
  runtime: { connected: false, loading: true, reason: "LOADING" },
  history: { connected: false, loading: true, reason: "LOADING", events: [] },
  config: { connected: false, loading: true, transactionMode: "preview", reason: "LOADING" },
  wallet: {
    status: walletClient ? "disconnected" : "unavailable",
    connectorId: activeWalletConnector?.id || null,
    account: null,
    chainId: null,
    balances: null,
    error: null
  },
  walletConnection: { pickerOpen: false, phase: "idle", connectorId: null, qrSvg: null },
  slippageBps: "50",
  maxIters: "1",
  transaction: { phase: "idle", plan: null, hash: null, message: null, error: null },
  transactionJournal: { status: "IDLE", records: [] },
  fixedTermRedemption: { phase: "closed", plan: null, hash: null, error: null },
  keeperOrder: {
    product: null,
    amount: "",
    quote: null,
    quoteLoading: false,
    quoteError: null,
    quoteNonce: 0,
    phase: "closed",
    plan: null,
    txPhase: "idle",
    hash: null,
    error: null
  }
};

const esc = (value) => String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);

function evidenceBadge(label = "TARGET-CONFIRMED") {
  const tone = label.includes("UNKNOWN") ? "unknown" : label.includes("LOCAL") ? "local" : "confirmed";
  return `<span class="evidence evidence--${tone}">${esc(label)}</span>`;
}

function sparkline(points, tone = "violet") {
  if (points.length < 2) return `<p class="chart" role="status">Local history unavailable</p>`;
  const width = 680;
  const height = 260;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points.map((point, index) => {
    const x = 24 + (index * (width - 48)) / (points.length - 1);
    const y = height - 28 - ((point - min) / span) * (height - 70);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return `<svg class="chart chart--${tone}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Historical research chart">
    <defs><linearGradient id="fill-${tone}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-opacity=".26"/><stop offset="1" stop-opacity="0"/></linearGradient></defs>
    <g class="grid"><path d="M24 54H656M24 118H656M24 182H656M24 232H656"/></g>
    <polygon class="area" points="24,232 ${coords} 656,232" fill="url(#fill-${tone})"/>
    <polyline class="line" points="${coords}"/>
    <circle class="last" cx="${coords.split(" ").at(-1).split(",")[0]}" cy="${coords.split(" ").at(-1).split(",")[1]}" r="6"/>
  </svg>`;
}

function assetPresentation(asset) {
  const available = state.history.connected && state.history.events.length > 0;
  const currentVm = state.runtime.connected ? formatExposure(Number(state.runtime.state.jrVmWad) / 1e18) : "—";
  if (!available) return { ...asset, points: [], metricValue: asset.slug === "junior" ? currentVm : "—",
    sevenDayValue: "—", dataClassification: "LOCAL HISTORY UNAVAILABLE" };
  const history = buildAssetHistory(state.history.events, state.chartRange, state.history.asOfTimestamp);
  if (asset.slug === "junior") {
    const current = history.junior.at(-1) ?? null;
    const sevenDay = trailingJuniorExposure(state.history.events, state.history.asOfTimestamp);
    return {
      ...asset,
      metricValue: state.runtime.connected ? currentVm : formatExposure(current),
      sevenDayValue: formatExposure(sevenDay),
      chartTarget: asset.chartTarget,
      points: history.junior,
      dataClassification: "LOCAL-CLEANROOM HISTORY / TARGET-DERIVED CANDIDATE"
    };
  }
  const currentFunding = history.senior.at(-1) ?? null;
  const sevenDayYield = trailingSeniorYieldPercent(state.history.events, state.history.asOfTimestamp);
  return {
    ...asset,
    metricValue: formatPercent(currentFunding),
    sevenDayValue: formatPercent(sevenDayYield),
    points: history.senior,
    dataClassification: "LOCAL-CLEANROOM HISTORY / TARGET-BLACK-BOX FORMULA"
  };
}

function transactionModeEnabled() {
  return state.config.connected && state.config.transactionMode === "enabled";
}

function targetWalletChain() {
  return state.config.walletChain || BASE_CHAIN;
}

function targetWalletChainId() {
  return Number(targetWalletChain().id);
}

function targetWalletChainLabel() {
  return targetWalletChainId() === BASE_CHAIN.id ? "BASE" : "LOCAL DEVNET";
}

let transactionJournalTimer = null;
let transactionJournalSyncing = false;
let transactionSubmissionInFlight = false;

function journalStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function journalBinding() {
  if (!state.wallet.account || state.wallet.chainId !== targetWalletChainId()) return null;
  return {
    chainId: state.wallet.chainId,
    account: state.wallet.account,
    deploymentId: state.config.deploymentId
  };
}

function currentTransactionRecords() {
  const binding = journalBinding();
  if (!binding) return state.transactionJournal.records || [];
  const stored = readTransactionJournal(journalStorage(), binding);
  return stored.status === "LOADED" ? stored.records : state.transactionJournal.records || [];
}

function latestTransactionRecord({ activeOnly = false } = {}) {
  return currentTransactionRecords().find((record) => !activeOnly || transactionBlocksSubmission(record)) || null;
}

function activeTransactionRecord() {
  return latestTransactionRecord({ activeOnly: true });
}

function transactionSubmissionLocked() {
  return transactionSubmissionInFlight || Boolean(activeTransactionRecord());
}

function transactionPhaseFromRecord(record) {
  if (record.status === "CONFIRMED") return "confirmed";
  if (record.status === "REVERTED") return "reverted";
  if (record.status === "REPLACED") return "replaced";
  if (record.status === "REORGED") return "reorged";
  if (record.status === "RPC_UNAVAILABLE") return "rpc-unavailable";
  return record.kind === "approval" ? "approval-pending" : "transaction-pending";
}

function persistTransactionRecord(record) {
  const binding = journalBinding();
  if (!binding || !record) return;
  const stored = readTransactionJournal(journalStorage(), binding);
  const baseRecords = stored.status === "LOADED" ? stored.records : state.transactionJournal.records || [];
  const records = upsertTransactionRecord(baseRecords, record, binding);
  const persisted = writeTransactionJournal(journalStorage(), binding, records);
  state.transactionJournal = { status: persisted ? "LOADED" : "UNAVAILABLE", records };
  if (transactionNeedsPolling(record)) scheduleTransactionJournalSync();
}

function scheduleTransactionJournalSync() {
  if (transactionJournalTimer !== null) clearTimeout(transactionJournalTimer);
  transactionJournalTimer = null;
  if (!state.transactionJournal.records.some(transactionNeedsPolling)) return;
  transactionJournalTimer = setTimeout(() => {
    reconcileTransactionJournal();
  }, 4_000);
}

async function reconcileTransactionJournal() {
  const binding = journalBinding();
  if (!walletClient || !binding || transactionJournalSyncing) return;
  transactionJournalSyncing = true;
  try {
    const loaded = readTransactionJournal(journalStorage(), binding);
    const before = new Map(loaded.records.map((record) => [record.hash, record.status]));
    const records = [];
    let confirmedNow = false;
    for (const record of loaded.records) {
      const next = transactionNeedsPolling(record)
        ? await walletClient.inspectTransaction(record)
        : record;
      if (next.status === "CONFIRMED" && before.get(next.hash) !== "CONFIRMED") confirmedNow = true;
      records.push(next);
    }
    const persisted = writeTransactionJournal(journalStorage(), binding, records);
    state.transactionJournal = { status: persisted ? loaded.status : "UNAVAILABLE", records };
    const latest = records.find((record) => record.kind === "protocol") || records[0];
    if (latest && (state.transaction.phase === "idle" || state.transaction.hash === latest.hash)) {
      state.transaction = {
        ...state.transaction,
        phase: transactionPhaseFromRecord(latest),
        hash: latest.hash,
        message: transactionStatusMessage(latest),
        error: latest.error
      };
    }
    render();
    if (confirmedNow) await Promise.all([refreshBalances(), hydrateRuntime()]);
  } catch (error) {
    state.transactionJournal = { ...state.transactionJournal, status: "ERROR" };
    state.wallet.error = providerErrorMessage(error);
    render();
  } finally {
    transactionJournalSyncing = false;
    scheduleTransactionJournalSync();
  }
}

function walletLabel() {
  if (!transactionModeEnabled()) return "CONNECT";
  if (state.wallet.status === "connecting") return "CONNECTING…";
  if (!state.wallet.account) return walletClient || walletConnectors.length > 0 ? "CONNECT" : "NO WALLET";
  if (state.wallet.chainId !== targetWalletChainId()) return `SWITCH TO ${targetWalletChainLabel()}`;
  return shortAddress(state.wallet.account);
}

function walletControl() {
  if (!transactionModeEnabled()) return `<span class="connect-display" aria-disabled="true">CONNECT</span>`;
  const action = state.wallet.account && state.wallet.chainId !== targetWalletChainId() ? "switch-network" : "connect";
  const disabled = (!walletClient && walletConnectors.length === 0) || state.wallet.status === "connecting";
  return `<button class="connect-display connect-button" type="button" data-action="${action}" ${disabled ? "disabled" : ""} data-testid="wallet-button">${walletLabel()}</button>`;
}

function walletConnectionModal() {
  const connection = state.walletConnection;
  if (!connection.pickerOpen && !connection.qrSvg && !["initializing", "pairing"].includes(connection.phase)) return "";
  const pairing = connection.qrSvg
    ? `<div class="wallet-connect-qr" data-testid="walletconnect-qr">${connection.qrSvg}</div><p>Scan with a disposable WalletConnect-compatible wallet. No signature or transaction is requested by connection alone.</p>`
    : connection.phase === "initializing"
      ? `<div class="wallet-connect-loading" role="status">Initializing the reviewed WalletConnect provider…</div>`
      : `<div class="wallet-connector-list">${walletConnectors.map((connector) => `<button type="button" data-action="wallet-select" data-value="${esc(connector.id)}"><b>${esc(connector.label)}</b><span>${connector.kind === "walletconnect" ? "QR / MOBILE" : "BROWSER EXTENSION"}</span></button>`).join("")}</div>`;
  return `<div class="keeper-modal-backdrop wallet-connect-backdrop" data-testid="wallet-connect-modal">
    <section class="keeper-modal wallet-connect-modal" role="dialog" aria-modal="true" aria-labelledby="wallet-connect-title">
      <header><h2 id="wallet-connect-title">Connect wallet</h2><button type="button" data-action="wallet-cancel" aria-label="Cancel wallet connection">×</button></header>
      <div class="keeper-modal-body"><p class="eyebrow">BASE · EXPLICIT USER ACTION</p>${pairing}<small class="wallet-connect-notice">WalletConnect 2.26.1 · Portions © 2025 Reown, Inc. All Rights Reserved</small></div>
    </section>
  </div>`;
}

function walletErrorBanner() {
  if (!transactionModeEnabled() || !state.wallet.error) return "";
  return `<aside class="wallet-error" role="alert" data-testid="wallet-error-banner">
    <strong>WALLET REQUEST FAILED</strong>
    <span>${esc(state.wallet.error)}</span>
  </aside>`;
}

function transactionRecoveryBanner() {
  if (!transactionModeEnabled() || !state.wallet.account || state.wallet.chainId !== targetWalletChainId()) return "";
  const record = activeTransactionRecord() || latestTransactionRecord();
  if (!record) return "";
  const locked = transactionBlocksSubmission(record);
  const tone = record.status === "CONFIRMED"
    ? "confirmed"
    : ["REVERTED", "REPLACED"].includes(record.status) ? "failed" : "attention";
  const hash = transactionHashMarkup(record.hash);
  return `<aside class="transaction-recovery transaction-recovery--${tone}" role="status" data-testid="transaction-recovery-banner" data-status="${esc(record.status)}" data-locked="${locked ? "true" : "false"}">
    <div><strong>${transactionPhaseLabel(transactionPhaseFromRecord(record))}</strong><span>${locked ? "SUBMISSION LOCKED" : "JOURNAL RECOVERED"}</span></div>
    <p>${esc(transactionStatusMessage(record))}</p>${hash}
  </aside>`;
}

function transactionHashMarkup(hash, className = "") {
  const classes = className ? ` class="${esc(className)}"` : "";
  const href = transactionExplorerHref(state.config.explorerUrl, hash);
  if (!href) return `<span${classes} data-explorer-unavailable="true">${shortAddress(hash)}</span>`;
  return `<a${classes} href="${esc(href)}" target="_blank" rel="noreferrer">${shortAddress(hash)} ↗</a>`;
}

function shell(content) {
  const nav = ROUTES.map((item) => {
    const active = state.route === item.path || (item.path === "/keepers" && state.route.startsWith("/keepers/"));
    return `<a class="nav-link ${active ? "is-active" : ""}" href="${item.path}" data-route="${item.path}" aria-label="${item.label}" title="${item.label}"><span>${item.icon}</span><em>${item.label}</em></a>`;
  }).join("");
  return `<div class="app-shell" data-runtime="${state.runtime.connected ? "LOCAL-CLEANROOM RPC" : "DISCONNECTED"}" data-runtime-status="${esc(state.runtime.reason || (state.runtime.connected ? "CONNECTED" : "UNKNOWN"))}" data-transaction-mode="${transactionModeEnabled() ? "enabled" : "preview"}" data-transaction-locked="${transactionSubmissionLocked() ? "true" : "false"}">
    <div class="network-bar"><span class="live-dot"></span><span>Network <strong>${targetWalletChainLabel()} </strong></span><span class="rocket">⌁</span><span class="telegram">（clean-room deployment）</span><span class="network-meta">${transactionModeEnabled() ? "TRANSACTION MODE" : "SAFE PREVIEW"}</span></div>
    <aside class="sidebar">
      <a class="side-mark" href="/" data-route="/" aria-label="Markets"><span>◇</span></a>
      <nav>${nav}</nav>
    </aside>
    <header class="topbar">
      <div class="brand-wrap"><button class="mobile-menu" type="button" aria-label="Open navigation">☰</button><a class="brand" href="/" data-route="/"><b>F</b><i>·</i><span>actor</span><small>⌄</small></a></div>
      <div class="topbar-actions"><span class="claude-link" aria-disabled="true"><b>✣</b> Ask Claude</span>${walletControl()}</div>
    </header>
    <main class="content">${walletErrorBanner()}${transactionRecoveryBanner()}${content}</main>
    ${walletConnectionModal()}
  </div>`;
}

function historySourceLabel() {
  if (!state.history.connected || !state.history.events.length) return "Local history unavailable";
  const timestamp = Number(state.history.events.at(-1).blockTimestamp) * 1000;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? "History through " + date.toISOString() : "History date unavailable";
}

function marketsPage() {
  const description = (asset) => asset.slug === "junior"
    ? "Buy-and-hold leverage. cbBTC Junior provides <u>Kelly-optimized</u> BTC exposure suitable for long-duration allocation."
    : "Cash-and-carry yield. cbBTC Senior is a stable asset that is first-loss protected by cbBTC Junior. It <u>harvests yield</u> from demand for leverage.";
  const card = (asset) => `<article class="market-card market-card--${asset.tone}">
    <header class="market-card-head">
      <div class="asset-ident"><div class="asset-icon"><span></span><span></span><span></span><span></span></div><div class="market-copy"><div class="title-row"><h2>${asset.title}</h2><span class="tag">${asset.badge}</span></div><p>${description(asset)}</p></div></div>
      <a class="primary-button" href="/${asset.slug}" data-route="/${asset.slug}">VIEW ASSET</a>
    </header>
    <div class="market-card-body">
      <div class="market-stats"><div class="market-metric"><small>${asset.metricLabel}</small><strong>${asset.metricValue}</strong></div><div class="market-metric"><small>7D ${asset.metricLabel === "APY" ? "ANNUALIZED YIELD" : "EXPOSURE"}</small><strong>${asset.sevenDayValue}</strong></div></div>
      <div class="market-chart"><div class="chart-label"><strong>${asset.chartTitle}</strong><span>${asset.chartTarget || asset.metricValue}</span></div>${sparkline(asset.points, asset.tone)}</div>
    </div>
  </article>`;
  return shell(`<section class="markets-grid" data-testid="markets-page"><div class="page-head page-head--plain"><h1>Markets</h1><small>${esc(historySourceLabel())}</small></div><div class="market-list">${card(assetPresentation(TARGET_SNAPSHOT.junior))}${card(assetPresentation(TARGET_SNAPSHOT.senior))}</div></section>`);
}

// Display valuation uses the same snapshot's price, reserve and supply.
// A missing or invalid input must never look like a zero-dollar quote.
function localValue(asset, unitPrice = false) {
  const snapshot = state.runtime.connected && state.runtime.state;
  if (!snapshot || (!unitPrice && state.tradePath !== "direct")) return "—";
  try {
    const raw = unitPrice ? 100000000n : BigInt(parseDecimalToUnits(state.quoteAmount,8));
    const price = BigInt(snapshot.underlyingPriceWad);
    if (!raw || price <= 0n) return "—";
    let usdWad = raw * price;
    if (unitPrice || state.tradeDirection === "redeem") {
      const prefix = asset.slug === "senior" ? "sr" : "jr";
      const reserve = BigInt(snapshot[prefix+"ReserveValue"]);
      const supply = BigInt(snapshot[prefix+"TotalSupply"]);
      if (reserve <= 0n || supply <= 0n) return "—";
      usdWad = usdWad * reserve / supply;
    }
    const cents = usdWad / (10n ** 24n);
    return cents ? "$" + (cents/100n) + "." + String(cents%100n).padStart(2,"0") : "<$0.01";
  } catch { return "—"; }
}

function tradeContext(asset) {
  const isMint = state.tradeDirection === "mint";
  if (state.tradePath === "direct") {
    return {
      inputSymbol: isMint ? "cbBTC" : asset.symbol,
      outputSymbol: isMint ? asset.symbol : "cbBTC",
      inputDecimals: 8
    };
  }
  if (state.tradePath === "vault") {
    return {
      inputSymbol: isMint ? "cbBTC MAX" : `${asset.symbol} NOTES`,
      outputSymbol: isMint ? "VAULT NOTES" : "cbBTC + PERP",
      inputDecimals: isMint ? 8 : 18
    };
  }
  return {
    inputSymbol: isMint ? "cbBTC" : `${asset.symbol} NOTES`,
    outputSymbol: isMint ? "VAULT NOTES" : "cbBTC",
    inputDecimals: isMint ? 8 : 18
  };
}

function hasQuoteInput() {
  const pairMint = state.tradePath === "vault" && state.tradeDirection === "mint";
  return state.quoteAmount !== "" || (pairMint && state.quotePerpAmount !== "");
}

function quotePrimary(asset) {
  if (state.quoteLoading) return "…";
  if (!state.quote?.fields) return "—";
  const fields = state.quote.fields;
  if (state.tradePath === "direct") {
    if (state.tradeDirection === "mint") return formatExactUnits(asset.slug === "senior" ? fields.srOut : fields.jrOut, 8);
    return formatExactUnits(fields.underlyingOut, 8);
  }
  if (state.tradeDirection === "mint") return formatExactUnits(fields.notesOut, 18);
  if (state.tradePath === "vault") return `${formatUnits(fields.underlyingOut, 8)} + ${formatUnits(fields.perpOut, 8)}`;
  return formatExactUnits(fields.underlyingOut, 8);
}

function quoteExplanation() {
  if (!state.runtime.connected) {
    return `本地运行时不可用（${esc(state.runtime.reason || "UNKNOWN")}）；不会连接目标合约。`;
  }
  if (state.quoteLoading) return "正在对本地部署执行只读 eth_call…";
  if (state.quoteError) return `报价失败：${esc(state.quoteError)}`;
  if (!state.quote) return "输入金额后生成真实 calldata，并只读模拟本地合约。";
  if (state.quote.simulation.status === "REVERT") {
    return `模拟回滚 ${state.quote.simulation.selector}；通常表示研究地址缺少余额、授权或当前状态不允许。`;
  }
  if (state.tradePath === "vault" && state.tradeDirection === "mint") {
    const limitMode = state.quote.limits?.perpUnlimited ? "Perp 上限留空（MAX）" : `Perp 上限 ${formatUnits(state.quote.limits?.perpMax || 0, 8)}`;
    const leg = state.quote.limits?.limitingLeg || "UNKNOWN";
    const availability = state.quote.availability?.status || "UNKNOWN";
    return `实际使用 ${formatUnits(state.quote.fields.underlyingIn, 8)} cbBTC，并需要 ${formatUnits(state.quote.fields.perpIn, 8)} Perp；${limitMode}；限制腿 ${leg}；余额 ${availability}。`;
  }
  if (state.tradePath === "vault" && state.tradeDirection === "redeem") {
    return `篮子输出：${formatUnits(state.quote.fields.underlyingOut, 8)} cbBTC + ${formatUnits(state.quote.fields.perpOut, 8)} Perp。`;
  }
  if (state.tradePath === "direct") {
    const side = state.route === "/senior" ? "sr" : "jr";
    return `报价模拟成功。总费率 ${formatPercentWad(state.quote.fields[`${side}TotalFee`])}。请核对最低到账数量。`;
  }
  return "模拟成功；结果由本地合约 eth_call 返回，未提交交易。";
}

function pauseNotice(asset) {
  if (!state.runtime.connected) return "";
  const flags = [];
  if (state.runtime.state?.userOpsPaused) flags.push("USER_OPS_PAUSED");
  if (state.runtime.state?.systemOpsPaused) flags.push("SYSTEM_OPS_PAUSED");
  if (state.runtime.vaults?.[asset.slug]?.paused) flags.push("VAULT_PAUSED");
  if (flags.length === 0) return "";
  return `<div class="trade-pause" data-testid="pause-warning"><strong>LOCAL PAUSE STATE</strong><span>${flags.join(" · ")}</span></div>`;
}

function quoteTrace() {
  if (!state.quote) return "";
  const boundary = state.quote.boundary
    ? `<div><dt>minOut</dt><dd>${esc(state.quote.boundary.minOut)}</dd></div><div><dt>minOut exact</dt><dd>${esc(state.quote.boundary.exact.status)}</dd></div><div><dt>minOut + 1</dt><dd>${esc(state.quote.boundary.plusOne.status)}${state.quote.boundary.plusOne.selector ? ` · ${esc(state.quote.boundary.plusOne.selector)}` : ""}</dd></div>`
    : "";
  const limits = state.quote.limits
    ? `<div><dt>Underlying max</dt><dd>${esc(state.quote.limits.underlyingMax)}</dd></div><div><dt>Perp max</dt><dd>${state.quote.limits.perpUnlimited ? "MAX UINT256" : esc(state.quote.limits.perpMax)}</dd></div><div><dt>Limiting leg</dt><dd>${esc(state.quote.limits.limitingLeg || "UNKNOWN")}</dd></div>`
    : "";
  const availability = state.quote.availability
    ? `<div><dt>Balance evidence</dt><dd>${esc(state.quote.availability.classification)}</dd></div><div><dt>Availability</dt><dd>${esc(state.quote.availability.status)}</dd></div><div><dt>Underlying balance / required</dt><dd>${esc(state.quote.availability.underlyingBalance)} / ${esc(state.quote.availability.underlyingRequired)}</dd></div><div><dt>Perp balance / required</dt><dd>${esc(state.quote.availability.perpBalance)} / ${esc(state.quote.availability.perpRequired)}</dd></div>`
    : "";
  return `<details class="quote-trace" data-testid="quote-trace"><summary>CALLDATA / REVERT PREVIEW</summary><dl><div><dt>Evidence</dt><dd>${esc(state.quote.classification)}</dd></div><div><dt>Path</dt><dd>${esc(state.quote.path.toUpperCase())}</dd></div><div><dt>Target</dt><dd>${shortAddress(state.quote.target)}</dd></div><div><dt>Status</dt><dd>${esc(state.quote.simulation.status)}</dd></div><div><dt>Selector</dt><dd>${esc(state.quote.simulation.selector || state.quote.calldata.slice(0, 10))}</dd></div>${limits}${availability}${boundary}</dl><code>${esc(state.quote.calldata)}</code></details>`;
}

function transactionPhaseLabel(phase = state.transaction.phase) {
  const labels = {
    idle: "READY",
    review: "REVIEW REQUIRED",
    "approval-signature": "APPROVAL SIGNATURE",
    "approval-pending": "APPROVAL PENDING",
    "approval-confirmed": "APPROVAL CONFIRMED",
    "approval-skipped": "ALLOWANCE READY",
    simulation: "FINAL SIMULATION",
    "transaction-signature": "TRANSACTION SIGNATURE",
    "transaction-pending": "TRANSACTION PENDING",
    reorged: "REORG DETECTED",
    replaced: "TRANSACTION REPLACED",
    reverted: "TRANSACTION REVERTED",
    "rpc-unavailable": "RPC UNAVAILABLE",
    confirmed: "CONFIRMED",
    failed: "FAILED"
  };
  return labels[phase] || phase.toUpperCase();
}

function directRedeemFeeRows(asset) {
  if (state.tradePath !== "direct" || state.tradeDirection !== "redeem" || !state.quote?.fields) return "";
  const prefix = asset.slug === "senior" ? "sr" : "jr";
  const total = BigInt(state.transaction.plan?.quotedFeeWad ?? state.quote.fields[`${prefix}TotalFee`]);
  const protocol = BigInt(state.transaction.plan?.quotedProtocolFeeWad ?? state.quote.fields[`${prefix}ProtocolFee`]);
  const flash = total > protocol ? total - protocol : 0n;
  return `<div><dt>Fees</dt><dd>${formatPercentWad(total)}</dd></div><div><dt>Protocol</dt><dd>${formatPercentWad(protocol)}</dd></div><div><dt>Flash</dt><dd>${formatPercentWad(flash)}</dd></div>`;
}

function transactionReview(asset) {
  const plan = state.transaction.plan;
  if (!transactionModeEnabled() || (!plan && state.transaction.phase === "idle")) return "";
  const approvalRows = plan?.approvals?.length
    ? plan.approvals.map((item) => `<li><span>${esc(item.symbol)}</span><b>${shortAddress(item.spender)}</b></li>`).join("")
    : `<li><span>Approvals</span><b>NONE</b></li>`;
  const hash = state.transaction.hash ? transactionHashMarkup(state.transaction.hash, "transaction-hash") : "";
  return `<section class="transaction-review" data-testid="transaction-review">
    <div class="transaction-review-head"><span>${transactionPhaseLabel()}</span>${hash}</div>
    ${plan ? `<dl><div><dt>Expected</dt><dd>${state.tradePath === "vault" ? quotePrimary(asset) : `${formatExactUnits(plan.expectedOut, state.tradeDirection === "redeem" || state.tradePath === "direct" ? 8 : 18)} ${esc(tradeContext(asset).outputSymbol)}`}</dd></div><div><dt>Minimum ${esc(tradeContext(asset).outputSymbol)} to receive</dt><dd>${plan.minJr != null ? formatExactUnits(plan.minOut,8) + " cbBTC + " + formatExactUnits(plan.minJr,8) + " JR" : plan.protection === "ONCHAIN_MIN_OUT" ? formatExactUnits(plan.minOut, state.tradeDirection === "redeem" || state.tradePath === "direct" ? 8 : 18) : "NOT IN VAULT ABI"}</dd></div>${directRedeemFeeRows(asset)}<div><dt>Protection</dt><dd>${esc(plan.protection)}</dd></div></dl><ul>${approvalRows}</ul>` : ""}
    ${state.transaction.message ? `<p>${esc(state.transaction.message)}</p>` : ""}
    ${state.transaction.error ? `<p class="transaction-error">${esc(state.transaction.error)}</p>` : ""}
    ${state.transaction.phase === "review" ? `<div class="transaction-actions"><button type="button" data-action="cancel-transaction">CANCEL</button><button type="button" data-action="confirm-transaction">CONFIRM IN WALLET${state.tradePath === "direct" && state.tradeDirection === "redeem" && plan?.quotedFeeWad !== undefined ? " · " + formatPercentWad(plan.quotedFeeWad) + " FEE" : ""}</button></div>` : ""}
  </section>`;
}

function transactionButton() {
  if (!transactionModeEnabled()) return "";
  if (!walletClient) return `<button class="primary-button is-disabled" type="button" disabled>INSTALL WALLET</button>`;
  if (!state.wallet.account) return `<button class="primary-button" type="button" data-action="connect" data-testid="submit-button">CONNECT WALLET</button>`;
  if (state.wallet.chainId !== targetWalletChainId()) return `<button class="primary-button" type="button" data-action="switch-network" data-testid="submit-button">SWITCH TO ${targetWalletChainLabel()}</button>`;
  const active = activeTransactionRecord();
  const locked = transactionSubmissionInFlight || Boolean(active);
  const busy = !["idle", "review", "confirmed", "failed"].includes(state.transaction.phase);
  const validOutput = state.tradeDirection !== "mint" || state.tradePath !== "vault" || BigInt(state.quote?.fields?.notesOut || 0) > 0n;
  const enabled = Boolean(state.quote?.fields) && validOutput && !state.quoteLoading && !busy && !locked;
  const label = active
    ? transactionPhaseLabel(transactionPhaseFromRecord(active))
    : transactionSubmissionInFlight ? "WALLET REQUEST ACTIVE" : busy ? transactionPhaseLabel() : "REVIEW TRANSACTION";
  return `<button class="primary-button ${enabled ? "" : "is-disabled"}" type="button" data-action="review-transaction" data-testid="submit-button" ${enabled ? "" : "disabled"}>${label}</button>`;
}

function tradeCard(asset) {
  const isMint = state.tradeDirection === "mint";
  const context = tradeContext(asset);
  const showPairLimit = state.tradePath === "vault" && isMint;
  const showRedeemPercentages = !isMint && state.tradePath === "direct";
  const primaryLabel = state.quoteLoading ? "SIMULATING…" : hasQuoteInput() ? "PREVIEW QUOTE" : "ENTER AN AMOUNT";
  const output = hasQuoteInput() ? quotePrimary(asset) : "0.00";
  return `<aside class="trade-card" aria-label="Protocol transaction form" data-testid="trade-card">
    ${pauseNotice(asset)}
    ${showRedeemPercentages ? `<div class="trade-percentages" data-testid="trade-percent-controls">${[25, 50, 75, 100].map((percent) => `<button type="button" data-action="trade-percent" data-value="${percent}" ${tradeInputBalance(asset) === 0n ? "disabled" : ""}>${percent === 100 ? "MAX" : `${percent}%`}</button>`).join("")}</div>` : ""}
    <label><span>SEND</span><input inputmode="decimal" placeholder="0.0" value="${esc(state.quoteAmount)}" data-amount data-testid="amount-input" /><b>${context.inputSymbol}</b><small data-local-value>${esc(localValue(asset))}</small></label>
    ${showPairLimit ? `<label class="pair-limit"><span>PAIR LIMIT · BLANK = MAX</span><input inputmode="decimal" placeholder="MAX" value="${esc(state.quotePerpAmount)}" data-perp-amount data-testid="perp-input" /><b>${asset.symbol} MAX</b></label>` : ""}
    <button class="trade-arrow" type="button" data-action="direction" data-value="${isMint ? "redeem" : "mint"}" aria-label="Reverse transaction">↓</button>
    <label><span>RECEIVE</span><output data-quote data-testid="quote-output">${output}</output><b>${context.outputSymbol}</b></label>
    ${hasQuoteInput() || state.quote ? `<div class="quote-note" data-quote-note data-testid="quote-note">${quoteExplanation()}</div>` : `<div class="quote-note" data-quote-note data-testid="quote-note"></div>`}
    <button class="primary-button ${hasQuoteInput() ? "" : "is-disabled"}" type="button" data-action="simulate" data-testid="preview-button">${primaryLabel}</button>
    <details class="trade-advanced"><summary>ADVANCED</summary><div class="trade-tabs"><button class="${isMint ? "is-active" : ""}" data-action="direction" data-value="mint">MINT</button><button class="${!isMint ? "is-active" : ""}" data-action="direction" data-value="redeem">REDEEM</button></div><div class="path-tabs">${[["direct","DIRECT"],["vault","VAULT"],["router","ROUTER"]].map(([value,label]) => `<button class="${state.tradePath === value ? "is-active" : ""}" data-action="path" data-value="${value}">${label}</button>`).join("")}</div></details>
    ${transactionModeEnabled() ? `<div class="execution-settings"><label><span>SLIPPAGE</span><input inputmode="decimal" value="${esc(state.slippageBps)}" data-slippage /><b>BPS</b></label>${state.tradePath === "router" && isMint ? `<label><span>MAX ITERS</span><input inputmode="numeric" value="${esc(state.maxIters)}" data-max-iters /><b>LOOPS</b></label>` : ""}</div>${transactionButton()}` : ""}
    ${transactionReview(asset)}
    ${quoteTrace()}
    <dl class="trade-details"><div><dt>Execution</dt><dd>${transactionModeEnabled() ? "SIMULATE → WALLET" : "LOCAL ETH_CALL"}</dd></div><div><dt>Wallet</dt><dd>${state.wallet.account ? shortAddress(state.wallet.account) : "NOT CONNECTED"}</dd></div><div><dt>Broadcast</dt><dd>${transactionModeEnabled() ? "USER CONFIRMATION" : "DISABLED"}</dd></div></dl>
  </aside>`;
}

function assetPage() {
  const asset = assetPresentation(assetForRoute(state.route));
  const detail = asset.detail.map(([heading, text]) => `<div class="detail-item"><h3>${heading}</h3><p>${text}</p></div>`).join("");
  return shell(`<section class="asset-layout" data-testid="asset-page" data-product="${asset.slug}">
    <div class="asset-heading asset-heading--${asset.tone}"><div class="asset-icon"><span></span><span></span><span></span><span></span></div><h1>${asset.title}</h1></div>
    <div class="asset-main">
      <div class="asset-callout asset-callout--${asset.tone}"><span>👉</span><p>${asset.callout || asset.description}</p></div>
      <div class="metric-grid ${asset.slug === "senior" ? "metric-grid--two" : ""}"><article><small><span class="wide-label">${asset.metricLabel === "CURRENT EXPOSURE" ? "CURRENT " : ""}</span>${asset.metricLabel === "CURRENT EXPOSURE" ? "EXPOSURE" : asset.metricLabel}</small><strong>${asset.metricValue}</strong></article><article><small>7D ${asset.metricLabel === "APY" ? "ANNUALIZED YIELD" : "EXPOSURE"}</small><strong>${asset.sevenDayValue}</strong></article>${asset.slug === "junior" ? `<article><small><span class="wide-label">CURRENT </span>PRICE</small><strong>${esc(localValue(asset,true))}</strong></article>` : ""}</div>
      <article class="chart-card" data-history-classification="${esc(asset.dataClassification || "LOCAL HISTORY UNAVAILABLE")}"><div class="chart-head"><div><h2>${asset.chartTitle}</h2><small>${esc(historySourceLabel())}</small>${asset.slug === "junior" ? `<span class="chart-legend">— Actual&nbsp;&nbsp;&nbsp;– – Target</span>` : ""}</div>${asset.slug === "junior" ? `<div class="chart-mode"><button>BACKTEST</button><button class="is-active">HISTORY</button></div>` : ""}</div>${sparkline(asset.points, asset.tone)}<div class="chart-footer"><div class="range-buttons">${["1M","3M","6M","1Y","ALL"].map((range) => `<button class="${state.chartRange === range ? "is-active" : ""}" data-action="range" data-value="${range}">${range}</button>`).join("")}</div><span>${asset.chartTitle.toUpperCase()}⌄</span></div></article>
      <div class="panel-tabs"><button class="${state.panel === "overview" ? "is-active" : ""}" data-action="panel" data-value="overview">OVERVIEW</button><button class="${state.panel === "trade" ? "is-active" : ""}" data-action="panel" data-value="trade">TRANSACTIONS</button></div>
      <section class="details">${state.panel === "overview" ? detail : `<div class="detail-item"><h3>已确认交易表面</h3><p>公开页面的输入为 cbBTC，输出为 ${asset.symbol}；反向为赎回。精确报价、费用、minOut 和错误选择器由本地合约适配层提供，不能用视觉页面猜测。</p>${evidenceBadge("TARGET-CONFIRMED UI / LOCAL-PENDING QUOTE")}</div>`}</section>
    </div>${tradeCard(asset)}
  </section>`);
}

function fixedTermBondsWithBalances() {
  const inventory = state.runtime.connected && Array.isArray(state.runtime.fixedTermBonds)
    ? state.runtime.fixedTermBonds
    : [];
  const walletBalances = state.wallet.balances?.fixedTerm || [];
  return inventory.map((bond) => {
    const balances = walletBalances[bond.inventoryIndex] || {};
    const seniorBalance = BigInt(balances.senior || 0);
    const juniorBalance = BigInt(balances.junior || 0);
    const sideClaim = (balance, side) => {
      const supply = BigInt(side.totalSupply || 0);
      return supply === 0n ? 0n : balance * BigInt(side.trancheClaim || 0) / supply;
    };
    return {
      ...bond,
      seniorBalance,
      juniorBalance,
      seniorClaim: sideClaim(seniorBalance, bond.senior),
      juniorClaim: sideClaim(juniorBalance, bond.junior)
    };
  }).filter((bond) => bond.seniorBalance > 0n || bond.juniorBalance > 0n);
}

function fixedTermMaturityLabel(bond) {
  if (bond.isMature || BigInt(bond.secondsToMaturity || 0) === 0n) return "Now";
  const timestamp = Number(bond.maturityDate || 0) * 1_000;
  return Number.isSafeInteger(timestamp) && timestamp > 0
    ? new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "Pending";
}

function fixedTermRedemptionModal(bonds) {
  if (state.fixedTermRedemption.phase === "closed") return "";
  const mature = bonds.filter((bond) => bond.isMature);
  const ready = bonds.filter((bond) => !bond.isMature && BigInt(bond.secondsToMaturity || 0) === 0n);
  const totalClaim = mature.reduce((sum, bond) => sum + bond.seniorClaim + bond.juniorClaim, 0n);
  const phase = state.fixedTermRedemption.phase;
  const rows = bonds.map((bond) => `<div><span>Bond 0x${esc(bond.bondID.slice(-4))} · ${bond.isMature ? "Mature" : "Pending"}</span><b>${formatDisplayUnits(bond.seniorClaim + bond.juniorClaim, 8, 5)} cbBTC</b></div>`).join("");
  const plan = state.fixedTermRedemption.plan;
  return `<div class="keeper-modal-backdrop" data-testid="fixed-term-modal"><section class="keeper-modal fixed-term-modal"><header><h2>Redeem Tranches</h2><button type="button" data-action="fixed-term-close" aria-label="Close">×</button></header><div class="keeper-modal-body">
    <p class="eyebrow">${bonds.length} bonds eligible (${mature.length} mature, ${ready.length} ready to mature)</p>
    ${ready.length ? `<p class="fixed-term-warning">${ready.length} tranche bond${ready.length === 1 ? " is" : "s are"} at maturity but not settled. This redemption selects only already mature bonds.</p>` : ""}
    <div class="fixed-term-bond-list">${rows}</div>
    <dl class="keeper-review-list"><div><dt>TOTAL REDEMPTION</dt><dd>${formatDisplayUnits(totalClaim, 8, 5)} cbBTC</dd></div><div><dt>Evidence</dt><dd>TARGET REQUEST / LOCAL EXECUTION</dd></div>${plan ? `<div><dt>Selector</dt><dd>${plan.transaction.data.slice(0, 10)}</dd></div><div><dt>Protection</dt><dd>${esc(plan.protection)}</dd></div>` : ""}</dl>
    ${state.fixedTermRedemption.error ? `<p class="transaction-error">${esc(state.fixedTermRedemption.error)}</p>` : ""}
    <div class="keeper-modal-actions">
      <button type="button" data-action="fixed-term-close">CANCEL</button>
      ${phase === "open" ? `<button type="button" data-action="fixed-term-review" ${mature.length ? "" : "disabled"}>REDEEM SELECTED</button>` : ""}
      ${phase === "review" ? `<button type="button" data-action="fixed-term-confirm">CONFIRM IN WALLET</button>` : ""}
      ${!["open", "review"].includes(phase) ? `<button type="button" disabled>${esc(phase.replaceAll("-", " ").toUpperCase())}</button>` : ""}
    </div>
  </div></section></div>`;
}

function portfolioPage() {
  if (!state.wallet.account) {
    return shell(`<section class="portfolio-page portfolio-page--empty" data-testid="portfolio-disconnected"><div class="empty-state"><div class="empty-icon"><span>$</span></div><h2>Portfolio</h2><p>Connect your wallet to view your portfolio.</p>${transactionModeEnabled() ? `<button class="primary-button" type="button" data-action="connect">CONNECT WALLET</button>` : ""}</div></section>`);
  }
  const balances = state.wallet.balances;
  const runtime = state.runtime.connected ? state.runtime.state : null;
  const claim = (balance, reserveValue, supply) => {
    const denominator = BigInt(supply || 0);
    return denominator === 0n ? 0n : BigInt(balance || 0) * BigInt(reserveValue || 0) / denominator;
  };
  const jrClaim = balances && runtime ? claim(balances.perpJr, runtime.jrReserveValue, runtime.jrTotalSupply) : 0n;
  const srClaim = balances && runtime ? claim(balances.perpSr, runtime.srReserveValue, runtime.srTotalSupply) : 0n;
  const fixedTermBonds = fixedTermBondsWithBalances();
  const fixedTermClaim = fixedTermBonds.reduce((sum, bond) => sum + bond.seniorClaim + bond.juniorClaim, 0n);
  const totalClaim = jrClaim + srClaim + fixedTermClaim;
  const usdValue = (btcClaim) => runtime ? btcClaim * BigInt(runtime.underlyingPriceWad) / 100_000_000n : 0n;
  const totalUsd = usdValue(totalClaim);
  const formatBtc = (value) => (Number(value) / 100_000_000).toFixed(5);
  const formatUsd = (value) => `$${(Number(value / 10n ** 14n) / 10_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const valueCell = (value, formatter) => value === 0n ? "-" : formatter(value);
  const rows = balances
    ? [
      ["jr", "cbBTC-Jr", balances.perpJr, jrClaim],
      ["sr", "cbBTC-Sr", balances.perpSr, srClaim]
    ].map(([tone, label, balance, btcClaim]) => `<tr><td><span class="portfolio-asset portfolio-asset--${tone}"><i></i><b>${label}</b></span></td><td>${formatUnits(balance, 8)}</td><td>${valueCell(btcClaim, formatBtc)}</td><td>${valueCell(usdValue(btcClaim), formatUsd)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="portfolio-loading">Loading wallet balances…</td></tr>`;
  const trancheRows = fixedTermBonds.length
    ? fixedTermBonds.flatMap((bond) => [
      { bond, tone: "sr", label: "cbBTC-Srt", token: bond.senior.token, balance: bond.seniorBalance, btcClaim: bond.seniorClaim },
      { bond, tone: "jr", label: "cbBTC-Jrt", token: bond.junior.token, balance: bond.juniorBalance, btcClaim: bond.juniorClaim }
    ]).filter((row) => row.balance > 0n).map(({ bond, tone, label, token, balance, btcClaim }) => `<tr><td><span class="portfolio-asset portfolio-asset--${tone}"><i></i><b>${label}</b></span></td><td>${fixedTermMaturityLabel(bond)}</td><td>${shortAddress(token)}</td><td>${formatUnits(balance, 8)}</td><td>${valueCell(btcClaim, formatBtc)}</td><td>${valueCell(usdValue(btcClaim), formatUsd)}</td></tr>`).join("")
    : `<tr><td colspan="6" class="portfolio-none">No fixed-term tranches</td></tr>`;
  const redeemable = fixedTermBonds.some((bond) => bond.isMature);
  return shell(`<section class="portfolio-page portfolio-page--connected" data-testid="portfolio-connected" data-evidence="TARGET-OBSERVED/LOCAL-CLEANROOM-INVENTORY"><h1>Portfolio</h1><div class="portfolio-summary"><strong>${balances && runtime ? formatUsd(totalUsd) : "—"}</strong><small>TOTAL USD VALUE</small><b>${balances && runtime ? `${formatBtc(totalClaim)} BTC` : "—"}</b><small>TOTAL BTC CLAIMS</small></div><div class="portfolio-holdings"><table><thead><tr><th>CLASS</th><th>BALANCE</th><th>BTC CLAIM</th><th>USD VALUE</th></tr></thead><tbody>${rows}</tbody></table></div><section class="portfolio-tranches"><div class="portfolio-tranche-head"><h2><span>▱</span> Fixed-term Tranches</h2>${transactionModeEnabled() && redeemable ? `<button type="button" class="ghost-button" data-action="fixed-term-open">REDEEM FIXED TRANCHES</button>` : ""}</div><p>The table below displays maturing fixed-term tranches. They automatically mature into the underlying collateral over time. Fixed-term tranches typically only appear when you have used the advanced interface to redeem.</p><div class="portfolio-holdings"><table><thead><tr><th>CLASS</th><th>MATURITY</th><th>ID</th><th>BALANCE</th><th>BTC CLAIM</th><th>USD VALUE</th></tr></thead><tbody>${trancheRows}</tbody></table></div></section>${fixedTermRedemptionModal(fixedTermBonds)}</section>`);
}

function metric(label, value, wide = false) {
  return `<article class="dashboard-metric ${wide ? "dashboard-metric--wide" : ""}"><small>${label}</small><strong>${value}</strong></article>`;
}

function reserveTable(title, rows) {
  return `<article class="table-card"><h2>${title}</h2><table><thead><tr><th>TRANCHE</th><th>EXPIRATION</th><th>CDR</th><th>VALUE (cbBTC)</th></tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></article>`;
}

function shortAddress(value) {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

function runtimeReserveRows(reserve, label) {
  const tranches = reserve.tranches.map((item) => [
    `${label} ${shortAddress(item.token)}`,
    "LOCAL",
    "—",
    formatUnits(item.balance, 8)
  ]);
  return [...tranches, ["cbBTC", "—", "—", formatUnits(reserve.underlyingBal, 8)]];
}

function dashboardPage() {
  const runtime = state.runtime.connected ? state.runtime : null;
  const junior = assetPresentation(TARGET_SNAPSHOT.junior);
  const senior = assetPresentation(TARGET_SNAPSHOT.senior);
  const reserveBtc = runtime ? BigInt(runtime.state.srReserveValue) + BigInt(runtime.state.jrReserveValue) : 0n;
  const cents = runtime ? reserveBtc * BigInt(runtime.state.underlyingPriceWad) / 10n ** 24n : 0n;
  const aum = runtime ? "$" + (cents / 100n).toLocaleString("en-US") + "." + (cents % 100n).toString().padStart(2, "0") : "—";
  const multiplierDr = runtime ? formatWad(runtime.state.vmDrWad) : "—";
  const systemDr = runtime ? formatWad(runtime.state.subDrWad) : "—";
  const source = runtime ? "Chain " + runtime.chainId + " · block " + runtime.blockNumber : "Local chain unavailable";
  const runtimeStrip = runtime
    ? `<section class="runtime-strip"><div><small>LOCAL BLOCK</small><strong>${runtime.blockNumber}</strong></div><div><small>SR SUPPLY</small><strong>${formatUnits(runtime.state.srTotalSupply, 8)}</strong></div><div><small>JR SUPPLY</small><strong>${formatUnits(runtime.state.jrTotalSupply, 8)}</strong></div><div><small>USER OPS</small><strong>${runtime.state.userOpsPaused ? "PAUSED" : "ACTIVE"}</strong></div><div><small>SYSTEM OPS</small><strong>${runtime.state.systemOpsPaused ? "PAUSED" : "ACTIVE"}</strong></div></section>`
    : `<div class="warning-card">${evidenceBadge("LOCAL RUNTIME DISCONNECTED")}<p>${esc(state.runtime.reason || "本地链读数暂不可用。")} </p></div>`;
  const vaultStrip = runtime
    ? `<section class="runtime-strip runtime-strip--vaults"><div><small>JUNIOR VAULT TVL</small><strong>${formatUnits(runtime.vaults.junior.tvl, 8)} cbBTC</strong></div><div><small>SENIOR VAULT TVL</small><strong>${formatUnits(runtime.vaults.senior.tvl, 8)} cbBTC</strong></div><div><small>USD VAULT TVL</small><strong>${formatUnits(runtime.vaults.usd.tvl, 18)} USD</strong></div><div><small>VAULT STATUS</small><strong>${Object.values(runtime.vaults).some((vault) => vault.paused) ? "PAUSED" : "ACTIVE"}</strong></div></section>`
    : "";
  const juniorRows = runtime ? runtimeReserveRows(runtime.reserves.junior, "JR") : [];
  const seniorRows = runtime ? runtimeReserveRows(runtime.reserves.senior, "SR") : [];
  return shell(`<section class="page-head page-head--plain" data-testid="dashboard-page"><h1>Dashboard</h1><small>${esc(source)} · ${esc(historySourceLabel())}</small></section>
    <details class="research-diagnostics"><summary>LOCAL RESEARCH DIAGNOSTICS</summary>${runtimeStrip}${vaultStrip}</details>
    <section class="dashboard-grid">${metric("PERP RESERVE AUM", aum, true)}${metric("SR FUNDING AT LAST EVENT", senior.metricValue)}${metric("CURRENT EXPOSURE", junior.metricValue)}${metric("7D EXPOSURE", junior.sevenDayValue)}${metric("MULTIPLIER DR", multiplierDr)}${metric("SYSTEM DR", systemDr)}</section>
    <section class="chart-pair"><article class="chart-card"><div class="chart-head"><h2>Multiplier</h2><span>Actual / Target</span></div>${sparkline(junior.points, "violet")}</article><article class="deviation-card"><div><span>Multiplier DR</span><strong>${multiplierDr}</strong></div><div class="crosshair"><i></i></div><div><span>System DR</span><strong>${systemDr}</strong></div></article></section>
    <section class="tables">${reserveTable(runtime ? "Junior reserves · LOCAL" : "Junior liquidity", juniorRows)}${reserveTable(runtime ? "Senior reserves · LOCAL" : "Senior liquidity", seniorRows)}</section>`);
}

const pairPanel = createPairPanel({
  state, client: () => walletClient, render, esc, units:formatExactUnits, parse:parseDecimalToUnits,
  locked:transactionSubmissionLocked, lock:busy => { transactionSubmissionInFlight = busy; },
  openDirect:(product,amount)=>{
    openKeeperOrder(product,"redeem");
    if(state.keeperOrder.product!==product || state.keeperOrder.operation!=="redeem") return;
    state.keeperOrder={...state.keeperOrder,amount:formatExactUnits(amount,18)};
    return requestKeeperQuote();
  },
  persist:persistTransactionRecord, refresh:() => Promise.all([refreshBalances(),hydrateRuntime()])
});

function keeperTabs() {
  const tabs = [["/keepers", "Get Started"], ["/keepers/advanced", "Manage Vaults"], ["/keepers/activity", "Activity"]];
  return `<nav class="keeper-tabs" aria-label="Keeper views" data-testid="keeper-route-tabs">${tabs.map(([path, label]) => `<a class="${state.route === path ? "is-active" : ""}" href="${path}" data-route="${path}">${label}</a>`).join("")}</nav>`;
}

function keeperPublicCard(card) {
  return `<article class="keeper-public-card" data-testid="keeper-public-card" data-keeper="${card.id}">
    <div class="keeper-public-top"><div class="keeper-coin"><span>₿</span>${card.id === "both" ? "<b>2</b>" : ""}</div><div><div class="keeper-public-heading"><h2>${card.title}</h2>${card.suggested ? `<span class="tag">SUGGESTED</span>` : ""}</div><p class="keeper-audience">${card.audience}</p></div><span class="keeper-details"><a href="/keepers/advanced" data-route="/keepers/advanced">DETAILS</a></span></div>
    <dl><div><dt>YOU BRING</dt><dd>${card.bring}</dd></div><div><dt>TARGET ${card.metricLabel}</dt><dd>${card.id === "senior" ? "Variable" : card.metric}</dd></div><div><dt>CAPACITY · BASE FEE + 2%</dt><dd data-capacity="${card.id}">${capacityText(state,card.id)}</dd></div></dl>
    <p>${card.description}</p>
  </article>`;
}

function localKeeperTasks() {
  const runtimeTasks = state.runtime.connected ? state.runtime.keeperTasks : null;
  const cards = runtimeTasks
    ? runtimeTasks.map((task) => `<article><span class="status-dot status-dot--${task.status.toLowerCase()}"></span><h2>${task.name.replaceAll("_", " ")}</h2><p>${task.status === "EXECUTABLE" ? "当前本地状态可执行；这里只做 eth_call 模拟。" : task.status === "IDLE" ? "当前无需执行，返回目标兼容的空操作边界。" : "模拟被非空操作错误阻断，需要检查依赖状态。"}</p><dl><div><dt>Priority</dt><dd>${task.priority}</dd></div><div><dt>Status</dt><dd>${task.status}</dd></div><div><dt>Selector</dt><dd>${task.selector || "SUCCESS"}</dd></div></dl></article>`).join("")
    : [["UPKEEP","发行、到期结算与协议维护"],["REBALANCE","SR/JR Funding 与储备迁移"],["ROLLOVER","过期 tranche 滚入新 Bond"],["VAULT","Vault session 与库存维护"]].map(([title, text]) => `<article><span class="status-dot"></span><h2>${title}</h2><p>${text}</p><dl><div><dt>Mode</dt><dd>READ → SIMULATE</dd></div><div><dt>Submit</dt><dd>DISABLED</dd></div></dl></article>`).join("");
  return `<details class="keeper-local research-diagnostics" data-testid="keeper-local-tasks"><summary>LOCAL MAINTENANCE SIMULATIONS · RESEARCH DIAGNOSTICS</summary><div class="keeper-section-head"><div><p class="eyebrow">LOCAL MAINTENANCE SIMULATIONS</p><h2>Protocol task probes</h2></div>${evidenceBadge(runtimeTasks ? "LOCAL-CLEANROOM ETH_CALL" : "LOCAL RUNTIME DISCONNECTED")}</div><p class="keeper-separation">These are clean-room automation tasks, not the target's user-facing Keeper vaults. They only read and simulate local contracts.</p><section class="keeper-grid">${cards}</section></details>`;
}

function keepersPage() {
  const publicCards = KEEPER_PUBLIC_SURFACE.cards.map(keeperPublicCard).join("");
  return shell(`<section class="page-head keeper-page-head page-head--plain"><h1>Keepers</h1>${keeperTabs()}<p>${KEEPER_PUBLIC_SURFACE.intro}</p></section>
    <section class="keeper-public-grid">${publicCards}</section>
    <p class="keeper-cap-note">Estimated deposit sizes at or below a 2% mint fee. Amounts depend on vault balances, prices and reserve limits. Larger deposits can cost more.</p>
    ${localKeeperTasks()}`);
}

function keeperProduct(cardId) {
  return cardId === "junior" ? "junior" : "usd";
}

function keeperMetadata(product) {
  return product === "junior"
    ? { title: "cbBTC-Jr Keeper", vaultKey: "jrVault", baseSymbol: "cbBTC", baseDecimals: 8, perpSymbol: "cbBTC-Jr" }
    : { title: "cbBTC-Sr Keeper", vaultKey: "usdVault", baseSymbol: "USDC", baseDecimals: 6, perpSymbol: "cbBTC-Sr" };
}

function keeperNoteBalance(product) {
  const key = keeperMetadata(product).vaultKey;
  return BigInt(state.wallet.balances?.[key] || 0);
}

function keeperPositionState(card) {
  if (!state.wallet.account || !state.wallet.balances) {
    return `<div class="keeper-position" data-testid="keeper-wallet-state"><span>YOUR POSITION&nbsp;&nbsp;ⓘ</span><strong>—</strong><small>${!state.wallet.account ? "Wallet not connected" : "Wallet balance unavailable"}</small></div>`;
  }
  const product = keeperProduct(card.id);
  const notes = keeperNoteBalance(product);
  return `<div class="keeper-position" data-testid="keeper-wallet-state"><span>YOUR POSITION&nbsp;&nbsp;ⓘ</span><strong>${formatDisplayUnits(notes, 18)}</strong><small>${notes === 0n ? "No local keeper notes" : "LOCAL CLEAN-ROOM NOTES"}</small></div>`;
}

function keeperInput(action) {
  const meta = keeperMetadata(action.product);
  if (action.operation === "mint") {
    return { symbol: meta.baseSymbol, decimals: meta.baseDecimals, balance: BigInt(state.wallet.balances?.[action.product === "usd" ? "usd" : "underlying"] || 0) };
  }
  return { symbol: "keeper notes", decimals: 18, balance: keeperNoteBalance(action.product) };
}

function keeperOrderOutput() {
  const action = state.keeperOrder;
  if (!action.quote?.fields) return "—";
  if (action.operation === "mint") return `${formatExactUnits(action.quote.fields.notesOut, 18)} keeper notes`;
  const meta = keeperMetadata(action.product);
  const legs = [`${formatExactUnits(action.quote.fields.underlyingOut, meta.baseDecimals)} ${meta.baseSymbol}`,
    `${formatExactUnits(action.quote.fields.perpOut, 8)} ${meta.perpSymbol}`];
  if (action.quote.fields.btcOut !== undefined) legs.push(`${formatExactUnits(action.quote.fields.btcOut, 8)} cbBTC`);
  return legs.join(" + ");
}

function singlePreview() {
  const a=state.keeperOrder;
  if (!a.amount) return "<small>Enter an amount for a preview without wallet approval.</small>";
  try {
    const amount=BigInt(parseDecimalToUnits(a.amount,keeperInput(a).decimals));
    const jr=a.product==="junior";
    return previewHtml(state,{btc:jr?amount:0n,usd:jr?0n:amount},jr?"junior":"senior");
  } catch(e) { return "<small>"+esc(e.message)+"</small>"; }
}

function keeperOrderModal() {
  const action = state.keeperOrder;
  if (!action.product) return "";
  const meta = keeperMetadata(action.product);
  const depositing = action.operation === "mint";
  const verb = depositing ? "Deposit" : "Withdraw";
  const input = keeperInput(action);
  const balance = input.balance;
  let share = "0.00";
  try {
    const amount = parseDecimalToUnits(action.amount || "0", input.decimals);
    if (balance !== 0n) {
      const basis = BigInt(amount) * 10_000n / balance;
      share = `${basis / 100n}.${(basis % 100n).toString().padStart(2, "0")}`;
    }
  } catch {}
  const quoteReady = Boolean(action.quote?.fields) && !action.quoteLoading;
  const connect=depositing && (!state.wallet.account || state.wallet.chainId!==targetWalletChainId());
  const amountStep = `<div class="keeper-modal-body">
      <p class="eyebrow">${depositing ? "DEPOSIT" : "REDEEM"}</p>
      <div class="keeper-percentages">${[[25,"25%"],[50,"50%"],[75,"75%"],[100,"Max"]].map(([value, label]) => `<button type="button" data-action="keeper-percent" data-value="${value}">${label}</button>`).join("")}</div>
      <p class="keeper-share">${share}% of your balance</p>
      <label class="keeper-amount"><span>${input.symbol.toUpperCase()}</span><input inputmode="decimal" placeholder="0.0" value="${esc(action.amount)}" data-keeper-amount /><small>${formatExactUnits(balance, input.decimals)} available</small></label>
      ${depositing?`<div data-single-preview class="keeper-estimate" aria-live="polite">${singlePreview()}</div>`:""}
      <div class="keeper-receive"><span>RECEIVE</span><strong>${keeperOrderOutput()}</strong><small>${depositing ? "Vault notes" : meta.baseSymbol + " + " + meta.perpSymbol + (action.quote?.fields?.btcOut !== undefined ? " + cbBTC" : "")}</small></div>
      <p class="keeper-proportional">${depositing ? "Single-asset deposit via the router, with a 0.50% slippage tolerance for keeper notes." : "Proportional exit at the current vault ratio."}</p>
      ${action.quoteError ? `<p class="transaction-error">${esc(action.quoteError)}</p>` : ""}
      ${connect || (depositing && !transactionModeEnabled()) ? (transactionModeEnabled()?`<div class="keeper-modal-actions"><button data-action="${state.wallet.account?"switch-network":"connect"}">${state.wallet.account?"SWITCH NETWORK":"CONNECT TO DEPOSIT"}</button></div>`:"<p>Preview only</p>") :
        `<div class="keeper-modal-actions"><button type="button" data-action="keeper-preview" ${action.amount ? "" : "disabled"}>${action.quoteLoading ? "SIMULATING…" : quoteReady ? "REFRESH QUOTE" : "PREVIEW"}</button><button type="button" data-action="keeper-review" ${quoteReady ? "" : "disabled"}>NEXT</button></div>`}
    </div>`;
  const reviewStep = `<div class="keeper-modal-body"><p class="eyebrow">REVIEW ${depositing ? "DEPOSIT" : "WITHDRAWAL"}</p><dl class="keeper-review-list"><div><dt>${verb}</dt><dd>${esc(action.amount)} ${input.symbol}</dd></div><div><dt>Receive</dt><dd>${keeperOrderOutput()}</dd></div><div><dt>Execution</dt><dd>${depositing ? "SINGLE-ASSET ROUTER" : "PROPORTIONAL · NO DEX"}</dd></div><div><dt>${depositing ? "Minimum notes" : "Slippage"}</dt><dd>${depositing ? formatExactUnits(action.plan?.minOut || 0, 18) : action.plan?.protection === "ONCHAIN_MIN_PER_ASSET" ? "0% · minimum on each asset" : "NONE IN VAULT ABI"}</dd></div></dl><p>The wallet performs one final local simulation before asking you to submit.</p>${depositing?feeHtml(action.fee,"keeper-accept",action.accepted):""}<div class="keeper-modal-actions"><button type="button" data-action="keeper-back">BACK</button><button type="button" data-action="keeper-confirm" ${depositing && action.fee?.high && !action.accepted?"disabled":""}>${verb.toUpperCase()}</button></div></div>`;
  const resultStep = `<div class="keeper-modal-body"><p class="eyebrow">${esc(action.txPhase.toUpperCase())}</p><p>${action.txPhase === "confirmed" ? verb + " confirmed on the connected local chain." : action.error ? esc(action.error) : "Waiting for the connected wallet…"}</p>${action.hash ? `<code>${esc(action.hash)}</code>` : ""}<div class="keeper-modal-actions"><button type="button" data-action="keeper-close">CLOSE</button></div></div>`;
  return `<div class="keeper-modal-backdrop" data-testid="keeper-${depositing ? "deposit" : "withdraw"}-modal"><section class="keeper-modal" role="dialog" aria-modal="true" aria-label="${verb} ${depositing ? "into" : "from"} ${esc(meta.title)}"><header><h2>${verb} ${depositing ? "into" : "from"} ${esc(meta.title)}</h2><button type="button" data-action="keeper-close" aria-label="Close">×</button></header>${action.phase === "amount" ? amountStep : action.phase === "review" ? reviewStep : resultStep}</section></div>`;
}

function keeperAdvancedCard(card) {
  const vaultName = card.id === "junior" ? "junior" : "usd";
  const vault = state.runtime.connected && card.id !== "both" ? state.runtime.vaults[vaultName] : null;
  const product = keeperProduct(card.id);
  const localTvl = vault?.tvl != null ? formatUnits(vault.tvl, product === "usd" ? 18 : 8) + (product === "usd" ? " USD" : " cbBTC") : "—";
  const canDeposit = !transactionSubmissionLocked() && (Boolean(currentMarket(state)) || (transactionModeEnabled() && (product==="junior" || state.config.contracts?.usdRouter)));
  return `<article class="keeper-advanced-card" data-testid="keeper-advanced-card" data-keeper="${card.id}">
    <div class="keeper-vault-head"><div class="keeper-coin"><span>${card.id === "junior" ? "₿" : "$"}</span></div><div><h2>${card.title}</h2><p>${card.description}</p></div><span class="keeper-live">${vault ? "LOCAL CHAIN" : "OFFLINE"}</span></div>
    <div class="keeper-position-actions">${keeperPositionState(card)}<div class="keeper-vault-actions"><button type="button" data-action="keeper-deposit" data-value="${product}" ${canDeposit ? "" : "disabled"}>${!state.wallet.account?"PREVIEW DEPOSIT":"DEPOSIT"}</button><button type="button" data-action="keeper-open" data-value="${keeperProduct(card.id)}" ${!transactionModeEnabled() || keeperNoteBalance(keeperProduct(card.id)) === 0n ? "disabled" : ""}>WITHDRAW</button></div></div>
    <div data-vault-stats="${card.id}">${statsHtml(state,card.id)}</div>
    <dl><div><dt>TVL</dt><dd>${localTvl}</dd></div><div><dt>OUTSTANDING NOTES</dt><dd>${vault?.totalSupply != null ? formatUnits(vault.totalSupply, 18) : "—"}</dd></div></dl>
  </article>`;
}

function keepersAdvancedPage() {
  const [, junior, senior] = KEEPER_PUBLIC_SURFACE.cards;
  return shell(`<section class="page-head keeper-page-head page-head--plain"><h1>Keepers</h1>${keeperTabs()}</section><section class="keeper-advanced-grid">${keeperAdvancedCard(junior)}${keeperAdvancedCard(senior)}${pairPanel.html()}</section>${keeperOrderModal()}`);
}

function keepersActivityPage() {
  const rows = journalBinding() ? keeperRows(currentTransactionRecords(),state.config.contracts,esc) : "";
  const empty = '<tr><td colspan="4"><div class="activity-empty"><strong>NO LOCAL ACTIVITY</strong><span>Keeper transactions will appear here after local execution.</span></div></td></tr>';
  return shell(`<section class="page-head keeper-page-head page-head--plain"><h1>Keepers</h1>${keeperTabs()}</section><article class="keeper-activity"><table data-testid="keeper-activity-table"><thead><tr><th>ALL ACTIVITY⌄</th><th>KEEPER</th><th>AMOUNT</th><th>WALLET / DEX</th></tr></thead><tbody>${rows || empty}</tbody></table></article>`);
}

let marketJob;
async function updateMarket(force=false) {
  const config=state.config;
  if (!config.connected || !config.contracts?.dexStrategy || !state.route.startsWith("/keepers") || marketJob) return;
  if (!force && currentMarket(state)) return;
  marketJob=fetchMarket(config);
  try {
    const m=await marketJob;
    if (state.config===config) {
      state.keeperMarket=m;
      setTimeout(()=>{if(state.keeperMarket===m && !currentMarket(state)) paintMarket();},45050);
    }
  } catch { if (state.config===config) state.keeperMarket=null; }
  finally { marketJob=null; }
  paintMarket();
}
state.repaintQuote=paintMarket;
function paintMarket() {
  for (const el of app.querySelectorAll("[data-capacity]")) el.innerHTML=capacityText(state,el.dataset.capacity);
  for (const el of app.querySelectorAll("[data-vault-stats]")) el.innerHTML=statsHtml(state,el.dataset.vaultStats);
  for (const el of app.querySelectorAll('[data-action="keeper-deposit"]'))
    el.disabled=transactionSubmissionLocked() || (!currentMarket(state) && !transactionModeEnabled());
  pairPanel.refreshPreview(app.querySelector(".pair-panel"));
  const single=app.querySelector("[data-single-preview]");
  if (single) single.innerHTML=singlePreview();
}
setInterval(()=>{if (!document.hidden) void updateMarket(true);},30000);
document.addEventListener("visibilitychange",()=>{
  if (!document.hidden) {paintMarket(); void updateMarket(true);}
});

function render() {
  state.route = normalizeRoute(location.pathname);
  const page = state.route === "/" ? marketsPage() : state.route === "/portfolio" ? portfolioPage() : state.route === "/dash" ? dashboardPage() : state.route === "/keepers" ? keepersPage() : state.route === "/keepers/advanced" ? keepersAdvancedPage() : state.route === "/keepers/activity" ? keepersActivityPage() : assetPage();
  app.innerHTML = page;
  void updateMarket();
  if (state.route === "/keepers/activity" && walletClient && journalBinding())
    void fillKeeperInputs(app,currentTransactionRecords(),state.config.contracts,walletClient,formatExactUnits);
  document.title = `${state.route === "/" ? "Markets" : state.route.slice(1)} · Factor Cleanroom`;
}

function formatWad(value) {
  const wad = BigInt(value);
  const whole = wad / 10n ** 18n;
  const fraction = ((wad % 10n ** 18n) / 10n ** 14n).toString().padStart(4, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function formatPercentWad(value) {
  const amount = BigInt(value || 0);
  const basisPoints = amount * 1_000_000n / 10n ** 18n;
  return `${basisPoints / 10_000n}.${(basisPoints % 10_000n).toString().padStart(4, "0")}%`;
}

function formatUnits(value, decimals) {
  const amount = BigInt(value);
  const scale = 10n ** BigInt(decimals);
  const fraction = ((amount % scale) * 10_000n / scale).toString().padStart(4, "0").replace(/0+$/, "");
  return fraction ? `${amount / scale}.${fraction}` : (amount / scale).toString();
}

function formatExactUnits(value, decimals) {
  const amount = BigInt(value || 0);
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function formatDisplayUnits(value, decimals, precision = 6) {
  const exact = formatExactUnits(value, decimals);
  const [whole, fraction = ""] = exact.split(".");
  const shortened = fraction.slice(0, precision).replace(/0+$/, "");
  return shortened ? `${whole}.${shortened}` : whole;
}

function tradeInputBalance(asset) {
  if (!state.wallet.balances || state.tradeDirection !== "redeem") return 0n;
  if (state.tradePath === "direct") return BigInt(asset.slug === "senior" ? state.wallet.balances.perpSr || 0 : state.wallet.balances.perpJr || 0);
  return BigInt(asset.slug === "senior" ? state.wallet.balances.srVault || 0 : state.wallet.balances.jrVault || 0);
}

function setTradePercentage(percent) {
  const asset = assetForRoute(state.route);
  if (!asset || state.tradeDirection !== "redeem") return;
  const balance = tradeInputBalance(asset);
  if (balance === 0n) return;
  const amount = balance * BigInt(percent) / 100n;
  state.quoteAmount = formatExactUnits(amount, tradeContext(asset).inputDecimals);
  state.quote = null;
  state.quoteError = null;
  resetTransaction();
  render();
  requestQuote();
}

function parseDecimalToUnits(value, decimals) {
  const normalized = String(value).trim();
  if (!/^(?:\d+)(?:\.\d*)?$/.test(normalized)) throw new Error("请输入有效的非负十进制金额");
  const [whole, fraction = ""] = normalized.split(".");
  if (fraction.length > decimals) throw new Error(`最多支持 ${decimals} 位小数`);
  return (BigInt(whole) * 10n ** BigInt(decimals) + BigInt((fraction || "").padEnd(decimals, "0") || "0")).toString();
}

async function requestQuote() {
  const asset = assetForRoute(state.route);
  if (!asset || !hasQuoteInput()) return;
  const nonce = ++state.quoteNonce;
  state.quote = null;
  state.quoteError = null;
  state.quoteLoading = true;
  render();
  try {
    const context = tradeContext(asset);
    const pairMint = state.tradePath === "vault" && state.tradeDirection === "mint";
    const amount = parseDecimalToUnits(state.quoteAmount || "0", context.inputDecimals);
    if (!pairMint && BigInt(amount) === 0n) throw new Error("金额必须大于 0");
    const response = await fetch("/api/quote", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        product: asset.slug,
        path: state.tradePath,
        operation: state.tradeDirection,
        amount,
        ...(state.tradePath === "vault" && state.tradeDirection === "mint" && state.quotePerpAmount !== ""
          ? { perpAmount: parseDecimalToUnits(state.quotePerpAmount, 8) }
          : {})
      })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (nonce !== state.quoteNonce) return;
    if (payload.fields && state.tradeDirection === "mint" && state.tradePath !== "vault") {
      const raw = state.tradePath === "direct"
        ? payload.fields[asset.slug === "senior" ? "srOut" : "jrOut"] : payload.fields.notesOut;
      if (!BigInt(raw) || !applySlippageBps(raw,state.slippageBps))
        throw new Error("当前金额无法获得正数的最低份额，请调整金额或重新报价。");
    }
    state.quote = payload;
  } catch (error) {
    if (nonce !== state.quoteNonce) return;
    state.quoteError = error instanceof Error ? error.message : String(error);
  } finally {
    if (nonce === state.quoteNonce) {
      state.quoteLoading = false;
      render();
    }
  }
}

function closeKeeperOrder() {
  pairPanel.reset();
  state.keeperOrder = {
    product: null,
    amount: "",
    quote: null,
    quoteLoading: false,
    quoteError: null,
    quoteNonce: state.keeperOrder.quoteNonce + 1,
    phase: "closed",
    plan: null,
    txPhase: "idle",
    hash: null,
    error: null
  };
}

function openKeeperOrder(product, operation = "redeem") {
  if (transactionSubmissionLocked() || !["junior","usd"].includes(product)) return;
  if (operation==="redeem" && (!transactionModeEnabled() || !state.wallet.account || state.wallet.chainId!==targetWalletChainId())) return;
  if (operation === "redeem" && keeperNoteBalance(product) === 0n) return;
  closeKeeperOrder();
  state.keeperOrder = { ...state.keeperOrder, product, operation, phase: "amount" };
  render();
}

function setKeeperPercentage(percent) {
  const action = state.keeperOrder;
  if (!action.product) return;
  const { balance, decimals } = keeperInput(action);
  const amount = balance * BigInt(percent) / 100n;
  state.keeperOrder = {
    ...action,
    amount: formatExactUnits(amount, decimals),
    quote: null,
    quoteError: null,
    plan: null,
    phase: "amount"
  };
  render();
  requestKeeperQuote();
}

async function requestKeeperQuote() {
  const action = state.keeperOrder;
  if (!action.product || !action.amount || !state.wallet.account || !transactionModeEnabled() || state.wallet.chainId!==targetWalletChainId()) return;
  const nonce = action.quoteNonce + 1;
  state.keeperOrder = { ...action, quote: null, quoteError: null, quoteLoading: true, quoteNonce: nonce };
  render();
  try {
    const amount = parseDecimalToUnits(action.amount, keeperInput(action).decimals);
    if (BigInt(amount) === 0n) throw new Error("金额必须大于 0");
    if (BigInt(amount) > keeperInput(action).balance) throw new Error("金额超过钱包余额");
    const response = await fetch("/api/quote", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ product: action.product, path: action.operation === "mint" ? "router" : "vault", operation: action.operation, amount })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (state.keeperOrder.quoteNonce !== nonce) return;
    if (!payload.fields || (action.operation === "mint" && BigInt(payload.fields.notesOut || 0) === 0n)) {
      throw new Error("当前仓位或流动性下没有可执行的报价");
    }
    state.keeperOrder = { ...state.keeperOrder, quote: payload, quoteError: null };
  } catch (error) {
    if (state.keeperOrder.quoteNonce !== nonce) return;
    state.keeperOrder = { ...state.keeperOrder, quoteError: error instanceof Error ? error.message : String(error) };
  } finally {
    if (state.keeperOrder.quoteNonce === nonce) {
      state.keeperOrder = { ...state.keeperOrder, quoteLoading: false };
      render();
    }
  }
}

async function reviewKeeperOrder() {
  const action = state.keeperOrder;
  if (!action.product || !action.quote || !state.wallet.account || transactionSubmissionLocked()) return;
  try {
    const amount = parseDecimalToUnits(action.amount, keeperInput(action).decimals);
    const depositing = action.operation === "mint";
    if (action.quote.amount !== amount) throw new Error("金额已变化，请重新报价");
    const plan = depositing && action.product === "usd"
      ? buildSingleAssetUsdPlan({ config: state.config, operation: "deposit", amount, expectedOut: action.quote.fields.notesOut, slippageBps: 50, maxIters: 1, healthCheck: true })
      : buildExecutionPlan({ config: state.config, product: action.product, path: depositing ? "router" : "vault", operation: action.operation, amount, quote: action.quote, slippageBps: depositing ? 50 : 0, maxIters: 1 });
    if (depositing && BigInt(plan.minOut) === 0n) throw new Error("金额太小，最低可得份额为零");
    const estimate=depositing?await ensureQuote(state,singleInput(action.product,BigInt(amount)),action.product==="junior"?"junior":"senior"):null;
    if (state.keeperOrder!==action) return;
    state.keeperOrder = { ...action, phase:"review", plan, txPhase:"review", error:null, fee:estimate?.fee,
      accepted:false, reviewedAt:performance.now(), owner:state.wallet.account, binding:state.config.deploymentId };
  } catch (error) {
    if (state.keeperOrder!==action) return;
    state.keeperOrder = { ...action, phase: "failed", txPhase: "failed", error: providerErrorMessage(error) };
  }
  render();
}

async function confirmKeeperOrder() {
  const action = state.keeperOrder;
  if (!walletClient || !action.plan || !state.wallet.account || transactionSubmissionLocked()) return;
  transactionSubmissionInFlight = true;
  try {
    state.keeperOrder = { ...action, phase: "progress", txPhase: "simulation", error: null };
    render();
    const api=walletClient;
    const check = async () => {
      const withdrawing=action.operation==="redeem";
      if(withdrawing) await verifyDirectExit(api,action);
      const fee=withdrawing ? null : await recheckSingle(state.config,api,singleInput(action.product,BigInt(action.quote.amount)),
        action.product==="junior"?"junior":"senior");
      const user=await api.accountState();
      if (state.keeperOrder.quoteNonce!==action.quoteNonce || performance.now()-action.reviewedAt>300000 ||
          action.binding!==state.config.deploymentId || user.chainId!==state.config.chainId || api!==walletClient ||
          action.owner.toLowerCase()!==user.account?.toLowerCase()) throw new Error("Refresh the vault quote.");
      if(!withdrawing) checkFee(action.fee,action.accepted,fee);
    };
    if (action.operation==="mint") {
      checkFee(action.fee,action.accepted);
      await check();
    }
    await api.executePlan({...action.plan,checkContext:check}, state.wallet.account, (update) => {
      if (update.record) persistTransactionRecord(update.record);
      if (state.keeperOrder.quoteNonce !== action.quoteNonce) return;
      state.keeperOrder = {
        ...state.keeperOrder,
        phase: "progress",
        txPhase: update.phase,
        hash: update.hash || state.keeperOrder.hash,
        error: null
      };
      render();
    });
    await Promise.all([refreshBalances(), hydrateRuntime()]);
  } catch (error) {
    if (state.keeperOrder.quoteNonce !== action.quoteNonce) return;
    state.keeperOrder = { ...state.keeperOrder, phase: "failed", txPhase: "failed", error: providerErrorMessage(error) };
    render();
  } finally {
    transactionSubmissionInFlight = false;
    render();
  }
}

async function hydrateRuntime() {
  void updateMarket(true);
  try {
    const response = await fetch("/api/runtime", { headers: { accept: "application/json" } });
    const payload = await response.json();
    state.runtime = { ...payload, loading: false };
  } catch (error) {
    state.runtime = { connected: false, loading: false, reason: "RUNTIME_ENDPOINT_UNAVAILABLE", error: String(error) };
  }
  render();
}

async function hydrateHistory() {
  try {
    const response = await fetch("/api/history", { headers: { accept: "application/json" } });
    const payload = await response.json();
    state.history = { ...payload, loading: false, events: Array.isArray(payload.events) ? payload.events : [] };
  } catch (error) {
    state.history = { connected: false, loading: false, reason: "HISTORY_ENDPOINT_UNAVAILABLE", events: [], error: String(error) };
  }
  render();
}

function configureWalletConnectors() {
  walletConnectors = injectedWalletConnector ? [injectedWalletConnector] : [];
  if (state.config.walletConnect?.enabled) {
    walletConnectors.push(createWalletConnectConnector({
      config: state.config.walletConnect,
      metadata: {
        name: "Factor Cleanroom",
        description: "Factor clean-room protocol interface",
        url: location.origin,
        icons: []
      },
      onDisplayUri: ({ svg }) => {
        if (typeof svg !== "string" || !svg.startsWith("<svg")) return;
        state.walletConnection = {
          ...state.walletConnection,
          pickerOpen: false,
          phase: "pairing",
          connectorId: "walletconnect",
          qrSvg: svg
        };
        render();
      },
      onStatus: ({ phase }) => {
        if (!["initializing", "pairing"].includes(phase)) return;
        state.walletConnection = { ...state.walletConnection, pickerOpen: false, phase };
        render();
      }
    }));
  }
  if (!walletClient) {
    state.wallet.status = walletConnectors.length > 0 ? "disconnected" : "unavailable";
  }
}

async function hydrateConfig() {
  try {
    const response = await fetch("/api/config", { headers: { accept: "application/json" } });
    const payload = await response.json();
    state.config = { ...payload, loading: false };
  } catch (error) {
    state.config = { connected: false, loading: false, transactionMode: "preview", reason: "CONFIG_ENDPOINT_UNAVAILABLE", error: String(error) };
  }
  if (activeWalletProvider) {
    unbindWalletEvents();
    walletClient = createWalletClient(activeWalletProvider, targetWalletChain());
    bindWalletEvents();
  }
  configureWalletConnectors();
  if (transactionModeEnabled()) await syncWallet(false);
  render();
}

let balanceRequest = 0;

async function refreshBalances() {
  if (!walletClient || !state.wallet.account || !state.config.connected) return;
  const request = ++balanceRequest;
  const client = walletClient;
  const { account, chainId } = state.wallet;
  const current = () => request === balanceRequest && client === walletClient &&
    account === state.wallet.account && chainId === state.wallet.chainId;
  const { contracts } = state.config;
  const fixedTermInventory = state.runtime.connected && Array.isArray(state.runtime.fixedTermBonds)
    ? state.runtime.fixedTermBonds.map((bond) => ({ senior: bond.senior.token, junior: bond.junior.token }))
    : state.config.fixedTermBonds || [];
  try {
    const [underlying, usd, perpSr, perpJr, jrVault, srVault, usdVault, fixedTerm] = await Promise.all([
      client.readBalance(contracts.underlying, account),
      client.readBalance(contracts.usd, account),
      client.readBalance(contracts.perpSr, account),
      client.readBalance(contracts.perpJr, account),
      client.readBalance(contracts.jrVault, account),
      client.readBalance(contracts.srVault, account),
      client.readBalance(contracts.usdVault, account),
      Promise.all(fixedTermInventory.map(async (bond) => ({
        senior: (await client.readBalance(bond.senior, account)).toString(),
        junior: (await client.readBalance(bond.junior, account)).toString()
      })))
    ]);
    if (!current()) return;
    state.wallet.balances = {
      ...Object.fromEntries(Object.entries({ underlying, usd, perpSr, perpJr, jrVault, srVault, usdVault }).map(([key, value]) => [key, value.toString()])),
      fixedTerm
    };
  } catch (error) {
    if (!current()) return;
    state.wallet.balances = null;
    state.wallet.error = providerErrorMessage(error);
  }
  render();
}

async function syncWallet(requestAccounts) {
  if (!walletClient || !transactionModeEnabled()) return;
  state.wallet.status = requestAccounts ? "connecting" : state.wallet.status;
  state.wallet.error = null;
  render();
  try {
    const next = await walletClient.accountState({ requestAccounts });
    state.wallet = { ...state.wallet, ...next, status: next.connected ? "connected" : "disconnected", error: null, balances: next.account === state.wallet.account ? state.wallet.balances : null };
    if (next.connected && next.chainId === targetWalletChainId()) {
      await refreshBalances();
      await reconcileTransactionJournal();
    }
  } catch (error) {
    state.wallet.status = "error";
    state.wallet.error = providerErrorMessage(error);
    render();
  }
}

function clearWalletConnection() {
  state.walletConnection = { pickerOpen: false, phase: "idle", connectorId: null, qrSvg: null };
}

function unbindWalletEvents() {
  if (!activeWalletProvider) return;
  for (const { event, listener } of walletEventSubscriptions) {
    activeWalletProvider.removeListener(event, listener);
  }
  walletEventSubscriptions = [];
}

function handleWalletAccountsChanged(accounts) {
  closeKeeperOrder();
  const account = Array.isArray(accounts) && accounts[0] ? accounts[0] : null;
  state.wallet = { ...state.wallet, account, connected: Boolean(account), status: account ? "connected" : "disconnected", balances: null, error: null };
  state.transactionJournal = { status: "IDLE", records: [] };
  resetTransaction();
  closeFixedTermRedemption();
  if (account && state.wallet.chainId === targetWalletChainId()) {
    refreshBalances();
    reconcileTransactionJournal();
  } else if (transactionJournalTimer !== null) {
    clearTimeout(transactionJournalTimer);
    transactionJournalTimer = null;
  }
  render();
}

function handleWalletChainChanged(chainHex) {
  closeKeeperOrder();
  state.wallet.chainId = Number(BigInt(chainHex));
  state.wallet.balances = null;
  state.wallet.error = null;
  state.transactionJournal = { status: "IDLE", records: [] };
  resetTransaction();
  if (state.wallet.chainId === targetWalletChainId() && state.wallet.account) {
    refreshBalances();
    reconcileTransactionJournal();
  }
  render();
}

function handleWalletDisconnect(error) {
  state.wallet = {
    ...state.wallet,
    account: null,
    connected: false,
    status: "disconnected",
    balances: null,
    error: providerErrorMessage(error)
  };
  state.transactionJournal = { status: "IDLE", records: [] };
  resetTransaction();
  closeFixedTermRedemption();
  if (transactionJournalTimer !== null) {
    clearTimeout(transactionJournalTimer);
    transactionJournalTimer = null;
  }
  render();
}

function handleWalletConnect() {
  if (transactionModeEnabled()) syncWallet(false);
}

function bindWalletEvents() {
  if (!walletClient || !activeWalletProvider) return;
  walletEventSubscriptions = [
    { event: "accountsChanged", listener: handleWalletAccountsChanged },
    { event: "chainChanged", listener: handleWalletChainChanged },
    { event: "disconnect", listener: handleWalletDisconnect },
    { event: "connect", listener: handleWalletConnect }
  ];
  for (const { event, listener } of walletEventSubscriptions) walletClient.on(event, listener);
}

function replaceWalletProvider(provider, connector) {
  unbindWalletEvents();
  activeWalletProvider?.dispose?.();
  activeWalletProvider = provider;
  activeWalletConnector = connector;
  walletClient = createWalletClient(provider, targetWalletChain());
  state.wallet = {
    status: "disconnected",
    connectorId: connector.id,
    account: null,
    chainId: null,
    balances: null,
    error: null
  };
  state.transactionJournal = { status: "IDLE", records: [] };
  resetTransaction();
  bindWalletEvents();
}

async function activateWalletById(connectorId) {
  const connector = walletConnectors.find((candidate) => candidate.id === connectorId);
  if (!connector || state.wallet.status === "connecting") return;
  if (activeWalletConnector?.id === connector.id && connector.kind !== "walletconnect" && walletClient) {
    clearWalletConnection();
    await syncWallet(true);
    return;
  }

  walletConnectionAbort?.abort();
  const abortController = new AbortController();
  walletConnectionAbort = abortController;
  state.wallet.status = "connecting";
  state.wallet.error = null;
  state.walletConnection = { pickerOpen: false, phase: "initializing", connectorId: connector.id, qrSvg: null };
  render();
  try {
    if (activeWalletConnector?.id !== connector.id && typeof activeWalletConnector?.disconnect === "function") {
      await activeWalletConnector.disconnect();
    }
    const provider = await activateWalletConnector(connector, {
      reason: "explicit-user-action",
      signal: abortController.signal
    });
    if (abortController.signal.aborted) {
      provider.dispose();
      return;
    }
    replaceWalletProvider(provider, connector);
    clearWalletConnection();
    await syncWallet(true);
  } catch (error) {
    if (walletConnectionAbort !== abortController) return;
    const cancelled = abortController.signal.aborted;
    clearWalletConnection();
    state.wallet.status = walletClient ? "disconnected" : walletConnectors.length > 0 ? "disconnected" : "unavailable";
    state.wallet.error = cancelled ? null : providerErrorMessage(error);
    render();
  } finally {
    if (walletConnectionAbort === abortController) walletConnectionAbort = null;
  }
}

function openWalletConnection() {
  if (!transactionModeEnabled() || state.wallet.status === "connecting") return;
  if (state.wallet.account && walletClient) {
    syncWallet(false);
    return;
  }
  if (walletConnectors.length === 0) {
    state.wallet.error = "No reviewed wallet connector is available.";
    render();
    return;
  }
  if (walletConnectors.length === 1) {
    activateWalletById(walletConnectors[0].id);
    return;
  }
  state.walletConnection = { pickerOpen: true, phase: "selecting", connectorId: null, qrSvg: null };
  render();
}

function cancelWalletConnection() {
  const pending = walletConnectionAbort;
  walletConnectionAbort = null;
  pending?.abort();
  clearWalletConnection();
  state.wallet.status = walletClient ? "disconnected" : walletConnectors.length > 0 ? "disconnected" : "unavailable";
  render();
}

async function switchNetwork() {
  if (!walletClient) return;
  try {
    const next = await walletClient.switchToChain();
    state.wallet = { ...state.wallet, ...next, status: next.connected ? "connected" : "disconnected", error: null };
    if (next.connected && next.chainId === targetWalletChainId()) {
      await refreshBalances();
      await reconcileTransactionJournal();
    }
  } catch (error) {
    state.wallet.error = providerErrorMessage(error);
    render();
  }
}

function resetTransaction() {
  const active = activeTransactionRecord();
  state.transaction = active
    ? {
        phase: transactionPhaseFromRecord(active),
        plan: null,
        hash: active.hash,
        message: transactionStatusMessage(active),
        error: active.error
      }
    : { phase: "idle", plan: null, hash: null, message: null, error: null };
}

function reviewTransaction() {
  const asset = assetForRoute(state.route);
  if (!asset || !state.quote || !state.wallet.account) return;
  const active = activeTransactionRecord();
  if (transactionSubmissionInFlight || active) {
    if (active) resetTransaction();
    render();
    return;
  }
  try {
    const amount = parseDecimalToUnits(state.quoteAmount || "0", tradeContext(asset).inputDecimals);
    const plan = buildExecutionPlan({
      config: state.config,
      product: asset.slug,
      path: state.tradePath,
      operation: state.tradeDirection,
      amount,
      quote: state.quote,
      slippageBps: Number(state.slippageBps),
      maxIters: Number(state.maxIters)
    });
    if (state.tradeDirection === "mint" && state.tradePath !== "vault" && !BigInt(plan.minOut))
      throw new Error("最低可得份额为零，请调整金额后重新报价。");
    state.transaction = {
      phase: "review",
      plan,
      hash: null,
      message: plan.protection === "SIMULATION_ONLY_NO_ONCHAIN_MIN_OUT"
        ? "Vault direct calls have no contract-level minOut. The wallet will simulate immediately before submission."
        : "Minimum output is enforced by the selected contract call.",
      error: null
    };
  } catch (error) {
    state.transaction = { phase: "failed", plan: null, hash: null, message: null, error: providerErrorMessage(error) };
  }
  render();
}

async function confirmTransaction() {
  if (!walletClient || !state.transaction.plan || !state.wallet.account || transactionSubmissionLocked()) return;
  const account = state.wallet.account;
  transactionSubmissionInFlight = true;
  state.transaction = {
    ...state.transaction,
    phase: "simulation",
    message: "Final simulation is running before the wallet can broadcast.",
    error: null
  };
  render();
  try {
    await walletClient.executePlan(state.transaction.plan, account, (update) => {
      if (update.record) persistTransactionRecord(update.record);
      state.transaction = {
        ...state.transaction,
        phase: update.phase,
        hash: update.hash || state.transaction.hash,
        message: update.symbol ? `${update.symbol} · step ${(update.index ?? 0) + 1}` : state.transaction.message,
        error: null
      };
      render();
    });
    await Promise.all([refreshBalances(), hydrateRuntime()]);
  } catch (error) {
    state.transaction = { ...state.transaction, phase: "failed", error: providerErrorMessage(error) };
    render();
  } finally {
    transactionSubmissionInFlight = false;
    render();
  }
}

function closeFixedTermRedemption() {
  state.fixedTermRedemption = { phase: "closed", plan: null, hash: null, error: null };
}

function openFixedTermRedemption() {
  state.fixedTermRedemption = { phase: "open", plan: null, hash: null, error: null };
  render();
}

function reviewFixedTermRedemption() {
  if (transactionSubmissionLocked()) return;
  try {
    const mature = fixedTermBondsWithBalances().filter((bond) => bond.isMature);
    if (mature.length === 0) throw new Error("no mature fixed-term tranche is available to redeem");
    const redeemOps = mature.map((bond) => ({
      bondID: bond.bondID,
      srAmtAvail: bond.seniorBalance.toString(),
      jrAmtAvail: bond.juniorBalance.toString()
    }));
    const expectedUnderlying = mature.reduce((sum, bond) => sum + bond.seniorClaim + bond.juniorClaim, 0n);
    state.fixedTermRedemption = {
      phase: "review",
      plan: buildFixedTermRedemptionPlan({ config: state.config, redeemOps, expectedUnderlying }),
      hash: null,
      error: null
    };
  } catch (error) {
    state.fixedTermRedemption = { phase: "failed", plan: null, hash: null, error: providerErrorMessage(error) };
  }
  render();
}

async function confirmFixedTermRedemption() {
  if (!walletClient || !state.fixedTermRedemption.plan || !state.wallet.account || transactionSubmissionLocked()) return;
  transactionSubmissionInFlight = true;
  state.fixedTermRedemption = { ...state.fixedTermRedemption, phase: "simulation", error: null };
  render();
  try {
    await walletClient.executePlan(state.fixedTermRedemption.plan, state.wallet.account, (update) => {
      if (update.record) persistTransactionRecord(update.record);
      state.fixedTermRedemption = {
        ...state.fixedTermRedemption,
        phase: update.phase,
        hash: update.hash || state.fixedTermRedemption.hash,
        error: null
      };
      render();
    });
    await Promise.all([refreshBalances(), hydrateRuntime()]);
  } catch (error) {
    state.fixedTermRedemption = { ...state.fixedTermRedemption, phase: "failed", error: providerErrorMessage(error) };
    render();
  } finally {
    transactionSubmissionInFlight = false;
    render();
  }
}

function navigate(path) {
  state.quoteNonce++;
  state.quoteLoading = false;
  history.pushState({}, "", path);
  state.route = normalizeRoute(path);
  state.panel = "overview";
  state.quoteAmount = "";
  state.quotePerpAmount = "";
  state.quote = null;
  state.quoteError = null;
  closeKeeperOrder();
  closeFixedTermRedemption();
  resetTransaction();
  render();
  scrollTo({ top: 0, behavior: "instant" });
}

document.addEventListener("click", (event) => {
  const routeLink = event.target.closest("[data-route]");
  if (routeLink) {
    event.preventDefault();
    navigate(routeLink.dataset.route);
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  if (button.dataset.action.startsWith("pair-")) return pairPanel.act(button);
  if (button.dataset.action === "range") state.chartRange = button.dataset.value;
  if (button.dataset.action === "panel") state.panel = button.dataset.value;
  if (button.dataset.action === "direction") {
    state.tradeDirection = button.dataset.value;
    state.quote = null;
    state.quoteError = null;
    resetTransaction();
  }
  if (button.dataset.action === "path") {
    state.tradePath = button.dataset.value;
    state.quote = null;
    state.quoteError = null;
    resetTransaction();
  }
  if (button.dataset.action === "simulate" && hasQuoteInput()) requestQuote();
  if (button.dataset.action === "trade-percent") setTradePercentage(Number(button.dataset.value));
  if (button.dataset.action === "fixed-term-open") openFixedTermRedemption();
  if (button.dataset.action === "fixed-term-close") {
    closeFixedTermRedemption();
    render();
  }
  if (button.dataset.action === "fixed-term-review") reviewFixedTermRedemption();
  if (button.dataset.action === "fixed-term-confirm") confirmFixedTermRedemption();
  if (button.dataset.action === "keeper-deposit") openKeeperOrder(button.dataset.value, "mint");
  if (button.dataset.action === "keeper-open") openKeeperOrder(button.dataset.value);
  if (button.dataset.action === "keeper-close") {
    closeKeeperOrder();
    render();
  }
  if (button.dataset.action === "keeper-percent") setKeeperPercentage(Number(button.dataset.value));
  if (button.dataset.action === "keeper-preview") requestKeeperQuote();
  if (button.dataset.action === "keeper-review") void reviewKeeperOrder();
  if (button.dataset.action === "keeper-back") {
    state.keeperOrder = { ...state.keeperOrder, phase: "amount", plan: null, txPhase: "idle", error: null };
    render();
  }
  if (button.dataset.action==="keeper-accept" && state.keeperOrder.phase==="review") {
    state.keeperOrder.accepted=!state.keeperOrder.accepted;
    return render();
  }
  if (button.dataset.action === "keeper-confirm") confirmKeeperOrder();
  if (button.dataset.action === "connect") openWalletConnection();
  if (button.dataset.action === "wallet-select") activateWalletById(button.dataset.value);
  if (button.dataset.action === "wallet-cancel") cancelWalletConnection();
  if (button.dataset.action === "switch-network") switchNetwork();
  if (button.dataset.action === "refresh-balances") refreshBalances();
  if (button.dataset.action === "review-transaction") reviewTransaction();
  if (button.dataset.action === "confirm-transaction") confirmTransaction();
  if (button.dataset.action === "cancel-transaction") {
    resetTransaction();
    render();
  }
  if (button.dataset.action === "research-mode") alert("研究模式不会连接钱包、签名或广播交易。下一阶段将连接本地 Anvil 部署。");
  if (["range", "panel", "direction", "path"].includes(button.dataset.action)) {
    render();
    if ((button.dataset.action === "direction" || button.dataset.action === "path") && hasQuoteInput()) requestQuote();
  }
});

document.addEventListener("input", (event) => {
  if (event.target.matches("[data-pair]")) return pairPanel.edit(event.target);
  if (event.target.matches("[data-amount], [data-perp-amount]")) {
    state.quoteNonce++;
    state.quoteLoading = false;
    const card = event.target.closest(".trade-card");
    card.querySelector("[data-quote]").textContent = "—";
    const note = card.querySelector("[data-quote-note]");
    if (note) note.textContent = "";
    const review = card.querySelector('[data-action="review-transaction"]');
    if (review) review.disabled = true;
    if (!transactionSubmissionLocked()) card.querySelector(".transaction-review")?.remove();
  }
  if (event.target.matches("[data-amount]")) {
    state.quoteAmount = event.target.value;
    document.querySelector("[data-local-value]").textContent = localValue(assetForRoute(state.route));
    state.quote = null;
    state.quoteError = null;
    resetTransaction();
  } else if (event.target.matches("[data-perp-amount]")) {
    state.quotePerpAmount = event.target.value;
    state.quote = null;
    state.quoteError = null;
    resetTransaction();
  } else if (event.target.matches("[data-slippage]")) {
    state.slippageBps = event.target.value;
    resetTransaction();
  } else if (event.target.matches("[data-max-iters]")) {
    state.maxIters = event.target.value;
    resetTransaction();
  } else if (event.target.matches("[data-keeper-amount]")) {
    state.keeperOrder = {
      ...state.keeperOrder,
      amount: event.target.value,
      quoteNonce: state.keeperOrder.quoteNonce + 1,
      quoteLoading: false,
      quote: null,
      quoteError: null,
      plan: null,
      phase: "amount",
      txPhase: "idle",
      error: null
    };
    const modal = event.target.closest(".keeper-modal");
    const previewButton=modal.querySelector('[data-action="keeper-preview"]');
    if (previewButton) {
      previewButton.disabled=!event.target.value;
      modal.querySelector('[data-action="keeper-review"]').disabled=true;
    }
    const preview=modal.querySelector('[data-single-preview]');
    if (preview) preview.innerHTML=singlePreview();
    modal.querySelector(".keeper-receive strong").textContent = "—";
  }
});

addEventListener("popstate", () => {
  closeKeeperOrder();
  state.quoteNonce++;
  state.quote = null;
  state.quoteError = null;
  state.quoteLoading = false;
  resetTransaction();
  render();
});
addEventListener("storage", (event) => {
  if (event.key?.startsWith("factor-cleanroom:transaction-journal:v1:")) reconcileTransactionJournal();
});
bindWalletEvents();
render();
hydrateRuntime();
hydrateHistory();
hydrateConfig();
