import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  buildAssetHistory,
  filterHistoryRange,
  formatPercent,
  juniorExposureMultiple,
  seniorFundingApyPercent,
  trailingJuniorExposure,
  trailingSeniorYieldPercent
} from "../src/chart-data.js";

const observation = JSON.parse(await readFile(new URL("../fixtures/target-connected-data-observations.json", import.meta.url), "utf8"));
const analysis = JSON.parse(await readFile(new URL("../fixtures/target-chart-semantics.json", import.meta.url), "utf8"));
const events = observation.publicRequests.find((entry) => entry.route === "/senior" && entry.url.endsWith("/rebalance-events")).publicProtocolData;
const asOfTimestamp = Math.floor(Date.parse(observation.observedAt) / 1000);

assert.equal(events.length, 79);
assert.equal(filterHistoryRange(events, "1W", asOfTimestamp).length, 8);
assert.equal(filterHistoryRange(events, "ALL", asOfTimestamp).length, 79);
assert.equal(buildAssetHistory(events, "1M", asOfTimestamp).selected.length, 32);
assert.equal(formatPercent(seniorFundingApyPercent(events.at(-1))), analysis.targetDisplay.seniorCurrentApy);
assert.equal(formatPercent(trailingSeniorYieldPercent(events, asOfTimestamp)), analysis.targetDisplay.seniorSevenDayYield);
assert.equal(`${juniorExposureMultiple(events.at(-1)).toFixed(2)}x`, analysis.targetDisplay.juniorCurrentExposure);
assert.equal(`${trailingJuniorExposure(events, asOfTimestamp).toFixed(2)}x`, analysis.targetDisplay.juniorSevenDayExposure);
const day = 86_400;
const controlledAsOf = 10 * day;
const exposureEvent = (timestamp, multiple) => ({ blockTimestamp: String(timestamp), perpJrVM: String(BigInt(multiple) * 10n ** 18n) });
assert.equal(trailingJuniorExposure([
  exposureEvent(controlledAsOf - 8 * day, 2),
  exposureEvent(controlledAsOf - 6 * day, 1),
  exposureEvent(controlledAsOf, 7)
], controlledAsOf), 8 / 7);
assert.equal(trailingJuniorExposure([
  exposureEvent(controlledAsOf - 7 * day, 7),
  exposureEvent(controlledAsOf - 5 * day, 1),
  exposureEvent(controlledAsOf, 9)
], controlledAsOf), 19 / 7);
assert.equal(trailingJuniorExposure([
  exposureEvent(controlledAsOf - 8 * day, 2),
  exposureEvent(controlledAsOf - 7 * day + 1, 1)
], controlledAsOf), (2 + 1 * (7 * day - 1)) / (7 * day));
const historyEvent = (timestamp) => ({ blockTimestamp: String(timestamp), perpJrVM: "1000000000000000000" });
const novemberAsOf = Date.parse("2026-11-29T14:19:16Z") / 1000;
assert.deepEqual(filterHistoryRange([
  historyEvent(novemberAsOf - 31 * day - 1),
  historyEvent(novemberAsOf - 31 * day),
  historyEvent(novemberAsOf)
], "1M").map((entry) => Number(entry.blockTimestamp)), [novemberAsOf - 31 * day, novemberAsOf]);
const marchAsOf = Date.parse("2026-03-15T12:00:00Z") / 1000;
assert.deepEqual(filterHistoryRange([
  historyEvent(marchAsOf - 28 * day - 1),
  historyEvent(marchAsOf - 28 * day),
  historyEvent(marchAsOf)
], "1M").map((entry) => Number(entry.blockTimestamp)), [marchAsOf - 28 * day, marchAsOf]);
const monthEndAsOf = Date.parse("2026-03-31T12:00:00Z") / 1000;
assert.deepEqual(filterHistoryRange([
  historyEvent(monthEndAsOf - 28 * day - 1),
  historyEvent(monthEndAsOf - 28 * day),
  historyEvent(monthEndAsOf)
], "1M").map((entry) => Number(entry.blockTimestamp)), [monthEndAsOf - 28 * day, monthEndAsOf]);
assert.equal(formatPercent(seniorFundingApyPercent({ rebalanceValue: "23596", perpSrReserveValue: "100000000", isPerpSrPayer: false })), "9.00%");
assert.equal(formatPercent(seniorFundingApyPercent({ rebalanceValue: "22815", perpSrReserveValue: "100000000", isPerpSrPayer: true })), "-8.00%");
assert.equal(formatPercent(seniorFundingApyPercent({ rebalanceValue: "0", perpSrReserveValue: "100000000", isPerpSrPayer: false })), "0.00%");
assert.equal(analysis.derived.seniorSevenDayMatchesDisplay, true);
assert.equal(analysis.evidenceGrades.seniorCurrentApy, "TARGET-BLACK-BOX/SEVEN-STATE-EXACT");
assert.equal(analysis.evidenceGrades.rangeBoundaries, "TARGET-BLACK-BOX/THREE-ASOF-INCLUSIVE-CALENDAR");

console.log("frontend target chart semantics checks: 79 events, exact 7D display match");
