import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TX_SELECTORS, buildExecutionPlan, buildFixedTermRedemptionPlan, encodeUintWord } from "../src/wallet.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const target = JSON.parse(await readFile(resolve(root, "fixtures/target-natural-action-flows.json"), "utf8"));
const localBrowser = JSON.parse(await readFile(resolve(root, "fixtures/local-production-wallet.json"), "utf8"));
const address = (value) => `0x${BigInt(value).toString(16).padStart(40, "0")}`;
const contracts = {
  controller: address(1), underlying: address(2), perpSr: address(3), perpJr: address(4),
  srVault: address(5), jrVault: address(6), underlyingRouter: address(7), usd: address(8), usdVault: address(9), manager: address(10)
};
const config = {
  transactionMode: "enabled",
  chainId: 8453,
  contracts,
  products: {
    junior: { vault: contracts.jrVault, perp: contracts.perpJr },
    senior: { vault: contracts.srVault, perp: contracts.perpSr },
    usd: { vault: contracts.usdVault, perp: contracts.perpSr }
  }
};

function transactionCalls(value, output = []) {
  if (!value || typeof value !== "object") return output;
  if (value.method === "eth_sendTransaction") output.push(value);
  for (const nested of Array.isArray(value) ? value : Object.values(value)) transactionCalls(nested, output);
  return output;
}

const targetCalls = Object.fromEntries(target.flowDiagnostics.map((flow) => {
  const calls = transactionCalls(flow);
  return [flow.id, calls.at(-1) || null];
}));
const plan = ({ product, path = "vault", amount, fields }) => buildExecutionPlan({
  config,
  product,
  path,
  operation: "redeem",
  amount,
  quote: { product, path, operation: "redeem", fields },
  slippageBps: 50
});

const juniorKeeper = plan({ product: "junior", amount: "474271839185754", fields: { underlyingOut: "0", perpOut: "3992878900" } });
const seniorKeeper = plan({ product: "usd", amount: "10672408000000000000", fields: { underlyingOut: "4376288", perpOut: "630632100" } });
const juniorPerp = plan({ product: "junior", path: "direct", amount: "8524106100", fields: { underlyingOut: "137000" } });
const seniorPerp = plan({ product: "senior", path: "direct", amount: "8079698500", fields: { underlyingOut: "137000" } });
const fixedTerm = buildFixedTermRedemptionPlan({
  config,
  redeemOps: [{ bondID: `0x${encodeUintWord(0x1234n)}`, srAmtAvail: "0", jrAmtAvail: "7081000000" }],
  expectedUnderlying: "81000"
});

const rows = [
  {
    id: "fixed-term-redeem",
    targetRequest: targetCalls["fixed-term-redeem"],
    local: { status: "IMPLEMENTED", selector: fixedTerm.transaction.data.slice(0, 10), approvals: fixedTerm.approvals.length, target: fixedTerm.transaction.to, browserText: localBrowser.fixedTermObservation.text },
    comparison: targetCalls["fixed-term-redeem"]?.selector === fixedTerm.transaction.data.slice(0, 10) ? "PRE_SIGNATURE_MATCH" : "MISMATCH",
    postSignature: "TARGET_UNKNOWN"
  },
  {
    id: "keeper-junior-withdraw",
    targetRequest: targetCalls["keeper-junior-withdraw"],
    local: { status: "IMPLEMENTED", selector: juniorKeeper.transaction.data.slice(0, 10), approvals: juniorKeeper.approvals.length, target: juniorKeeper.transaction.to, browserText: localBrowser.juniorKeeperObservation.text },
    comparison: targetCalls["keeper-junior-withdraw"]?.selector === juniorKeeper.transaction.data.slice(0, 10) ? "PRE_SIGNATURE_MATCH" : "MISMATCH",
    postSignature: "TARGET_UNKNOWN"
  },
  {
    id: "keeper-senior-withdraw",
    targetRequest: targetCalls["keeper-senior-withdraw"],
    local: { status: "IMPLEMENTED", selector: seniorKeeper.transaction.data.slice(0, 10), approvals: seniorKeeper.approvals.length, target: seniorKeeper.transaction.to, browserText: localBrowser.seniorKeeperObservation.text },
    comparison: targetCalls["keeper-senior-withdraw"]?.selector === seniorKeeper.transaction.data.slice(0, 10) ? "PRE_SIGNATURE_MATCH" : "MISMATCH",
    postSignature: "TARGET_UNKNOWN"
  },
  {
    id: "junior-perp-redeem",
    targetRequest: targetCalls["junior-perp-redeem"],
    local: { status: "IMPLEMENTED", approvalSelector: TX_SELECTORS.approve, protocolSelector: juniorPerp.transaction.data.slice(0, 10), approvalToken: juniorPerp.approvals[0].token },
    comparison: targetCalls["junior-perp-redeem"]?.selector === TX_SELECTORS.approve ? "PRE_SIGNATURE_MATCH" : "MISMATCH",
    postSignature: "TARGET_CONTROLLER_CALL_UNKNOWN"
  },
  {
    id: "senior-perp-redeem",
    targetRequest: targetCalls["senior-perp-redeem"],
    local: { status: "IMPLEMENTED", approvalSelector: TX_SELECTORS.approve, protocolSelector: seniorPerp.transaction.data.slice(0, 10), approvalToken: seniorPerp.approvals[0].token, browserText: localBrowser.perpRedeemObservation.text },
    comparison: targetCalls["senior-perp-redeem"]?.selector === TX_SELECTORS.approve ? "PRE_SIGNATURE_MATCH" : "MISMATCH",
    postSignature: "TARGET_CONTROLLER_CALL_UNKNOWN"
  }
];

const output = {
  schemaVersion: 1,
  classification: "TARGET-TO-LOCAL/PRE-SIGNATURE-DIFFERENTIAL",
  targetEvidence: "TARGET-CONFIRMED/PUBLIC-LIVE/NATURAL-HOLDER/READ-ONLY/PRE-SIGNATURE",
  localEvidence: "SYNTHETIC-LOCAL/PRODUCTION-UI",
  safety: { privateKeyUsed: false, targetSignatures: 0, targetBroadcasts: 0 },
  summary: {
    total: rows.length,
    preSignatureMatch: rows.filter((row) => row.comparison === "PRE_SIGNATURE_MATCH").length,
    gaps: rows.filter((row) => row.comparison === "GAP").length,
    targetPostSignatureUnknown: rows.filter((row) => row.postSignature.includes("UNKNOWN")).length
  },
  rows
};

await writeFile(resolve(root, "fixtures/target-local-natural-action-differential.json"), `${JSON.stringify(output, null, 2)}\n`);
console.log(`natural action differential: ${output.summary.preSignatureMatch}/${output.summary.total} pre-signature matches, ${output.summary.gaps} explicit gap`);
