import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const readJson = async (name) => JSON.parse(await readFile(resolve(frontendRoot, "fixtures", name), "utf8"));
const [portfolio, scan, apyRpc] = await Promise.all([
  readJson("target-natural-portfolio-observations.json"),
  readJson("target-natural-portfolio-scan.json"),
  readJson("target-apy-rpc-observations.json")
]);

const WAD = 10n ** 18n;
const TEN = 10n;

function formatScaled(value, sourceDecimals, outputDecimals) {
  assert(sourceDecimals >= outputDecimals);
  const factor = TEN ** BigInt(sourceDecimals - outputDecimals);
  const rounded = (value + factor / 2n) / factor;
  if (outputDecimals === 0) return rounded.toString();
  const scale = TEN ** BigInt(outputDecimals);
  return `${rounded / scale}.${(rounded % scale).toString().padStart(outputDecimals, "0")}`;
}

function findRow(observationId, predicate) {
  const observation = portfolio.observations.find((entry) => entry.id === observationId)?.observation;
  assert(observation, `missing observation ${observationId}`);
  const row = observation.tables.flat().find(predicate);
  assert(row, `missing target row in ${observationId}`);
  return row;
}

function apyOracleSnapshot() {
  const call = apyRpc.calls.find((entry) => entry.signatures?.includes("UnderlyingOracle.getValidPrice()"));
  assert(call?.resultWords?.length === 1, "missing public oracle read in APY call graph");
  return {
    observedAt: apyRpc.observedAt,
    blockNumber: null,
    oracle: call.address,
    selector: call.selector,
    priceWad: BigInt(call.resultWords[0]).toString(),
    source: "target-apy-rpc-observations.json"
  };
}

const oracleBefore = portfolio.publicOracleBefore || apyOracleSnapshot();
const oracleAfter = portfolio.publicOracleAfter || oracleBefore;
assert.equal(oracleBefore.priceWad, oracleAfter.priceWad, "oracle price changed across the portfolio observation");
const priceWad = BigInt(oracleBefore.priceWad);

const perpHolderAddress = "0x5A42a1667D2e9656e364385fB1B982faD805cdCa";
const trancheHolderAddress = "0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b";
const perpCandidate = scan.candidates.find((entry) => entry.address.toLowerCase() === perpHolderAddress.toLowerCase());
const trancheCandidate = scan.candidates.find((entry) => entry.address.toLowerCase() === trancheHolderAddress.toLowerCase());
assert(perpCandidate && trancheCandidate);

function analyzePerp(className, tokenKey, targetLabel) {
  const position = perpCandidate.positions.find((entry) => entry.kind === "perp" && entry.class === className);
  const token = portfolio.publicBefore.tokens[tokenKey];
  assert(position && token);
  const balance = BigInt(position.balance);
  const totalSupply = BigInt(token.totalSupply);
  const reserveValue = BigInt(token.reserveValue);
  const claimSats = balance * reserveValue / totalSupply;
  const usdUnits1e8 = claimSats * priceWad / WAD;
  const row = findRow("perp-holder", (entry) => entry[1] === targetLabel);
  const predicted = {
    balance: formatScaled(balance, 8, 2),
    btcClaim: `${formatScaled(claimSats, 8, 5)} BTC`,
    usdValue: `$${formatScaled(usdUnits1e8, 8, 2)}`
  };
  const target = { balance: row[2], btcClaim: row[3], usdValue: row[4] };
  return {
    kind: "perp",
    class: className,
    token: position.token,
    holder: perpHolderAddress,
    balance: balance.toString(),
    reserveValue: reserveValue.toString(),
    totalSupply: totalSupply.toString(),
    claimFormula: "floor(balance * reserveValue / totalSupply)",
    claimSats: claimSats.toString(),
    usdFormula: "floor(claimSats * oraclePriceWad / 1e18)",
    usdUnits1e8: usdUnits1e8.toString(),
    target,
    predicted,
    displayMatches: JSON.stringify(target) === JSON.stringify(predicted)
  };
}

function analyzeMatureTranche() {
  const position = trancheCandidate.positions.find((entry) => entry.kind === "tranche" && entry.symbol === "cbBTC-JR-0xb557");
  assert(position && position.isMature);
  const balance = BigInt(position.balance);
  const supply = BigInt(position.supply);
  const totalClaimSats = BigInt(position.claim);
  const claimSats = balance * totalClaimSats / supply;
  const usdUnits1e8 = claimSats * priceWad / WAD;
  const row = findRow("tranche-holder", (entry) => entry[3] === position.symbol);
  const predicted = {
    balance: formatScaled(balance, 8, 2),
    btcClaim: `${formatScaled(claimSats, 8, 5)} BTC`,
    usdValue: `$${formatScaled(usdUnits1e8, 8, 2)}`
  };
  const target = { balance: row[4], btcClaim: row[5], usdValue: row[6] };
  return {
    kind: "fixed-term-tranche",
    class: position.class,
    token: position.token,
    symbol: position.symbol,
    bondId: position.bondId,
    holder: trancheHolderAddress,
    mature: true,
    balance: balance.toString(),
    trancheSupply: supply.toString(),
    totalClaimSats: totalClaimSats.toString(),
    claimFormula: "floor(balance * totalClaim / trancheSupply)",
    claimSats: claimSats.toString(),
    usdUnits1e8: usdUnits1e8.toString(),
    holderOwnsWholeSupply: balance === supply,
    target,
    predicted,
    displayMatches: JSON.stringify(target) === JSON.stringify(predicted)
  };
}

const positions = [
  analyzePerp("JR", "perpJr", "cbBTC-Jr"),
  analyzePerp("SR", "perpSr", "cbBTC-Sr"),
  analyzeMatureTranche()
];
assert(positions.every((entry) => entry.displayMatches));

const report = {
  schemaVersion: 1,
  classification: "TARGET-PUBLIC-LIVE/NATURAL-HOLDER/INTEGER-ROUNDING/DISPLAY-EXACT",
  observedAt: portfolio.observedAt,
  constraints: portfolio.constraints,
  snapshotsStable: JSON.stringify(portfolio.publicBefore.tokens) === JSON.stringify(portfolio.publicAfter.tokens)
    && oracleBefore.priceWad === oracleAfter.priceWad,
  oracle: { before: oracleBefore, after: oracleAfter },
  positions,
  displayRules: {
    tokenBalance: "8-decimal units rounded to 2 decimal places",
    btcClaim: "satoshi claim rounded to 5 BTC decimal places",
    usdValue: "floor(claimSats * oraclePriceWad / 1e18) in 1e-8 USD units, then rounded to 2 decimals"
  },
  unknowns: [
    "The natural mature tranche holder owns the full observed JR tranche supply, so partial-holder floor-versus-ceil claim division is not independently discriminated by this vector."
  ]
};

await writeFile(resolve(frontendRoot, "fixtures/target-natural-portfolio-rounding.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`target natural portfolio rounding: ${positions.length}/${positions.length} displayed rows match`);
