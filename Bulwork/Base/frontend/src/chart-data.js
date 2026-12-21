const DAY_SECONDS = 86_400;
const YEAR_DAYS = 365.25;

export const HISTORY_RANGES = Object.freeze({
  "1W": Object.freeze({ days: 7 }),
  "1M": Object.freeze({ months: 1 }),
  "3M": Object.freeze({ months: 3 }),
  "6M": Object.freeze({ months: 6 }),
  "1Y": Object.freeze({ years: 1 }),
  ALL: null
});

function numeric(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

export function normalizeHistoryEvents(events) {
  if (!Array.isArray(events)) return [];
  return events
    .filter((entry) => entry && numeric(entry.blockTimestamp) !== null)
    .map((entry) => ({ ...entry, blockTimestamp: String(entry.blockTimestamp) }))
    .sort((left, right) => Number(left.blockTimestamp) - Number(right.blockTimestamp));
}

export function filterHistoryRange(events, range, asOfTimestamp) {
  const normalized = normalizeHistoryEvents(events);
  const duration = HISTORY_RANGES[range] ?? null;
  if (duration === null || normalized.length === 0) return normalized;
  void asOfTimestamp;
  const asOf = Number(normalized.at(-1).blockTimestamp);
  const cutoffDate = new Date(asOf * 1000);
  if (duration.days) cutoffDate.setDate(cutoffDate.getDate() - duration.days);
  if (duration.months) cutoffDate.setMonth(cutoffDate.getMonth() - duration.months);
  if (duration.years) cutoffDate.setFullYear(cutoffDate.getFullYear() - duration.years);
  const cutoff = Math.floor(cutoffDate.getTime() / 1000);
  return normalized.filter((entry) => Number(entry.blockTimestamp) >= cutoff && Number(entry.blockTimestamp) <= asOf);
}

export function juniorExposureMultiple(event) {
  const value = numeric(event?.perpJrVM);
  return value === null ? null : value / 1e18;
}

export function seniorFundingApyPercent(event) {
  const value = numeric(event?.rebalanceValue);
  const reserve = numeric(event?.perpSrReserveValue);
  if (value === null || reserve === null || reserve <= 0) return null;
  const direction = event.isPerpSrPayer ? -1 : 1;
  const dailyRate = direction * value / reserve;
  if (dailyRate <= -1) return -100;
  return (Math.pow(1 + dailyRate, YEAR_DAYS) - 1) * 100;
}

export function seniorUsdIndex(event) {
  const perpPrice = numeric(event?.perpSrPrice);
  const underlyingPrice = numeric(event?.underlyingPrice);
  if (perpPrice === null || underlyingPrice === null || perpPrice <= 0 || underlyingPrice <= 0) return null;
  return perpPrice * underlyingPrice;
}

export function annualizedReturnPercent(first, last) {
  const firstIndex = seniorUsdIndex(first);
  const lastIndex = seniorUsdIndex(last);
  const firstTimestamp = numeric(first?.blockTimestamp);
  const lastTimestamp = numeric(last?.blockTimestamp);
  if (firstIndex === null || lastIndex === null || firstTimestamp === null || lastTimestamp === null) return null;
  const elapsed = lastTimestamp - firstTimestamp;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return null;
  return (Math.pow(lastIndex / firstIndex, YEAR_DAYS * DAY_SECONDS / elapsed) - 1) * 100;
}

export function trailingSeniorYieldPercent(events, asOfTimestamp, windowSeconds = 7 * DAY_SECONDS) {
  const normalized = normalizeHistoryEvents(events);
  if (normalized.length < 2) return null;
  const asOf = numeric(asOfTimestamp) ?? Number(normalized.at(-1).blockTimestamp);
  const selected = normalized.filter((entry) => {
    const timestamp = Number(entry.blockTimestamp);
    return timestamp > asOf - windowSeconds && timestamp <= asOf;
  });
  if (selected.length < 2) return null;
  return annualizedReturnPercent(selected[0], selected.at(-1));
}

export function trailingJuniorExposure(events, asOfTimestamp, windowSeconds = 7 * DAY_SECONDS) {
  const normalized = normalizeHistoryEvents(events);
  if (normalized.length === 0) return null;
  const asOf = numeric(asOfTimestamp) ?? Number(normalized.at(-1).blockTimestamp);
  const windowStart = asOf - windowSeconds;
  const stateAtWindowStart = normalized.filter((entry) => Number(entry.blockTimestamp) <= windowStart).at(-1);
  let exposure = juniorExposureMultiple(stateAtWindowStart);
  let cursor = windowStart;
  let weightedExposureSeconds = 0;
  let coveredSeconds = 0;
  for (const entry of normalized.filter((value) => {
    const timestamp = Number(value.blockTimestamp);
    return timestamp > windowStart && timestamp <= asOf;
  })) {
    const timestamp = Number(entry.blockTimestamp);
    if (exposure !== null) {
      weightedExposureSeconds += exposure * (timestamp - cursor);
      coveredSeconds += timestamp - cursor;
    }
    exposure = juniorExposureMultiple(entry);
    cursor = timestamp;
  }
  if (exposure !== null) {
    weightedExposureSeconds += exposure * (asOf - cursor);
    coveredSeconds += asOf - cursor;
  }
  return coveredSeconds === 0 ? null : weightedExposureSeconds / coveredSeconds;
}

export function buildAssetHistory(events, range, asOfTimestamp) {
  const selected = filterHistoryRange(events, range, asOfTimestamp);
  return {
    selected,
    junior: selected.map(juniorExposureMultiple).filter((value) => value !== null),
    senior: selected.map(seniorFundingApyPercent).filter((value) => value !== null)
  };
}

export function formatExposure(value) {
  return value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(2)}x`;
}

export function formatPercent(value) {
  return value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(2)}%`;
}
