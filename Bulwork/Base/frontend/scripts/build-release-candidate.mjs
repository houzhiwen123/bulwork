import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { validateWalletAcceptanceRecord } from "../src/wallet-acceptance.js";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const repositoryRoot = resolve(frontendRoot, "..");
const outputPath = resolve(frontendRoot, "fixtures/production-release-candidate.json");
const readJson = async (relative) => JSON.parse(await readFile(resolve(frontendRoot, relative), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const sourceFiles = [
  "abi/read-only-abi.lock.json",
  "fixtures/local-browser-layout.json",
  "fixtures/local-failure-state-matrix.json",
  "fixtures/local-fixed-term-inventory-regression.json",
  "fixtures/local-public-route-matrix.json",
  "fixtures/local-production-wallet.json",
  "fixtures/local-walletconnect-browser.json",
  "fixtures/local-protocol-wallet-lifecycle.json",
  "fixtures/local-protocol-wallet-lifecycle.png",
  "fixtures/local-router-dex-lifecycle.json",
  "fixtures/local-direct-vault-wallet-matrix.json",
  "fixtures/local-transaction-journal-regression.json",
  "fixtures/local-vault-pair-quotes.json",
  "fixtures/target-live-visual-baseline.json",
  "fixtures/target-connected-data-observations.json",
  "fixtures/target-chart-semantics.json",
  "fixtures/target-apy-rounding-probes.json",
  "fixtures/target-chart-formula-probes.json",
  "fixtures/target-range-boundary-probes.json",
  "fixtures/target-range-boundary-probes-march.json",
  "fixtures/target-range-boundary-probes-month-end.json",
  "fixtures/target-natural-portfolio-observations.json",
  "fixtures/target-natural-portfolio-scan.json",
  "fixtures/target-natural-portfolio-rounding.json",
  "fixtures/target-partial-tranche-boundary.json",
  "fixtures/target-natural-action-flows.json",
  "fixtures/target-local-natural-action-differential.json",
  "fixtures/target-natural-portfolio/perp-holder.png",
  "fixtures/target-natural-portfolio/tranche-holder.png",
  "fixtures/target-public-route-observations.json",
  "fixtures/visual-parity-report.json",
  "fixtures/wallet-acceptance-status.json",
  "fixtures/desktop-wallet-acceptance-status.json",
  "fixtures/walletconnect-npm-audit.json",
  "src/app.js",
  "src/base-pair.js",
  "src/base-settlement.js",
  "src/pair-panel.js",
  "src/keeper-display.js",
  "src/keeper-live.js",
  "src/keeper-cost.js",
  "src/keeper-exit.js",
  "keeper-simulation.mjs",
  "src/keeper-market.js",
  "src/chart-data.js",
  "src/model.js",
  "src/transaction-journal.js",
  "src/wallet-acceptance.js",
  "src/wallet-provider.js",
  "src/walletconnect-runtime.js",
  "src/wallet.js",
  "inventory-checkpoint.mjs",
  "scripts/production-wallet-regression.mjs",
  "scripts/base-pair-anvil.mjs",
  "scripts/keeper-anvil.mjs",
  "scripts/keeper-browser.mjs",
  "scripts/walletconnect-browser-regression.mjs",
  "scripts/run-release-candidate.mjs",
  "scripts/local-protocol-wallet-lifecycle.mjs",
  "scripts/local-router-dex-lifecycle.mjs",
  "scripts/local-direct-vault-wallet-matrix.mjs",
  "scripts/transaction-journal-regression.mjs",
  "scripts/fixed-term-inventory-regression.mjs",
  "scripts/capture-target-visual-baseline.mjs",
  "scripts/observe-target-connected-data.mjs",
  "scripts/analyze-target-chart-semantics.mjs",
  "scripts/analyze-target-natural-portfolio.mjs",
  "scripts/probe-target-partial-tranche-boundary.mjs",
  "scripts/probe-target-natural-action-flows.mjs",
  "scripts/build-natural-action-local-differential.mjs",
  "scripts/visual-parity-regression.mjs",
  "tests/transactions.mjs",
  "tests/base-pair.mjs",
  "tests/base-execution.mjs",
  "tests/keeper-market.mjs",
  "tests/keeper-live.mjs",
  "tests/keeper-orders.mjs",
  "tests/keeper-p0.mjs",
  "tests/keeper-simulation.mjs",
  "tests/base-auto.mjs",
  "tests/auto-pool.mjs",
  "tests/wallet-acceptance.mjs",
  "tests/desktop-wallet-acceptance.mjs",
  "tests/wallet-provider.mjs",
  "tests/walletconnect-runtime.mjs",
  "tests/transaction-journal.mjs",
  "tests/transaction-journal-report.mjs",
  "tests/fixed-term-inventory-report.mjs",
  "tests/inventory-checkpoint.mjs",
  "tests/production-wallet-report.mjs",
  "tests/local-protocol-wallet-lifecycle-report.mjs",
  "tests/local-router-dex-lifecycle-report.mjs",
  "tests/local-direct-vault-wallet-matrix-report.mjs",
  "tests/target-connected-data-evidence.mjs",
  "tests/chart-data.mjs",
  "tests/target-metric-portfolio-evidence.mjs",
  "tests/target-natural-action-evidence.mjs",
  "tests/natural-action-differential.mjs",
  "../evidence/TARGET_FRONTEND_METRICS_AND_PORTFOLIO_CLOSURE.md",
  "../evidence/TARGET_FRONTEND_NATURAL_ACTION_FLOWS.md",
  "../evidence/TARGET_LOCAL_NATURAL_ACTION_DIFFERENTIAL.md",
  "../evidence/TARGET_FIXED_TERM_PORTFOLIO_CLOSURE.md",
  "../evidence/LOCAL_FIXED_TERM_EVENT_INVENTORY.md",
  "../evidence/LOCAL_FIXED_TERM_CHECKPOINT.md",
  "../evidence/LOCAL_TRANSACTION_CONFIRMATION_STATE_MACHINE.md",
  "../evidence/WALLETCONNECT_HARDWARE_WALLET_ACCEPTANCE.md",
  "../evidence/DESKTOP_WALLET_ACCEPTANCE.md",
  "../evidence/LOCAL_WALLETCONNECT_CONNECTOR.md",
  "../evidence/LOCAL_BROWSER_PROTOCOL_LIFECYCLE.md",
  "../evidence/LOCAL_BROWSER_ROUTER_DEX_LIFECYCLE.md",
  "../evidence/LOCAL_PRODUCT_WALLET_MATRIX.md",
  "../keeper/local_anvil.py",
  "../keeper_tests/test_local_anvil.py",
  "runtime.mjs",
  "server.mjs",
  "styles.css",
  "package.json",
  "package-lock.json",
  "vendor/walletconnect-runtime.js",
  "vendor/walletconnect-runtime.js.LEGAL.txt",
  "vendor/WALLETCONNECT_COMMUNITY_LICENSE.md",
  "README.md"
];
const sourceHashes = {};
for (const relative of sourceFiles) sourceHashes[relative] = sha256(await readFile(resolve(frontendRoot, relative)));

const [
  abi,
  quoteReport,
  failureReport,
  routeReport,
  targetRoutes,
  visualReport,
  targetConnectedData,
  targetChartSemantics,
  targetApy,
  targetChartProbes,
  targetNaturalPortfolio,
  targetPartialTrancheBoundary,
  targetNaturalActionFlows,
  targetLocalNaturalActionDifferential,
  localFixedTermInventory,
  localTransactionJournal,
  localProductionWallet,
  localProtocolWalletLifecycle,
  localRouterDexLifecycle,
  localDirectVaultWalletMatrix,
  localWalletConnectBrowser,
  walletConnectAudit,
  walletAcceptanceRecord
] = await Promise.all([
  readJson("abi/read-only-abi.lock.json"),
  readJson("fixtures/local-browser-layout.json"),
  readJson("fixtures/local-failure-state-matrix.json"),
  readJson("fixtures/local-public-route-matrix.json"),
  readJson("fixtures/target-public-route-observations.json"),
  readJson("fixtures/visual-parity-report.json"),
  readJson("fixtures/target-connected-data-observations.json"),
  readJson("fixtures/target-chart-semantics.json"),
  readJson("fixtures/target-apy-rounding-probes.json"),
  readJson("fixtures/target-chart-formula-probes.json"),
  readJson("fixtures/target-natural-portfolio-rounding.json"),
  readJson("fixtures/target-partial-tranche-boundary.json"),
  readJson("fixtures/target-natural-action-flows.json"),
  readJson("fixtures/target-local-natural-action-differential.json"),
  readJson("fixtures/local-fixed-term-inventory-regression.json"),
  readJson("fixtures/local-transaction-journal-regression.json"),
  readJson("fixtures/local-production-wallet.json"),
  readJson("fixtures/local-protocol-wallet-lifecycle.json"),
  readJson("fixtures/local-router-dex-lifecycle.json"),
  readJson("fixtures/local-direct-vault-wallet-matrix.json"),
  readJson("fixtures/local-walletconnect-browser.json"),
  readJson("fixtures/walletconnect-npm-audit.json"),
  readJson("fixtures/wallet-acceptance-status.json")
]);
const walletAcceptance = validateWalletAcceptanceRecord(walletAcceptanceRecord);
const sourceEntries = await Promise.all([
  "runtime.mjs",
  "server.mjs",
  "src/app.js",
  "src/base-pair.js",
  "src/base-settlement.js",
  "src/pair-panel.js",
  "src/keeper-display.js",
  "src/keeper-live.js",
  "src/keeper-cost.js",
  "src/keeper-exit.js",
  "keeper-simulation.mjs",
  "src/keeper-market.js",
  "src/wallet-provider.js",
  "src/walletconnect-runtime.js",
  "src/wallet.js"
].map(async (relative) => [relative, await readFile(resolve(frontendRoot, relative), "utf8")]));
const walletModuleNames = new Set(["src/wallet.js", "src/walletconnect-runtime.js"]);
const walletSources = sourceEntries.filter(([relative]) => walletModuleNames.has(relative)).map(([, source]) => source);
const nonWalletSource = sourceEntries.filter(([relative]) => !walletModuleNames.has(relative)).map(([, source]) => source);
const gatedCapabilities = ["eth_sendTransaction", "wallet_switchEthereumChain", "wallet_addEthereumChain"];
const forbiddenCapabilities = [
  "eth_sendRawTransaction",
  "personal_sign",
  "eth_signTransaction",
  "wallet_requestPermissions"
];
const capabilityAudit = forbiddenCapabilities.map((capability) => ({
  capability,
  present: sourceEntries.some(([, source]) => source.includes(capability)),
  allowed: false
}));
const gatedAudit = gatedCapabilities.map((capability) => ({
  capability,
  presentInWalletModule: walletSources.some((source) => source.includes(capability)),
  presentOutsideWalletModule: nonWalletSource.some((source) => source.includes(capability)),
  allowed: "EXPLICIT_USER_ACTION_WHEN_FRONTEND_TRANSACTION_MODE_ENABLED"
}));
assert(capabilityAudit.every((item) => item.present === false));
assert(gatedAudit.every((item) => item.presentInWalletModule && !item.presentOutsideWalletModule));

// An exported source archive has no .git directory. Retain the recorded base
// commit only as provenance and always mark the archive as modified.
const archive=process.argv.includes("--archive");
const baseline=archive ? (await readJson("fixtures/production-release-candidate.json")).repositoryHead : null;
if (archive) assert.match(baseline,/^[0-9a-f]{40}$/);
const report = {
  schemaVersion: 2,
  classification: "LOCAL-CLEANROOM/PRODUCTION-CANDIDATE",
  release: "frontend-production-candidate-rc1",
  ...(archive ? {sourceOrigin:"MODIFIED_ARCHIVE_WITH_INHERITED_BASE_COMMIT"} : {}),
  repositoryHead: archive ? baseline : execFileSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" }).trim(),
  worktreeState: archive || execFileSync("git", ["diff", "--name-only", "HEAD", "--", "frontend/src", "frontend/runtime.mjs",
    "frontend/server.mjs", "frontend/scripts", "frontend/tests", "src", "keeper"], { cwd: repositoryRoot, encoding: "utf8" }).trim()
    ? "SOURCE_CHANGES_PRESENT" : "MATCHES_RECORDED_SOURCE_COMMIT",
  observedThrough: targetRoutes.observedAt,
  implementedRoutes: ["/", "/junior", "/senior", "/portfolio", "/dash", "/keepers", "/keepers/advanced", "/keepers/activity"],
  transport: abi.surface.transport,
  transactionMode: {
    default: "preview",
    enabledBy: "FRONTEND_TRANSACTION_MODE=enabled",
    chainId: 8453,
    walletProvider: "EIP-1193",
    providerAdapter: "CAPABILITY-VALIDATED",
    walletConnectImplementation: "INSTALLED_CONFIG_GATED",
    walletConnectProvider: "@walletconnect/universal-provider",
    walletConnectVersion: "2.26.1",
    walletConnectRealDeviceAcceptance: walletAcceptance.releaseStatus,
    preflight: ["allowance", "eth_call", "eth_estimateGas"],
    receiptConfirmation: true,
    canonicalBlockVerification: true,
    durableJournalRecovery: true
  },
  httpBoundary: routeReport.httpBoundary,
  capabilityAudit,
  gatedAudit,
  evidence: {
    quoteViewports: quoteReport.viewports.length,
    quoteScenarios: quoteReport.viewports.reduce((total, viewport) => total + viewport.scenarios.length, 0),
    failureViewports: failureReport.viewports.length,
    failureStates: failureReport.viewports.reduce((total, viewport) => total + viewport.states.length, 0),
    routeViewports: routeReport.viewports.length,
    routeStates: routeReport.viewports.reduce((total, viewport) => total + viewport.routes.length, 0),
    targetPublicRoutes: targetRoutes.routes.length,
    targetLiveVisualStates: visualReport.target.routes,
    visualDifferentialStates: visualReport.routeChecks.length,
    targetConnectedDataRoutes: targetConnectedData.routes.length,
    targetPublicDataRequests: targetConnectedData.publicRequests.length,
    targetSyntheticConnectedStates: 1,
    targetChartEvents: targetChartSemantics.publicInputs.eventCount,
    targetChartExactDisplayMatches: targetChartSemantics.derived.seniorSevenDayMatchesDisplay ? 1 : 0,
    targetChartCurrentApyExactMatches: targetApy.observations.filter((entry) => entry.observed.current === entry.compoundedFormatted36525).length,
    targetJuniorSevenDayExactMatches: targetChartProbes.exposureObservations.length,
    targetRangeBoundaryExactStates: 12,
    targetNaturalPortfolioExactRows: targetNaturalPortfolio.positions.filter((entry) => entry.displayMatches).length,
    targetPartialMatureTrancheBoundary: targetPartialTrancheBoundary.conclusion.status,
    targetNaturalPartialMatureVectors: targetPartialTrancheBoundary.conclusion.partialAtMaturityObserved ? 1 : 0,
    targetNaturalActionFlows: targetNaturalActionFlows.flowDiagnostics.length,
    targetNaturalBlockedTransactionAttempts: targetNaturalActionFlows.safetySummary.blockedTransactionAttempts,
    targetNaturalSignatureAttempts: targetNaturalActionFlows.safetySummary.signatureAttempts,
    targetNaturalBroadcastAttempts: targetNaturalActionFlows.safetySummary.broadcastAttempts,
    targetNaturalPostSignatureState: targetNaturalActionFlows.safetySummary.postSignatureOrBroadcastState,
    targetLocalNaturalPreSignatureMatches: targetLocalNaturalActionDifferential.summary.preSignatureMatch,
    targetLocalNaturalActionGaps: targetLocalNaturalActionDifferential.summary.gaps,
    targetLocalNaturalPostSignatureUnknown: targetLocalNaturalActionDifferential.summary.targetPostSignatureUnknown,
    manualWalletAcceptanceStatus: walletAcceptance.releaseStatus,
    manualWalletAcceptanceCases: walletAcceptance.total,
    manualWalletAcceptancePassed: walletAcceptance.passed,
    manualWalletAcceptanceNotRun: walletAcceptance.notRun,
    localWalletConnectBrowserAttempts: localWalletConnectBrowser.observation.mock.attempts,
    localWalletConnectBrowserCancelled: localWalletConnectBrowser.observation.mock.aborted,
    localWalletConnectBrowserRuntimeLoads: localWalletConnectBrowser.connected.mock.moduleLoads,
    localWalletConnectBrowserRealRelay: localWalletConnectBrowser.realRelayOrDevice,
    localWalletConnectProductionVulnerabilities: walletConnectAudit.metadata.vulnerabilities.total,
    localFixedTermInventoryBefore: localFixedTermInventory.before.bondCount,
    localFixedTermInventoryAfter: localFixedTermInventory.after.bondCount,
    localFixedTermEventCandidates: localFixedTermInventory.after.inventory.eventCandidates,
    localFixedTermDuplicateRows: localFixedTermInventory.idempotence.duplicateRows,
    localFixedTermCheckpointAfterStatus: localFixedTermInventory.checkpoint.afterStatus,
    localFixedTermCheckpointRepeatedStatus: localFixedTermInventory.checkpoint.repeatedStatus,
    localFixedTermCheckpointRepeatedScannedBlocks: localFixedTermInventory.checkpoint.repeatedScannedBlocks,
    localTransactionJournalStates: localTransactionJournal.states.map((state) => state.status),
    localTransactionJournalReloadRecords: localProductionWallet.journalAfterReload.recordCount,
    localTransactionJournalReloadRecovered: localProductionWallet.journalAfterReload.recoveredReview.includes("CONFIRMED"),
    localTransactionRecoveryStates: Object.values(localProductionWallet.recoveryStates).map((state) => state.status),
    localTransactionAmbiguousStatesLocked: [
      localProductionWallet.recoveryStates.pending,
      localProductionWallet.recoveryStates.rpcUnavailable,
      localProductionWallet.recoveryStates.reorged
    ].every((state) => state.locked === "true" && state.sendDelta === 0),
    localTransactionConfirmedStateUnlocked: localProductionWallet.recoveryStates.confirmed.locked === "false",
    localTransactionTerminalStatesUnlocked: [
      localProductionWallet.recoveryStates.reverted,
      localProductionWallet.recoveryStates.replaced
    ].every((state) => state.locked === "false" && state.sendDelta === 0),
    localTransactionDuplicateWalletTransactions: localProductionWallet.duplicateSubmitProtection.duplicateWalletTransactions,
    localTransactionApprovalRestartDuplicateApprovals: localProductionWallet.approvalRestartRecovery.duplicateApprovals,
    localTransactionApprovalRestartProtocolTransactions:
      localProductionWallet.approvalRestartRecovery.afterReload.sendLog.filter((entry) => entry.kind === "protocol").length,
    localTransactionMultiApprovalRestartVectors: Object.keys(localProductionWallet.multiApprovalRestartRecovery).length,
    localTransactionMultiApprovalRestartDuplicateApprovals: Object.values(localProductionWallet.multiApprovalRestartRecovery)
      .reduce((total, recovery) => total + recovery.duplicateApprovals, 0),
    localTransactionJournalBindingIsolation:
      localProductionWallet.journalBindingIsolation.alternate.locked === "false" &&
      localProductionWallet.journalBindingIsolation.restoredAccount.recoveryStatus === "PENDING" &&
      localProductionWallet.journalBindingIsolation.wrongChain.locked === "false" &&
      localProductionWallet.journalBindingIsolation.restoredChain.recoveryStatus === "PENDING" &&
      localProductionWallet.journalBindingIsolation.disconnected.recoveryStatus === null &&
      localProductionWallet.journalBindingIsolation.reconnected.recoveryStatus === "PENDING" &&
      localProductionWallet.journalBindingIsolation.sendDelta === 0,
    localTransactionWalletRejectionBroadcasts: localProductionWallet.walletRejectionRecovery.rejected.sendLog.length,
    localTransactionWalletRejectionJournalRecords: localProductionWallet.walletRejectionRecovery.rejected.records.length,
    localTransactionWalletRejectionRetryConfirmed: localProductionWallet.walletRejectionRecovery.afterRetry.records
      .every((record) => record.status === "CONFIRMED"),
    localWalletConnectRejectionSafe:
      localProductionWallet.connectionRequestRecovery.rejected.sendLog.length === 0 &&
      localProductionWallet.connectionRequestRecovery.rejected.recordCount === 0 &&
      localProductionWallet.connectionRequestRecovery.recovered.error === null,
    localWalletSwitchFailuresSafe:
      localProductionWallet.networkSwitchRecovery.rejected.wallet === "SWITCH TO BASE" &&
      localProductionWallet.networkSwitchRecovery.rpcFailure.wallet === "SWITCH TO BASE" &&
      localProductionWallet.networkSwitchRecovery.recoveredViaAddChain.error === null,
    localWalletProviderRecoverySafe:
      localProductionWallet.providerTransportRecovery.disconnected.recoveryStatus === null &&
      localProductionWallet.providerTransportRecovery.reconnected.recoveryStatus === "PENDING" &&
      localProductionWallet.providerTransportRecovery.sendDelta === 0,
    localTransactionProductPathsConfirmed: Object.values(localProductionWallet.productRecoveryMatrix)
      .filter((product) => product.records.every((record) => record.status === "CONFIRMED")).length,
    localProtocolWalletTransactions: localProtocolWalletLifecycle.transactionCount,
    localProtocolWalletConfirmed: localProtocolWalletLifecycle.journal.statuses.filter((status) => status === "CONFIRMED").length,
    localProtocolWalletFailureBroadcastDelta:
      localProtocolWalletLifecycle.finalSimulationFailure.broadcastCountAfter
      - localProtocolWalletLifecycle.finalSimulationFailure.broadcastCountBefore,
    localProtocolWalletRoundTripRestored:
      JSON.stringify(localProtocolWalletLifecycle.balances.initial)
      === JSON.stringify(localProtocolWalletLifecycle.balances.afterRedeem),
    localRouterDexTransactions: localRouterDexLifecycle.browser.sentTransactions.length,
    localRouterDexPartialFillRefund: Number(localRouterDexLifecycle.pairRouter.deposit.underlyingRefund),
    localRouterDexBoundarySelector: localRouterDexLifecycle.pairRouter.minOutBoundary.selector,
    localRouterDexFailureSelector: localRouterDexLifecycle.dexFailure.selector,
    localRouterDexFailureBroadcastDelta: localRouterDexLifecycle.dexFailure.protocolBroadcastDelta,
    localRouterDexRetainedJuniorFee: localRouterDexLifecycle.pairRouter.retainedJuniorFee,
    localSeniorRouterNotesOut: localRouterDexLifecycle.seniorRouter.deposit.actualNotes,
    localSeniorRouterBoundarySelector: localRouterDexLifecycle.seniorRouter.minOutBoundary.selector,
    localSeniorRouterPreSubmitBroadcastDelta:
      localRouterDexLifecycle.seniorRouter.resilience.preSubmit.broadcastDelta,
    localSeniorRouterConfirmationBroadcastDelta:
      localRouterDexLifecycle.seniorRouter.resilience.confirmation.broadcastDelta,
    localSeniorRouterRecoveredFromRpcFailure:
      localRouterDexLifecycle.seniorRouter.resilience.confirmation.statuses.includes("RPC_UNAVAILABLE")
      && localRouterDexLifecycle.seniorRouter.resilience.confirmation.statuses.includes("CONFIRMED"),
    localSeniorRouterRoundTripRestored:
      localRouterDexLifecycle.seniorRouter.balances.final.srNotes
      === localRouterDexLifecycle.seniorRouter.balances.initial.srNotes
      && localRouterDexLifecycle.seniorRouter.supplies.final.srNotes
      === localRouterDexLifecycle.seniorRouter.supplies.initial.srNotes,
    localDirectWalletTransactions: localDirectVaultWalletMatrix.sentTransactions.length,
    localDirectWalletProducts: localDirectVaultWalletMatrix.direct.length,
    localDirectWalletBoundarySelectors:
      localDirectVaultWalletMatrix.direct.map((entry) => entry.boundary.selector),
    localDirectWalletBoundaryBroadcastDelta:
      localDirectVaultWalletMatrix.direct.reduce((total, entry) => total + entry.boundary.broadcastDelta, 0),
    localDirectWalletAtomicBoundaries:
      localDirectVaultWalletMatrix.direct.every((entry) => entry.boundary.balancesUnchanged),
    localDirectWalletPerpRoundTrips:
      localDirectVaultWalletMatrix.direct.every((entry) => entry.balances.initial.perp === entry.balances.final.perp),
    localPairVaultWalletProducts: localDirectVaultWalletMatrix.vault.length,
    localPairVaultWalletBoundarySelectors:
      localDirectVaultWalletMatrix.vault.map((entry) => entry.boundary.selector),
    localPairVaultWalletBoundaryBroadcastDelta:
      localDirectVaultWalletMatrix.vault.reduce((total, entry) => total + entry.boundary.broadcastDelta, 0),
    localPairVaultWalletAtomicBoundaries:
      localDirectVaultWalletMatrix.vault.every((entry) => entry.boundary.balancesUnchanged),
    localPairVaultWalletExactRoundTrips:
      localDirectVaultWalletMatrix.vault.every((entry) =>
        entry.roundTripLoss.underlying === "0" && entry.roundTripLoss.perp === "0"
      )
  },
  unknownStates: targetRoutes.unknownStates,
  sourceHashes
};
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`production frontend candidate: ${report.implementedRoutes.length} routes, ${report.evidence.routeStates} browser states, ${Object.keys(sourceHashes).length} frozen files`);
