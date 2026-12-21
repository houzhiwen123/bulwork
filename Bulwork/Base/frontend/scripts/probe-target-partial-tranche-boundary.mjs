import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const repositoryRoot = resolve(frontendRoot, "..");
const outputPath = resolve(frontendRoot, "fixtures/target-partial-tranche-boundary.json");
const apiRoot = "https://api.2factor.finance/2factor/base";
const rpcUrl = "https://api.2factor.finance/rpc/base";
const holder = "0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b";
const tranche = "0x1cc60029d6ef7f87ef77cd515267528c562d2b9e";
const symbol = "cbBTC-JR-0xb557";
const historicalPartialBlock = 51_777_385;
const maturityBlock = 52_953_160;
const maturityTransaction = "0x8aeb7a4bcd0c492110e3ff9ce1a82ddb2c6a392f8224dfa8bf5a21ffdf60e3c3";
const BALANCE_OF = "0x70a08231";
const TOTAL_SUPPLY = "0x18160ddd";

const readLocalJson = async (path) => JSON.parse(await readFile(resolve(repositoryRoot, path), "utf8"));

async function readTargetJson(endpoint) {
  const response = await fetch(`${apiRoot}/${endpoint}`, { headers: { accept: "application/json" } });
  assert.equal(response.ok, true, `HTTP ${response.status} from ${endpoint}`);
  return await response.json();
}

function encodeBalanceOf(account) {
  return `${BALANCE_OF}${account.toLowerCase().slice(2).padStart(64, "0")}`;
}

function blockTag(blockNumber) {
  return `0x${blockNumber.toString(16)}`;
}

async function rpcBatch(calls) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(calls.map((call, index) => ({ jsonrpc: "2.0", id: index + 1, ...call })))
  });
  assert.equal(response.ok, true, `RPC HTTP ${response.status}`);
  const payload = await response.json();
  const byId = new Map(payload.map((entry) => [entry.id, entry]));
  return calls.map((_, index) => {
    const entry = byId.get(index + 1);
    assert(entry && !entry.error, entry?.error?.message || `missing RPC response ${index + 1}`);
    return entry.result;
  });
}

function claimableMatureSides(bonds) {
  return bonds.flatMap((bond) => [
    { class: "SR", token: bond.seniorTranche?.id, symbol: bond.seniorTranche?.symbol, claim: bond.srClaim, supply: bond.srSupply, bond },
    { class: "JR", token: bond.juniorTranche?.id, symbol: bond.juniorTranche?.symbol, claim: bond.jrClaim, supply: bond.jrSupply, bond }
  ]).filter((side) => side.bond.isMature && BigInt(side.claim || 0) > 0n && BigInt(side.supply || 0) > 0n);
}

function state(balanceHex, supplyHex, block) {
  const balance = BigInt(balanceHex);
  const totalSupply = BigInt(supplyHex);
  return {
    block,
    balance: balance.toString(),
    totalSupply: totalSupply.toString(),
    isNonZero: balance > 0n,
    isPartial: balance > 0n && balance < totalSupply,
    holderShareNumerator: balance.toString(),
    holderShareDenominator: totalSupply.toString()
  };
}

const [current, older, replay, scan, portfolio] = await Promise.all([
  readTargetJson("bonds"),
  readTargetJson("bonds-older"),
  readLocalJson("evidence/target-real-holder-exit-replay.json"),
  readLocalJson("frontend/fixtures/target-natural-portfolio-scan.json"),
  readLocalJson("frontend/fixtures/target-natural-portfolio-observations.json")
]);
const bonds = [...(current.data?.bonds || []), ...(older.data?.bonds || [])];
const matureSides = claimableMatureSides(bonds);
const selected = matureSides.find((entry) => entry.token?.toLowerCase() === tranche.toLowerCase());
assert(selected, "public Bond API no longer exposes the selected mature tranche");

const calls = [
  { method: "eth_blockNumber", params: [] },
  { method: "eth_getTransactionReceipt", params: [maturityTransaction] },
  { method: "eth_call", params: [{ to: tranche, data: encodeBalanceOf(holder) }, blockTag(historicalPartialBlock)] },
  { method: "eth_call", params: [{ to: tranche, data: TOTAL_SUPPLY }, blockTag(historicalPartialBlock)] },
  { method: "eth_call", params: [{ to: tranche, data: encodeBalanceOf(holder) }, blockTag(maturityBlock - 1)] },
  { method: "eth_call", params: [{ to: tranche, data: TOTAL_SUPPLY }, blockTag(maturityBlock - 1)] },
  { method: "eth_call", params: [{ to: tranche, data: encodeBalanceOf(holder) }, blockTag(maturityBlock)] },
  { method: "eth_call", params: [{ to: tranche, data: TOTAL_SUPPLY }, blockTag(maturityBlock)] },
  { method: "eth_call", params: [{ to: tranche, data: encodeBalanceOf(holder) }, "latest"] },
  { method: "eth_call", params: [{ to: tranche, data: TOTAL_SUPPLY }, "latest"] },
  { method: "eth_getBlockByNumber", params: [blockTag(historicalPartialBlock), false] },
  { method: "eth_getBlockByNumber", params: [blockTag(maturityBlock - 1), false] },
  { method: "eth_getBlockByNumber", params: [blockTag(maturityBlock), false] }
];
const [
  latestBlockHex,
  maturityReceipt,
  partialBalance,
  partialSupply,
  preMaturityBalance,
  preMaturitySupply,
  postMaturityBalance,
  postMaturitySupply,
  latestBalance,
  latestSupply,
  partialBlockData,
  preMaturityBlockData,
  maturityBlockData
] = await rpcBatch(calls);

