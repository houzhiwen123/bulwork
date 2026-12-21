import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const frontendRoot = new URL("../", import.meta.url);
const report = JSON.parse(await readFile(new URL("fixtures/production-release-candidate.json", frontendRoot), "utf8"));
const abi = JSON.parse(await readFile(new URL("abi/read-only-abi.lock.json", frontendRoot), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

assert.equal(report.schemaVersion, 2);
assert.equal(report.classification, "LOCAL-CLEANROOM/PRODUCTION-CANDIDATE");
assert.equal(report.release, "frontend-production-candidate-rc1");
assert.match(report.repositoryHead, /^[0-9a-f]{40}$/);
assert(["MATCHES_RECORDED_SOURCE_COMMIT", "SOURCE_CHANGES_PRESENT"].includes(report.worktreeState));
assert.deepEqual(report.implementedRoutes, ["/", "/junior", "/senior", "/portfolio", "/dash", "/keepers", "/keepers/advanced", "/keepers/activity"]);
assert.deepEqual(report.transport, abi.surface.transport);
assert.deepEqual(report.transport.rpcMethods, ["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_call", "eth_getLogs"]);
assert.equal(report.transport.loopbackOnly, true);
assert.equal(report.transport.signing, false);
assert.equal(report.transport.broadcast, false);
assert.equal(report.httpBoundary.bind, "127.0.0.1");
assert.equal(report.httpBoundary.runtimePostStatus, 405);
assert.equal(report.httpBoundary.quoteGetStatus, 405);
assert.equal(report.evidence.quoteScenarios, 6);
assert.equal(report.evidence.failureStates, 10);
assert.equal(report.evidence.routeStates, 16);
assert.equal(report.evidence.targetPublicRoutes, 4);
assert.equal(report.evidence.targetLiveVisualStates, 16);
assert.equal(report.evidence.visualDifferentialStates, 16);
assert.equal(report.evidence.targetConnectedDataRoutes, 4);
assert(report.evidence.targetPublicDataRequests > 0);
assert.equal(report.evidence.targetSyntheticConnectedStates, 1);
assert.equal(report.evidence.targetChartEvents, 79);
assert.equal(report.evidence.targetChartExactDisplayMatches, 1);
assert.equal(report.evidence.targetChartCurrentApyExactMatches, 7);
assert.equal(report.evidence.targetJuniorSevenDayExactMatches, 5);
assert.equal(report.evidence.targetRangeBoundaryExactStates, 12);
assert.equal(report.evidence.targetNaturalPortfolioExactRows, 3);
assert.equal(report.evidence.targetPartialMatureTrancheBoundary, "BOUNDED-NO-NATURAL-PARTIAL-MATURE-VECTOR");
assert.equal(report.evidence.targetNaturalPartialMatureVectors, 0);
assert.equal(report.evidence.targetNaturalActionFlows, 5);
assert.equal(report.evidence.targetNaturalBlockedTransactionAttempts, 5);
assert.equal(report.evidence.targetNaturalSignatureAttempts, 0);
assert.equal(report.evidence.targetNaturalBroadcastAttempts, 0);
assert.equal(report.evidence.targetNaturalPostSignatureState, "UNKNOWN");
assert.equal(report.evidence.targetLocalNaturalPreSignatureMatches, 5);
assert.equal(report.evidence.targetLocalNaturalActionGaps, 0);
assert.equal(report.evidence.targetLocalNaturalPostSignatureUnknown, 5);
assert.equal(report.evidence.manualWalletAcceptanceStatus, "NOT_ACCEPTED");
assert.equal(report.evidence.manualWalletAcceptanceCases, 20);
assert.equal(report.evidence.manualWalletAcceptancePassed, 0);
assert.equal(report.evidence.manualWalletAcceptanceNotRun, 20);
assert.equal(report.evidence.localWalletConnectBrowserAttempts, 2);
assert.equal(report.evidence.localWalletConnectBrowserCancelled, 1);
assert.equal(report.evidence.localWalletConnectBrowserRuntimeLoads, 1);
assert.equal(report.evidence.localWalletConnectBrowserRealRelay, "NOT_RUN");
assert.equal(report.evidence.localWalletConnectProductionVulnerabilities, 0);
assert.equal(report.evidence.localFixedTermInventoryAfter, report.evidence.localFixedTermInventoryBefore + 1);
assert.equal(report.evidence.localFixedTermEventCandidates, report.evidence.localFixedTermInventoryAfter - 1);
assert.equal(report.evidence.localFixedTermDuplicateRows, 0);
assert.equal(report.evidence.localFixedTermCheckpointAfterStatus, "RESUMED");
assert.equal(report.evidence.localFixedTermCheckpointRepeatedStatus, "RESUMED");
assert.equal(report.evidence.localFixedTermCheckpointRepeatedScannedBlocks, 0);
assert.deepEqual(report.evidence.localTransactionJournalStates, ["PENDING", "CONFIRMED", "REORGED"]);
assert.equal(report.evidence.localTransactionJournalReloadRecords, 2);
assert.equal(report.evidence.localTransactionJournalReloadRecovered, true);
assert.deepEqual(report.evidence.localTransactionRecoveryStates, [
  "PENDING",
  "RPC_UNAVAILABLE",
  "REORGED",
  "CONFIRMED",
  "REVERTED",
  "REPLACED"
]);
assert.equal(report.evidence.localTransactionAmbiguousStatesLocked, true);
assert.equal(report.evidence.localTransactionConfirmedStateUnlocked, true);
assert.equal(report.evidence.localTransactionTerminalStatesUnlocked, true);
assert.equal(report.evidence.localTransactionDuplicateWalletTransactions, 0);
assert.equal(report.evidence.localTransactionApprovalRestartDuplicateApprovals, 0);
assert.equal(report.evidence.localTransactionApprovalRestartProtocolTransactions, 1);
assert.equal(report.evidence.localTransactionMultiApprovalRestartVectors, 2);
assert.equal(report.evidence.localTransactionMultiApprovalRestartDuplicateApprovals, 0);
assert.equal(report.evidence.localTransactionJournalBindingIsolation, true);
assert.equal(report.evidence.localTransactionWalletRejectionBroadcasts, 0);
assert.equal(report.evidence.localTransactionWalletRejectionJournalRecords, 0);
assert.equal(report.evidence.localTransactionWalletRejectionRetryConfirmed, true);
assert.equal(report.evidence.localWalletConnectRejectionSafe, true);
assert.equal(report.evidence.localWalletSwitchFailuresSafe, true);
assert.equal(report.evidence.localWalletProviderRecoverySafe, true);
assert.equal(report.evidence.localTransactionProductPathsConfirmed, 3);
assert.equal(report.evidence.localProtocolWalletTransactions, 4);
assert.equal(report.evidence.localProtocolWalletConfirmed, 4);
assert.equal(report.evidence.localProtocolWalletFailureBroadcastDelta, 0);
assert.equal(report.evidence.localProtocolWalletRoundTripRestored, true);
const routerRun = JSON.parse(await readFile(new URL("fixtures/local-router-dex-lifecycle.json", frontendRoot), "utf8"));
assert.equal(report.evidence.localRouterDexTransactions, routerRun.browser.sentTransactions.length);
assert.equal(report.evidence.localRouterDexPartialFillRefund, 5000);
assert.equal(report.evidence.localRouterDexBoundarySelector, "0x850c6f76");
assert.equal(report.evidence.localRouterDexFailureSelector, "0x7d75c073");
assert.equal(report.evidence.localRouterDexFailureBroadcastDelta, 0);
assert.equal(report.evidence.localRouterDexRetainedJuniorFee, "13573869");
assert.equal(report.evidence.localSeniorRouterNotesOut, "800000000000000");
assert.equal(report.evidence.localSeniorRouterBoundarySelector, "0x850c6f76");
assert.equal(report.evidence.localSeniorRouterPreSubmitBroadcastDelta, 0);
assert.equal(report.evidence.localSeniorRouterConfirmationBroadcastDelta, 1);
assert.equal(report.evidence.localSeniorRouterRecoveredFromRpcFailure, true);
assert.equal(report.evidence.localSeniorRouterRoundTripRestored, true);
assert.equal(report.evidence.localDirectWalletTransactions, 14);
assert.equal(report.evidence.localDirectWalletProducts, 2);
assert.deepEqual(report.evidence.localDirectWalletBoundarySelectors, ["0xbc3944e7", "0xbc3944e7"]);
assert.equal(report.evidence.localDirectWalletBoundaryBroadcastDelta, 0);
assert.equal(report.evidence.localDirectWalletAtomicBoundaries, true);
assert.equal(report.evidence.localDirectWalletPerpRoundTrips, true);
assert.equal(report.evidence.localPairVaultWalletProducts, 2);
assert.deepEqual(report.evidence.localPairVaultWalletBoundarySelectors, ["0xe450d38c", "0xe450d38c"]);
assert.equal(report.evidence.localPairVaultWalletBoundaryBroadcastDelta, 0);
assert.equal(report.evidence.localPairVaultWalletAtomicBoundaries, true);
assert.equal(report.evidence.localPairVaultWalletExactRoundTrips, true);
assert(report.capabilityAudit.every((item) => item.present === false && item.allowed === false));
assert(report.gatedAudit.every((item) => item.presentInWalletModule && !item.presentOutsideWalletModule));
assert.equal(report.transactionMode.default, "preview");
assert.equal(report.transactionMode.chainId, 8453);
assert.equal(report.transactionMode.providerAdapter, "CAPABILITY-VALIDATED");
assert.equal(report.transactionMode.walletConnectImplementation, "INSTALLED_CONFIG_GATED");
assert.equal(report.transactionMode.walletConnectProvider, "@walletconnect/universal-provider");
assert.equal(report.transactionMode.walletConnectVersion, "2.26.1");
assert.equal(report.transactionMode.walletConnectRealDeviceAcceptance, "NOT_ACCEPTED");
assert.equal(report.transactionMode.receiptConfirmation, true);
assert.equal(report.transactionMode.canonicalBlockVerification, true);
assert.equal(report.transactionMode.durableJournalRecovery, true);
assert(report.unknownStates.length > 0);

for (const [relative, expected] of Object.entries(report.sourceHashes)) {
  const actual = sha256(await readFile(new URL(relative, frontendRoot)));
  assert.equal(actual, expected, `${relative}: release-candidate hash mismatch`);
}

console.log("frontend production release-candidate checks: ok");
