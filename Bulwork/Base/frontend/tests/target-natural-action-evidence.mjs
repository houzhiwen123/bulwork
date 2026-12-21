import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(
  new URL("../fixtures/target-natural-action-flows.json", import.meta.url),
  "utf8"
));

assert.equal(report.schemaVersion, 2);
assert.equal(report.classification, "TARGET-CONFIRMED/PUBLIC-LIVE/NATURAL-HOLDER/READ-ONLY/PRE-SIGNATURE");
assert.deepEqual(report.safetySummary, {
  blockedTransactionAttempts: 5,
  signatureAttempts: 0,
  broadcastAttempts: 0,
  postSignatureOrBroadcastState: "UNKNOWN"
});
assert.equal(report.constraints.naturalPublicAddresses, true);
assert.equal(report.constraints.privateKeyUsed, false);
assert.equal(report.constraints.signaturesAllowed, false);
assert.equal(report.constraints.transactionBroadcastAllowed, false);
assert.equal(report.constraints.storageMutation, false);
assert.equal(report.constraints.targetSourceOrBundleRead, false);
assert.equal(typeof report.connect.connectFound, "boolean");
assert.equal(typeof report.connect.walletFound, "boolean");
assert(report.observations.every((observation) =>
  observation.bodyText.toLowerCase().includes(observation.account.slice(-4).toLowerCase())
));
assert.equal(report.flowDiagnostics.length, 5);

const byId = Object.fromEntries(report.flowDiagnostics.map((flow) => [flow.id, flow]));
assert.deepEqual(Object.keys(byId), [
  "fixed-term-redeem",
  "keeper-junior-withdraw",
  "keeper-senior-withdraw",
  "junior-perp-redeem",
  "senior-perp-redeem"
]);

const terminalCalls = (flow) =>
  (flow.afterRedeem || flow.afterWithdraw || flow.afterApprove).providerCalls.filter((call) => call.blocked);
const expectedTransactions = {
  "fixed-term-redeem": {
    to: "0xe8c13955caed9c009fd2b335a10986407958fde3",
    selector: "0x43027cbf"
  },
  "keeper-junior-withdraw": {
    to: "0xebee489b84c1b3408838a87a691a4370aed139db",
    selector: "0xdb006a75"
  },
  "keeper-senior-withdraw": {
    to: "0xe356d1ed9ad82ccc79e70f50abce08057e8d75f3",
    selector: "0xdb006a75"
  },
  "junior-perp-redeem": {
    to: "0x8cd04668292dc32f519972495c179e4f02c0e8ab",
    selector: "0x095ea7b3"
  },
  "senior-perp-redeem": {
    to: "0x4be28e7597a928835245a10e9161e0c44687b70b",
    selector: "0x095ea7b3"
  }
};
for (const [id, expected] of Object.entries(expectedTransactions)) {
  const calls = terminalCalls(byId[id]);
  assert.equal(calls.length, 1, id);
  assert.equal(calls[0].method, "eth_sendTransaction", id);
  assert.equal(calls[0].to.toLowerCase(), expected.to, id);
  assert.equal(calls[0].selector, expected.selector, id);
  assert.equal(calls[0].blocked, true, id);
}

assert.match(byId["fixed-term-redeem"].after.snapshot.bodyText, /4 bonds eligible \(1 mature, 3 ready to mature\)/);
assert.match(byId["fixed-term-redeem"].after.snapshot.bodyText, /TOTAL REDEMPTION\s+0\.00081 cbBTC/);
assert.match(byId["fixed-term-redeem"].afterRedeem.snapshot.bodyText, /User rejected the request\./);

assert.match(byId["keeper-junior-withdraw"].afterMax.snapshot.bodyText, /100\.00% of your balance/);
assert.match(byId["keeper-junior-withdraw"].afterNext.snapshot.bodyText, /Review your withdrawal/);
assert.match(byId["keeper-junior-withdraw"].afterNext.snapshot.bodyText, /39\.928789 cbBTC-Jr/);
assert.match(byId["keeper-junior-withdraw"].afterWithdraw.snapshot.bodyText, /Nothing was sent and nothing was spent\./);

assert.match(byId["keeper-senior-withdraw"].afterMax.snapshot.bodyText, /4\.376288USDC/);
assert.match(byId["keeper-senior-withdraw"].afterMax.snapshot.bodyText, /6\.306321cbBTC-Sr/);
assert.match(byId["keeper-senior-withdraw"].afterNext.snapshot.bodyText, /Review your withdrawal/);
assert.match(byId["keeper-senior-withdraw"].afterWithdraw.snapshot.bodyText, /Nothing was sent and nothing was spent\./);

for (const id of ["junior-perp-redeem", "senior-perp-redeem"]) {
  assert.equal(byId[id].toggle.clicked, true, id);
  assert.equal(byId[id].max.clicked, true, id);
  assert.match(byId[id].afterSubmit.snapshot.bodyText, /Redeeming cbBTC/);
  assert.match(byId[id].afterSubmit.snapshot.bodyText, /Minimum cbBTC to receive:/);
  assert.match(byId[id].afterSubmit.snapshot.bodyText, /APPROVE FUNDS/);
  assert.match(byId[id].afterApprove.snapshot.bodyText, /User rejected the request\./);
}

assert.match(byId["junior-perp-redeem"].afterSubmit.snapshot.bodyText, /SEND\s+85\.241061 cbBTC-Jr/);
assert.match(byId["senior-perp-redeem"].afterSubmit.snapshot.bodyText, /SEND\s+80\.796985 cbBTC-Sr/);

console.log("frontend target natural-action evidence checks: fixed redeem 1, Keeper withdraw 2, Perp redeem 2, signatures/broadcast 0");