assert.equal(Number(BigInt(maturityReceipt.blockNumber)), maturityBlock);
assert.equal(maturityReceipt.status, "0x1");
const historicalPartial = state(partialBalance, partialSupply, historicalPartialBlock);
const immediatelyBeforeMaturity = state(preMaturityBalance, preMaturitySupply, maturityBlock - 1);
const immediatelyAfterMaturity = state(postMaturityBalance, postMaturitySupply, maturityBlock);
const latest = state(latestBalance, latestSupply, Number(BigInt(latestBlockHex)));
assert.equal(historicalPartial.isPartial, true);
assert.equal(immediatelyBeforeMaturity.isPartial, false);
assert.equal(immediatelyAfterMaturity.isPartial, false);
assert.equal(latest.isPartial, false);
assert.equal(immediatelyBeforeMaturity.balance, immediatelyBeforeMaturity.totalSupply);
assert.equal(immediatelyAfterMaturity.balance, immediatelyAfterMaturity.totalSupply);
assert.equal(latest.balance, latest.totalSupply);

const controllerVector = replay.vectors.find((entry) => entry.layer === "Controller");
const returnedTranche = replay.controller_assets.find((entry) => entry.token.toLowerCase() === tranche.toLowerCase());
assert(controllerVector && returnedTranche);
assert.equal(controllerVector.block_number, historicalPartialBlock);
assert.equal(BigInt(returnedTranche.user_delta).toString(), historicalPartial.balance);

const holderScan = scan.candidates.find((entry) => entry.address.toLowerCase() === holder.toLowerCase());
const targetObservation = portfolio.observations.find((entry) => entry.address.toLowerCase() === holder.toLowerCase())?.observation;
assert(holderScan && targetObservation);
const fixedTermRows = targetObservation.tables.flat().filter((row) => row.length >= 7 && row[3]?.startsWith("cbBTC-"));
const activePartialRows = holderScan.positions.filter((position) =>
  position.kind === "tranche" && !position.isMature && BigInt(position.balance) > 0n && BigInt(position.balance) < BigInt(position.supply || 0)
).map((position) => {
  const row = fixedTermRows.find((entry) => entry[3] === position.symbol);
  assert(row, `missing target Portfolio row for ${position.symbol}`);
  return {
    token: position.token,
    symbol: position.symbol,
    balance: position.balance,
    totalSupply: position.supply,
    targetBtcClaim: row[5],
    targetUsdValue: row[6],
    claimDivisionObservable: row[5] !== "-" && row[6] !== "-"
  };
});
assert(activePartialRows.length > 0);
assert(activePartialRows.every((entry) => entry.claimDivisionObservable === false));

const report = {
  schemaVersion: 1,
  classification: "TARGET-PUBLIC-READ-ONLY/BOUNDED-PARTIAL-MATURE-TRANCHE-CLOSURE",
  observedAt: new Date().toISOString(),
  constraints: {
    publicNaturalAddress: true,
    publicApiAndArchiveRpcOnly: true,
    privateKeyUsed: false,
    signatureRequested: false,
    transactionBroadcast: false,
    dealOrStoreUsed: false,
    targetSourceOrBundleRead: false
  },
  boundaries: {
    apiCurrentBondCount: current.data?.bonds?.length || 0,
    apiOlderBondCount: older.data?.bonds?.length || 0,
    matureClaimableSideCount: matureSides.length,
    matureClaimableSides: matureSides.map((entry) => ({
      class: entry.class,
      token: entry.token,
      symbol: entry.symbol,
      claim: entry.claim,
      supply: entry.supply,
      bondId: entry.bond.id,
      maturityDate: entry.bond.maturityDate
    }))
  },
  naturalHolder: {
    holder,
    tranche,
    symbol,
    acquisitionTransaction: controllerVector.transaction_hash,
    acquisitionTransactionIndex: controllerVector.transaction_index,
    maturityTransaction,
    maturityTransactionIndex: Number(BigInt(maturityReceipt.transactionIndex))
  },
  snapshots: {
    historicalPartial: { ...historicalPartial, timestamp: Number(BigInt(partialBlockData.timestamp)) },
    immediatelyBeforeMaturity: { ...immediatelyBeforeMaturity, timestamp: Number(BigInt(preMaturityBlockData.timestamp)) },
    immediatelyAfterMaturity: { ...immediatelyAfterMaturity, timestamp: Number(BigInt(maturityBlockData.timestamp)) },
    latest
  },
  activePartialTargetRows: activePartialRows,
  conclusion: {
    status: "BOUNDED-NO-NATURAL-PARTIAL-MATURE-VECTOR",
    historicalNaturalPartialObserved: true,
    partialAtMaturityObserved: false,
    currentPartialMatureObserved: false,
    exactPartialHolderClaimDivisionDiscriminated: false,
    reason: "The natural holder owned only part of the tranche after its historical Controller exit, but all other supply had been burned before maturity. Current partial tranches display '-' for BTC Claim and USD Value, so no public natural state exposes the partial-holder mature claim division."
  }
};

await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`target partial tranche boundary: historical partial ${historicalPartial.balance}/${historicalPartial.totalSupply}; mature partial vectors 0`);
