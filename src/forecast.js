/**
 * Will the premium data last until renewal?
 *
 * Pace = a blend of
 *   - the cycle average (everything used / time elapsed), which is robust, and
 *   - a recent-weighted average of full days (half-life 3 days), which reacts when habits change.
 *   The recent part gets more weight as more full days are known (up to 70% after a week).
 *
 * Uncertainty comes from how much daily usage swings. Over the N days left, the total
 * used varies by about sigma * sqrt(N), plus the error in the pace itself
 * (sigma / sqrt(n) per day, n = days of evidence). That gives a chance of lasting and a
 * likely run-out window instead of a single date.
 */
import { addDays, bucketUsage, dateKey } from "./storage.js";

const DAY_MS = 86400000;
const HALF_LIFE_DAYS = 3;

/** Full days of this cycle with recorded history, oldest first. */
export function fullDaySeries(state, info, now = new Date()) {
  const todayKey = dateKey(now);
  const out = [];
  let skippedFirst = false;
  for (let i = 0; i < 30; i++) {
    const date = addDays(info.start, i);
    const dk = dateKey(date);
    if (dk >= todayKey) break; // today is still running
    const bucket = state?.daily?.[dk];
    if (!bucket) continue; // computer off all day: unknown, not zero
    if (!skippedFirst) {
      // The first recorded day starts mid-day (renewal or install time), so it under-counts.
      skippedFirst = true;
      continue;
    }
    out.push({ dk, date, bytes: bucketUsage(bucket) });
  }
  return out;
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, error < 1.5e-7). */
function phi(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/**
 * @param {object} o
 *   o.quotaBytes, o.usedBytes   this cycle
 *   o.info                      getCycleInfo() result
 *   o.series                    fullDaySeries() result
 *   o.now                       Date
 */
export function forecastCycle({ quotaBytes, usedBytes, info, series, now = new Date() }) {
  const nowMs = now.getTime();
  const elapsedDays = Math.max(0.5, (nowMs - info.start.getTime()) / DAY_MS);
  const daysLeft = Math.max(0, (info.end.getTime() - nowMs) / DAY_MS);
  const used = Math.max(0, usedBytes);
  const remaining = Math.max(0, quotaBytes - used);

  const overall = used / elapsedDays;
  const n = series.length;
  let recent = overall;
  if (n) {
    let ws = 0;
    let s = 0;
    series.forEach((p, i) => {
      const w = Math.pow(0.5, (n - 1 - i) / HALF_LIFE_DAYS);
      ws += w;
      s += w * p.bytes;
    });
    recent = s / ws;
  }
  const recentWeight = 0.7 * Math.min(1, n / 7);
  const rate = recentWeight * recent + (1 - recentWeight) * overall;

  // Day-to-day swing. With few days, assume a typical household spread (45% of the pace).
  let sigma = 0.45 * rate;
  if (n >= 3) {
    const mean = series.reduce((a, p) => a + p.bytes, 0) / n;
    const variance = series.reduce((a, p) => a + (p.bytes - mean) ** 2, 0) / (n - 1);
    sigma = Math.max(Math.sqrt(variance), 0.2 * rate);
  }
  // The cycle average spans every elapsed day, so the pace rests on at least that much evidence.
  const nEff = Math.max(1, n, elapsedDays);

  const need = rate * daysLeft;
  const leftover = remaining - need; // negative = shortfall at renewal
  const projectedTotal = used + need;

  let probability;
  if (used >= quotaBytes) probability = 0;
  else if (daysLeft <= 0 || rate <= 0) probability = 1;
  else {
    const sd = sigma * Math.sqrt(daysLeft) * Math.sqrt(1 + daysLeft / nEff);
    probability = sd > 0 ? phi(leftover / sd) : leftover >= 0 ? 1 : 0;
  }

  const runOutDays = rate > 0 ? remaining / rate : Infinity; // from now
  const runOut = Number.isFinite(runOutDays) ? new Date(nowMs + runOutDays * DAY_MS) : null;

  // Likely window (~80%) for the run-out moment.
  let runOutEarly = null;
  let runOutLate = null;
  if (runOut) {
    const horizon = Math.max(1, runOutDays);
    const spread = 1.28 * sigma * Math.sqrt((1 + horizon / nEff) / horizon);
    const hi = rate + spread;
    const lo = Math.max(rate * 0.25, rate - spread);
    runOutEarly = new Date(nowMs + (remaining / hi) * DAY_MS);
    runOutLate = new Date(nowMs + (remaining / lo) * DAY_MS);
  }

  const safeRate = daysLeft > 0 ? remaining / daysLeft : remaining;
  const cutFraction = rate > 0 ? Math.max(0, 1 - safeRate / rate) : 0;

  let verdict = "safe";
  if (used >= quotaBytes) verdict = "out";
  else if (probability < 0.5) verdict = "short";
  else if (probability < 0.8) verdict = "tight";

  return {
    verdict,
    early: n < 3,
    fullDays: n,
    rate,
    overall,
    recent,
    sigma,
    safeRate,
    cutFraction,
    used,
    remaining,
    leftover,
    projectedTotal,
    probability,
    elapsedDays,
    daysLeft,
    runOut,
    runOutEarly,
    runOutLate,
    /** position of the run-out moment, in days since the cycle start */
    runOutX: runOut ? elapsedDays + runOutDays : Infinity,
  };
}
