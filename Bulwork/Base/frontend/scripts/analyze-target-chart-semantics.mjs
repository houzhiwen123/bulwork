import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  filterHistoryRange,
  formatPercent,
  juniorExposureMultiple,
  seniorFundingApyPercent,
  trailingJuniorExposure,
  trailingSeniorYieldPercent
} from "../src/chart-data.js";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const observationPath = resolve(frontendRoot, "fixtures/target-connected-data-observations.json");
const outputPath = resolve(frontendRoot, "fixtures/target-chart-semantics.json");
const observationBytes = await readFile(observationPath);
const observation = JSON.parse(observationBytes);

const request = (suffix) => observation.publicRequests.find((entry) => entry.route === "/senior" && entry.url.endsWith(suffix));
const events = request("/rebalance-events")?.publicProtocolData || [];
const controller = request("/perp-controller")?.publicProtocolData;
const tokens = request("/perp-tokens")?.publicProtocolData;
const seniorRoute = observation.routes.find((entry) => entry.path === "/senior");
const juniorRoute = observation.routes.find((entry) => entry.path === "/junior");
assert(events.length > 7 && controller && tokens && seniorRoute && juniorRoute);

const metric = (route, label) => {
  const lines = route.bodyText.split("\n").map((entry) => entry.trim()).filter(Boolean);
  const index = lines.indexOf(label);
  return index >= 0 ? lines[index + 1] : null;
};
const asOfTimestamp = Math.floor(Date.parse(observation.observedAt) / 1000);
const latest = events.at(-1);
const currentFunding = seniorFundingApyPercent(latest);
const sevenDayYield = trailingSeniorYieldPercent(events, asOfTimestamp);
const juniorCurrent = juniorExposureMultiple(latest);
const juniorSevenDay = trailingJuniorExposure(events, asOfTimestamp);
const selectedSevenDay = filterHistoryRange(events, "1W", asOfTimestamp);

const report = {
  schemaVersion: 1,
  classification: "TARGET-PUBLIC-DERIVED/NO-SOURCE/NO-WALLET",
  observedAt: observation.observedAt,
  evidenceSource: observationPath.split("/").at(-1),
  evidenceSourceSha256: createHash("sha256").update(observationBytes).digest("hex"),
  targetDisplay: {
    seniorCurrentApy: metric(seniorRoute, "APY"),
    seniorSevenDayYield: metric(seniorRoute, "7D ANNUALIZED YIELD"),
    juniorCurrentExposure: metric(juniorRoute, "CURRENT EXPOSURE"),
    juniorSevenDayExposure: metric(juniorRoute, "7D EXPOSURE")
  },
  publicInputs: {
    eventCount: events.length,
    asOfTimestamp: String(asOfTimestamp),
    firstTimestamp: events[0].blockTimestamp,
    lastTimestamp: latest.blockTimestamp,
    targetPerpJrVM: controller.targetPerpJrVM,
    currentPerpSrPrice: tokens.perpSr.pricePerShare,
    currentUnderlyingPrice: tokens.perpSr.underlyingPrice
  },
  derived: {
    seniorFundingApyCompoundedPercent: currentFunding,
    seniorFundingFormatted: formatPercent(currentFunding),
    seniorFundingMatchesDisplay: formatPercent(currentFunding) === metric(seniorRoute, "APY"),
    seniorSevenDayEventCount: selectedSevenDay.length,
    seniorSevenDayStartTimestamp: selectedSevenDay[0]?.blockTimestamp || null,
    seniorSevenDayEndTimestamp: selectedSevenDay.at(-1)?.blockTimestamp || null,
    seniorSevenDayCompoundedPercent: sevenDayYield,
    seniorSevenDayFormatted: formatPercent(sevenDayYield),
    seniorSevenDayMatchesDisplay: formatPercent(sevenDayYield) === metric(seniorRoute, "7D ANNUALIZED YIELD"),
    juniorCurrentExposure: juniorCurrent,
    juniorSevenDayTimeWeightedExposure: juniorSevenDay,
    juniorCurrentFormatted: juniorCurrent === null ? "—" : `${juniorCurrent.toFixed(2)}x`,
    juniorSevenDayFormatted: juniorSevenDay === null ? "—" : `${juniorSevenDay.toFixed(2)}x`
  },
  evidenceGrades: {
    juniorPerpJrVmMapping: "TARGET-DERIVED/MULTI-POINT-FIELD-MAPPING",
    seniorSevenDayYield: "TARGET-DERIVED/EXACT-DISPLAY-MATCH",
    seniorCurrentApy: "TARGET-BLACK-BOX/SEVEN-STATE-EXACT",
    juniorSevenDayAggregation: "TARGET-BLACK-BOX/FIVE-STATE-TIME-WEIGHTED-EXACT",
    rangeBoundaries: "TARGET-BLACK-BOX/THREE-ASOF-INCLUSIVE-CALENDAR"
  }
};

assert.equal(report.derived.seniorSevenDayMatchesDisplay, true);
assert.equal(report.derived.seniorFundingMatchesDisplay, true);
assert.equal(report.derived.juniorCurrentFormatted, report.targetDisplay.juniorCurrentExposure);
assert.equal(report.derived.juniorSevenDayFormatted, report.targetDisplay.juniorSevenDayExposure);
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`target chart semantics: ${events.length} events, 7D=${report.derived.seniorSevenDayFormatted}, current=${report.derived.seniorFundingFormatted}`);
