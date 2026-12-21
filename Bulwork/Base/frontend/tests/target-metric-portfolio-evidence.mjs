import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const readJson = async (name) => JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
const [apy, charts, currentRanges, marchRanges, monthEndRanges, portfolio, rounding, partialBoundary] = await Promise.all([
  readJson("target-apy-rounding-probes.json"),
  readJson("target-chart-formula-probes.json"),
  readJson("target-range-boundary-probes.json"),
  readJson("target-range-boundary-probes-march.json"),
  readJson("target-range-boundary-probes-month-end.json"),
  readJson("target-natural-portfolio-observations.json"),
  readJson("target-natural-portfolio-rounding.json"),
  readJson("target-partial-tranche-boundary.json")
]);

assert.equal(apy.observations.length, 7);
for (const observation of apy.observations) {
  const direction = observation.targetIsPerpSrPayer ? -1 : 1;
  const dailyRate = direction * Number(observation.targetFundingAmount) / Number(observation.srReserveValue);
  const independentlyFormatted = `${((1 + dailyRate) ** 365.25 - 1) * 100}`;
  assert.equal(`${Number(independentlyFormatted).toFixed(2)}%`, observation.observed.current, observation.id);
  assert.equal(observation.observed.current, observation.compoundedFormatted36525, observation.id);
}
assert(apy.observations.some((entry) => entry.compoundedFormatted36525 !== entry.compoundedFormatted365));

const expectedJunior = {
  "flat-one": ["1.00x", "1.05x"],
  "latest-spike": ["7.00x", "1.05x"],
  "arithmetic-sequence-regular": ["7.00x", "3.19x"],
  "arithmetic-sequence-irregular": ["7.00x", "4.48x"],
  "exact-seven-day-boundary": ["1.00x", "2.71x"]
};
assert.equal(charts.exposureObservations.length, 5);
for (const entry of charts.exposureObservations) {
  assert.deepEqual([entry.observed.metrics.current, entry.observed.metrics.sevenDay], expectedJunior[entry.id]);
}

function lastRuntimeMinSeconds(report, range) {
  const state = report.states.find((entry) => entry.range === range);
  const values = state.runtime.at(-1).datasets[0].data.map((entry) => Number(entry.x));
  return Math.min(...values) / 1000;
}

const expectedCutoffs = [
  [currentRanges, { "1M": 1793283556, "3M": 1788013156, "6M": 1780064356, "1Y": 1764425956 }],
  [marchRanges, { "1M": 1771156800, "3M": 1765800000, "6M": 1757937600, "1Y": 1742040000 }],
  [monthEndRanges, { "1M": 1772539200, "3M": 1767182400, "6M": 1759320000, "1Y": 1743422400 }]
];
for (const [report, cutoffs] of expectedCutoffs) {
  for (const [range, cutoff] of Object.entries(cutoffs)) assert.equal(lastRuntimeMinSeconds(report, range), cutoff, `${report.scenario} ${range}`);
}

assert.equal(portfolio.constraints.naturalPublicAddresses, true);
assert.equal(portfolio.constraints.privateKeyUsed, false);
assert.equal(portfolio.constraints.signatureRequested, false);
assert.equal(portfolio.constraints.transactionBroadcast, false);
assert.equal(rounding.classification, "TARGET-PUBLIC-LIVE/NATURAL-HOLDER/INTEGER-ROUNDING/DISPLAY-EXACT");
assert.equal(rounding.snapshotsStable, true);
assert.equal(rounding.positions.length, 3);
assert(rounding.positions.every((entry) => entry.displayMatches));
assert.deepEqual(rounding.positions.map((entry) => entry.claimSats), ["89091", "140458", "81307"]);
assert.deepEqual(rounding.positions.map((entry) => entry.target.usdValue), ["$53.33", "$84.08", "$48.67"]);

assert.equal(partialBoundary.classification, "TARGET-PUBLIC-READ-ONLY/BOUNDED-PARTIAL-MATURE-TRANCHE-CLOSURE");
assert.equal(partialBoundary.boundaries.matureClaimableSideCount, 1);
assert.equal(partialBoundary.snapshots.historicalPartial.isPartial, true);
assert.equal(partialBoundary.snapshots.immediatelyBeforeMaturity.isPartial, false);
assert.equal(partialBoundary.snapshots.immediatelyAfterMaturity.isPartial, false);
assert.equal(partialBoundary.snapshots.latest.isPartial, false);
assert(partialBoundary.activePartialTargetRows.length > 0);
assert(partialBoundary.activePartialTargetRows.every((entry) => entry.claimDivisionObservable === false));
assert.equal(partialBoundary.conclusion.status, "BOUNDED-NO-NATURAL-PARTIAL-MATURE-VECTOR");
assert.equal(partialBoundary.conclusion.exactPartialHolderClaimDivisionDiscriminated, false);

for (const observation of portfolio.observations) {
  const bytes = await readFile(new URL(`../fixtures/${observation.screenshot}`, import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), observation.screenshotSha256);
}

console.log("frontend target metric/portfolio evidence checks: APY 7/7, Junior 5/5, ranges 12/12, natural rows 3/3, partial-mature boundary closed");
