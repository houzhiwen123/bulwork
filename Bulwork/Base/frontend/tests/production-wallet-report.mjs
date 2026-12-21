import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(new URL("../fixtures/local-production-wallet.json", import.meta.url), "utf8"));
assert.equal(report.schemaVersion, 1);
assert.equal(report.classification, "SYNTHETIC-LOCAL/PRODUCTION-UI");
assert.match(report.account, /^0x[0-9a-f]{40}$/);
assert.equal(report.observation.sendCount, 2);
assert.deepEqual(report.duplicateSubmitProtection, {
  confirmClicks: 2,
  expectedWalletTransactions: 2,
  actualWalletTransactions: 2,
  duplicateWalletTransactions: 0
});
assert.equal(report.observation.horizontalOverflow, false);
assert.equal(report.journalBeforeReload.recordCount, 2);
assert(report.journalBeforeReload.statuses.every((status) => status === "CONFIRMED"));
assert.equal(report.journalAfterReload.recordCount, 2);
assert(report.journalAfterReload.recoveredReview.includes("CONFIRMED"));
assert.equal(report.recoveryStates.pending.status, "PENDING");
assert.equal(report.recoveryStates.pending.locked, "true");
assert.equal(report.recoveryStates.pending.sendDelta, 0);
assert.match(report.recoveryStates.pending.submitText, /PENDING/);
assert.equal(report.recoveryStates.rpcUnavailable.status, "RPC_UNAVAILABLE");
assert.equal(report.recoveryStates.rpcUnavailable.locked, "true");
assert.match(report.recoveryStates.rpcUnavailable.text, /recovery will continue automatically/);
assert.equal(report.recoveryStates.reorged.status, "REORGED");
assert.equal(report.recoveryStates.reorged.locked, "true");
assert.match(report.recoveryStates.reorged.text, /chain reorganization/);
assert.equal(report.recoveryStates.confirmed.status, "CONFIRMED");
assert.equal(report.recoveryStates.confirmed.locked, "false");
assert.equal(report.recoveryStates.reverted.status, "REVERTED");
assert.equal(report.recoveryStates.reverted.locked, "false");
assert.equal(report.recoveryStates.reverted.sendDelta, 0);
assert.match(report.recoveryStates.reverted.text, /reverted onchain/);
assert.equal(report.recoveryStates.replaced.status, "REPLACED");
assert.equal(report.recoveryStates.replaced.locked, "false");
assert.equal(report.recoveryStates.replaced.sendDelta, 0);
assert.match(report.recoveryStates.replaced.text, /replaced or dropped/);
assert.equal(report.approvalRestartRecovery.beforeReload.sendLog.length, 1);
assert.equal(report.approvalRestartRecovery.beforeReload.sendLog[0].kind, "approval");
assert.equal(report.approvalRestartRecovery.afterReload.sendLog.length, 2);
assert.deepEqual(report.approvalRestartRecovery.afterReload.sendLog.map((entry) => entry.kind), ["approval", "protocol"]);
assert.equal(report.approvalRestartRecovery.duplicateApprovals, 0);
assert.equal(report.approvalRestartRecovery.afterReload.locked, "false");
for (const recovery of Object.values(report.multiApprovalRestartRecovery)) {
  assert.equal(recovery.duplicateApprovals, 0);
  assert.equal(recovery.afterReload.sendLog.filter((entry) => entry.kind === "approval").length, 2);
  assert.equal(recovery.afterReload.sendLog.filter((entry) => entry.kind === "protocol").length, 1);
  assert(recovery.afterReload.records.every((record) => record.status === "CONFIRMED"));
}
assert.equal(report.multiApprovalRestartRecovery.afterFirstApproval.beforeReload.sendLog.length, 1);
assert.equal(report.multiApprovalRestartRecovery.afterBothApprovals.beforeReload.sendLog.length, 2);
assert.equal(report.journalBindingIsolation.basePrimary.locked, "true");
assert.equal(report.journalBindingIsolation.alternate.locked, "false");
assert.equal(report.journalBindingIsolation.alternate.recoveryStatus, null);
assert.equal(report.journalBindingIsolation.restoredAccount.recoveryStatus, "PENDING");
assert.equal(report.journalBindingIsolation.wrongChain.wallet, "SWITCH TO BASE");
assert.equal(report.journalBindingIsolation.wrongChain.locked, "false");
assert.equal(report.journalBindingIsolation.restoredChain.recoveryStatus, "PENDING");
assert.equal(report.journalBindingIsolation.disconnected.wallet, "CONNECT");
assert.equal(report.journalBindingIsolation.disconnected.recoveryStatus, null);
assert.equal(report.journalBindingIsolation.reconnected.recoveryStatus, "PENDING");
assert.equal(report.journalBindingIsolation.sendDelta, 0);
assert.equal(report.walletRejectionRecovery.rejected.sendLog.length, 0);
assert.equal(report.walletRejectionRecovery.rejected.records.length, 0);
assert.equal(report.walletRejectionRecovery.rejectedUi.locked, "false");
assert.equal(report.walletRejectionRecovery.rejectedUi.submitDisabled, false);
assert.match(report.walletRejectionRecovery.rejectedUi.text, /Wallet request rejected by user/);
assert.deepEqual(report.walletRejectionRecovery.afterRetry.sendLog.map((entry) => entry.kind), ["approval", "protocol"]);
assert(report.walletRejectionRecovery.afterRetry.records.every((record) => record.status === "CONFIRMED"));
assert.equal(report.connectionRequestRecovery.rejected.wallet, "CONNECT");
assert.match(report.connectionRequestRecovery.rejected.error, /Wallet request rejected by user/);
assert.equal(report.connectionRequestRecovery.rejected.sendLog.length, 0);
assert.equal(report.connectionRequestRecovery.rejected.recordCount, 0);
assert.match(report.connectionRequestRecovery.recovered.wallet, /0x0000/);
assert.equal(report.connectionRequestRecovery.recovered.error, null);
assert.equal(report.connectionRequestRecovery.recovered.sendLog.length, 0);
assert.equal(report.connectionRequestRecovery.recovered.recordCount, 0);
assert.equal(report.networkSwitchRecovery.rejected.wallet, "SWITCH TO BASE");
assert.match(report.networkSwitchRecovery.rejected.error, /Wallet request rejected by user/);
assert.equal(report.networkSwitchRecovery.rpcFailure.wallet, "SWITCH TO BASE");
assert.match(report.networkSwitchRecovery.rpcFailure.error, /Injected chain switch RPC failure/);
assert.match(report.networkSwitchRecovery.recoveredViaAddChain.wallet, /0x0000/);
assert.equal(report.networkSwitchRecovery.recoveredViaAddChain.error, null);
assert(report.networkSwitchRecovery.recoveredViaAddChain.methods.includes("wallet_addEthereumChain"));
assert.equal(report.providerTransportRecovery.before.recoveryStatus, "PENDING");
assert.equal(report.providerTransportRecovery.afterMessage.recoveryStatus, "PENDING");
assert.equal(report.providerTransportRecovery.afterMessage.locked, "true");
assert.equal(report.providerTransportRecovery.disconnected.wallet, "CONNECT");
assert.match(report.providerTransportRecovery.disconnected.error, /Provider transport disconnected/);
assert.equal(report.providerTransportRecovery.disconnected.recoveryStatus, null);
assert.equal(report.providerTransportRecovery.disconnected.locked, "false");
assert.equal(report.providerTransportRecovery.offlineRetry.sendLog.length, report.providerTransportRecovery.before.sendLog.length);
assert.equal(report.providerTransportRecovery.reconnected.recoveryStatus, "PENDING");
assert.equal(report.providerTransportRecovery.reconnected.locked, "true");
assert.equal(report.providerTransportRecovery.reconnected.error, null);
assert.equal(report.providerTransportRecovery.sendDelta, 0);
assert.deepEqual(Object.keys(report.productRecoveryMatrix), ["junior", "senior", "usd"]);
for (const product of Object.values(report.productRecoveryMatrix)) {
  assert(product.records.every((record) => record.status === "CONFIRMED"));
  assert.equal(product.locked, "false");
  assert.equal(product.sendLog.filter((entry) => entry.kind === "protocol").length, 1);
}
assert.equal(report.productRecoveryMatrix.junior.sendLog.filter((entry) => entry.kind === "approval").length, 1);
assert.equal(report.productRecoveryMatrix.senior.sendLog.filter((entry) => entry.kind === "approval").length, 1);
assert.equal(report.productRecoveryMatrix.usd.sendLog.filter((entry) => entry.kind === "approval").length, 0);
assert.equal(report.narrowOverflow, false);
assert.equal(report.portfolioNarrowOverflow, false);
assert.equal(report.portfolioObservation.evidence, "TARGET-OBSERVED/LOCAL-CLEANROOM-INVENTORY");
assert(report.portfolioObservation.text.includes("$13,615,186.19"));
assert(report.portfolioObservation.text.includes("166.03886 BTC"));
assert(report.portfolioObservation.text.includes("cbBTC-Jrt"));
assert.equal(report.fixedTermObservation.selector, "0x43027cbf");
assert.equal(report.fixedTermObservation.arrayLength, "1");
assert.equal(report.fixedTermObservation.horizontalOverflow, false);
assert(report.fixedTermObservation.text.includes("FINAL_SIMULATION_NO_ONCHAIN_MIN_OUT"));
assert.equal(report.juniorKeeperObservation.noteBalance, "0.000474");
assert(report.juniorKeeperObservation.text.includes("39.928789 cbBTC-Jr"));
assert(report.juniorKeeperObservation.text.includes("PROPORTIONAL · NO DEX"));
assert.equal(report.juniorKeeperObservation.horizontalOverflow, false);
assert.equal(report.seniorKeeperObservation.noteBalance, "10.672408");
assert(report.seniorKeeperObservation.text.includes("4.376288 USDC"));
assert(report.seniorKeeperObservation.text.includes("6.306321 cbBTC-Sr"));
assert.equal(report.seniorKeeperObservation.horizontalOverflow, false);
assert.equal(report.perpRedeemObservation.amount, "80.796985");
assert(report.perpRedeemObservation.text.includes("Minimum cbBTC to receive"));
assert(report.perpRedeemObservation.text.includes("Protocol"));
assert(report.perpRedeemObservation.text.includes("Flash"));
assert.equal(report.perpRedeemObservation.horizontalOverflow, false);
assert.equal(report.historyObservation.changed, true);
assert.equal(report.historyObservation.allPointCount, 11);
assert.equal(report.historyObservation.monthPointCount, 10);
assert.match(report.historyObservation.classification, /^LOCAL-CLEANROOM/);
assert.equal(report.historyObservation.horizontalOverflow, false);
for (const method of [
  "eth_call",
  "eth_estimateGas",
  "eth_sendTransaction",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getBlockByHash",
  "eth_blockNumber"
]) {
  assert(report.observation.methods.includes(method), `missing ${method}`);
}
assert(report.observation.review.includes("CONFIRMED"));
for (const screenshot of Object.values(report.screenshots)) {
  const image = await readFile(new URL(`../fixtures/${screenshot.file}`, import.meta.url));
  assert.equal(createHash("sha256").update(image).digest("hex"), screenshot.sha256);
}

console.log("frontend production wallet browser report checks: ok");
