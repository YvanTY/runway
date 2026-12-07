/**
 * Local storage, 30-day MTN cycle tracking, usage history and formatters.
 *
 * Only the background service worker writes usage history (recordTrafficReading /
 * recordDevicePresence), so there is a single writer and no double counting.
 */

const DAY_MS = 86400000;
export const GB = 1024 * 1024 * 1024;

export const DEFAULT_CONFIG = {
  baseUrl: "http://192.168.1.1",
  username: "admin",
  password: "",
  autoLogin: false,
  planName: "NoLimit Sprint",
  quotaGb: 400,
  cycleStart: "", // YYYY-MM-DD of the last MTN renewal; cycles repeat every 30 days
  renewalDay: 6, // legacy, only used to derive cycleStart once
  alertPercent: 80,
  workModeActive: false,
  nonWorkDownKbps: 1500,
  nonWorkUpKbps: 512,
  workModeBlockUrls: false,
  workModeDomains: ["tiktok.com", "instagram.com", "netflix.com", "facebook.com"],
  savedNonWorkRuleSnapshot: null,
};

export const PLAN_PRESETS = [
  { gb: 200, name: "NoLimit Explore", price: "14,900 F" },
  { gb: 300, name: "NoLimit Confort", price: "19,900 F" },
  { gb: 400, name: "NoLimit Sprint", price: "24,900 F" },
  { gb: 600, name: "NoLimit Turbo / PRO", price: "34,900 F" },
];

/* ---------------- dates ---------------- */

export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function hourKey(d = new Date()) {
  return `${dateKey(d)}T${String(d.getHours()).padStart(2, "0")}`;
}

export function parseDateKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ""));
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function deriveCycleStart(renewalDay, now = new Date()) {
  const day = Math.max(1, Math.min(28, Number(renewalDay) || 1));
  let d = new Date(now.getFullYear(), now.getMonth(), day);
  if (d > now) d = new Date(now.getFullYear(), now.getMonth() - 1, day);
  return dateKey(d);
}

/* ---------------- config ---------------- */

export async function getConfig() {
  const { config } = await chrome.storage.local.get("config");
  const merged = { ...DEFAULT_CONFIG, ...(config || {}) };
  if (!merged.cycleStart) {
    merged.cycleStart = deriveCycleStart(merged.renewalDay);
    await chrome.storage.local.set({ config: merged });
  }
  return merged;
}

export async function saveConfig(patch) {
  const cur = await getConfig();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ config: next });
  return next;
}

export async function getDeviceMeta() {
  const { deviceMeta } = await chrome.storage.local.get("deviceMeta");
  return deviceMeta || {};
}

export async function setDeviceMetaEntry(mac, patch) {
  const key = (mac || "").toUpperCase();
  const map = await getDeviceMeta();
  if (!key) return map;
  map[key] = { ...(map[key] || {}), ...patch };
  await chrome.storage.local.set({ deviceMeta: map });
  return map;
}

/* ---------------- billing cycle ---------------- */

/**
 * MTN Home plans last 30 days from the renewal date, so cycles are counted in
 * 30-day steps from cfg.cycleStart (not by calendar month).
 */
export function getCycleInfo(cfg, now = new Date()) {
  const base = parseDateKey(cfg.cycleStart) || parseDateKey(deriveCycleStart(cfg.renewalDay, now));
  const today = startOfDay(now);
  let n = Math.floor(Math.round((today - base) / DAY_MS) / 30);
  if (n < 0) n = 0;
  const start = addDays(base, n * 30);
  const end = addDays(start, 30);
  const daysElapsed = Math.round((today - start) / DAY_MS) + 1;
  const daysRemaining = Math.max(1, Math.round((end - today) / DAY_MS));
  const elapsedFraction = Math.min(1, Math.max(0, (now - start) / (30 * DAY_MS)));
  return {
    cycleKey: dateKey(start),
    start,
    end,
    daysElapsed: Math.min(30, Math.max(1, daysElapsed)),
    daysRemaining,
    elapsedFraction,
    totalDays: 30,
  };
}

/* ---------------- traffic readings ---------------- */

/** A reading is only trustworthy when the session is valid and the counters are present. */
export function isValidStats(stats) {
  if (!stats) return false;
  if (stats.loginfo !== undefined && stats.loginfo !== "ok") return false;
  return stats.monthly_rx_bytes !== undefined && stats.monthly_rx_bytes !== "" && stats.monthly_tx_bytes !== "";
}

export function routerBytesFromStats(stats) {
  const tx = Number(stats.monthly_tx_bytes || 0);
  const rx = Number(stats.monthly_rx_bytes || 0);
  const delta = Number(stats.traffic_alined_delta || 0);
  return Math.max(0, tx + rx + delta);
}

const EMPTY_STATE = {
  v: 2,
  hasReading: false,
  lifetime: 0, // monotonic bytes counted by the extension
  lastRouterBytes: 0,
  cycleKey: "",
  cycleBase: 0, // lifetime value when the current cycle began
  daily: {}, // YYYY-MM-DD -> { first, last } lifetime values
  hourly: {}, // YYYY-MM-DDTHH -> { first, last }
  lastAlertCycleKey: "",
  lastForecastAlertCycleKey: "", // "won't last until renewal" warning, once per cycle
  skipNextDelta: false,
  lastUpdatedAt: 0,
};

export async function getCycleState() {
  const { cycleState } = await chrome.storage.local.get("cycleState");
  if (cycleState && cycleState.v === 2) return { ...EMPTY_STATE, ...cycleState };
  // v1 state (or none): v1 could add phantom "carry" bytes when the box session expired.
  // Start fresh; the first valid reading re-seeds the cycle from the box counter.
  const fresh = { ...EMPTY_STATE, lastAlertCycleKey: cycleState?.lastAlertCycleKey || "" };
  await chrome.storage.local.set({ cycleState: fresh });
  return fresh;
}

export function cycleUsedBytes(state) {
  return Math.max(0, (state.lifetime || 0) - (state.cycleBase || 0));
}

export function bucketUsage(bucket) {
  return bucket ? Math.max(0, (bucket.last || 0) - (bucket.first || 0)) : 0;
}

function prune(map, keep) {
  const keys = Object.keys(map).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - keep))) delete map[k];
}

/**
 * Records one box reading. Returns null (and changes nothing) for invalid readings,
 * e.g. when the box session has expired and the counters come back empty.
 */
export async function recordTrafficReading(stats, config, now = new Date()) {
  if (!isValidStats(stats)) return null;
  const routerBytes = routerBytesFromStats(stats);
  const info = getCycleInfo(config, now);
  const state = await getCycleState();

  let delta = 0;
  if (!state.hasReading) {
    // First reading: the box counter started at (or near) the renewal, so treat it as this cycle's usage.
    state.hasReading = true;
    state.lifetime = routerBytes;
    state.cycleBase = 0;
    state.cycleKey = info.cycleKey;
  } else if (state.skipNextDelta) {
    state.skipNextDelta = false;
  } else if (routerBytes >= state.lastRouterBytes) {
    delta = routerBytes - state.lastRouterBytes;
  } else if (routerBytes < state.lastRouterBytes * 0.5) {
    delta = routerBytes; // the box counter was reset (e.g. new calendar month)
  }
  // A small decrease (manual calibration) is ignored.

  const before = state.lifetime;
  state.lifetime += delta;
  state.lastRouterBytes = routerBytes;

  if (state.cycleKey !== info.cycleKey) {
    // Data counted up to this reading belongs to the cycle that just ended.
    state.cycleKey = info.cycleKey;
    state.cycleBase = state.lifetime;
  }

  const dk = dateKey(now);
  const hk = hourKey(now);
  state.daily[dk] = state.daily[dk] ? { ...state.daily[dk], last: state.lifetime } : { first: before, last: state.lifetime };
  state.hourly[hk] = state.hourly[hk] ? { ...state.hourly[hk], last: state.lifetime } : { first: before, last: state.lifetime };
  prune(state.daily, 120);
  prune(state.hourly, 96);

  state.lastUpdatedAt = now.getTime();
  await chrome.storage.local.set({ cycleState: state });
  return { state, routerBytes, cycleUsed: cycleUsedBytes(state), info };
}

export async function overrideCycleUsedGb(targetGb) {
  const state = await getCycleState();
  const target = Math.max(0, Number(targetGb) || 0) * GB;
  state.cycleBase = (state.lifetime || 0) - target;
  await chrome.storage.local.set({ cycleState: state });
  return state;
}

/** Call after calibrating the box counter so the jump isn't counted as usage. */
export async function markCalibrated() {
  const state = await getCycleState();
  state.skipNextDelta = true;
  await chrome.storage.local.set({ cycleState: state });
}

/* ---------------- device presence ---------------- */

export async function getDevLog() {
  const { devLog } = await chrome.storage.local.get("devLog");
  return devLog || { lastSampleAt: 0, devices: {} };
}

/** Adds online minutes for every device currently connected. */
export async function recordDevicePresence(devices, now = Date.now()) {
  const log = await getDevLog();
  const elapsedMin = log.lastSampleAt ? Math.max(0, Math.min(6, (now - log.lastSampleAt) / 60000)) : 0;
  const dk = dateKey(new Date(now));
  for (const d of devices || []) {
    const mac = (d.mac || "").toUpperCase();
    if (!mac) continue;
    const e = log.devices[mac] || { firstSeen: now, days: {} };
    e.name = d.hostname || e.name || "Unknown";
    e.ip = d.ip || e.ip || "";
    e.type = d.type || e.type || "wifi";
    e.lastSeen = now;
    e.days[dk] = Math.round(((e.days[dk] || 0) + elapsedMin) * 10) / 10;
    prune(e.days, 60);
    log.devices[mac] = e;
  }
  log.lastSampleAt = now;
  await chrome.storage.local.set({ devLog: log });
  return log;
}

/* ---------------- formatters ---------------- */

export function formatBytes(bytes, decimals = 2) {
  const b = Number(bytes) || 0;
  if (b <= 0) return "0 B";
  const k = 1024;
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(b) / Math.log(k)));
  return `${(b / Math.pow(k, i)).toFixed(i >= 2 ? decimals : 0)} ${units[i]}`;
}

export function formatGb(bytes) {
  const gb = (Number(bytes) || 0) / GB;
  if (gb >= 100) return `${gb.toFixed(0)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return formatBytes(bytes, 0);
}

/** bytesPerSec -> "4.2" (Mbps number as string) */
export function mbps(bytesPerSec) {
  const v = ((Number(bytesPerSec) || 0) * 8) / 1e6;
  return v >= 10 ? v.toFixed(0) : v.toFixed(1);
}

export function formatMinutes(min) {
  const m = Math.round(Number(min) || 0);
  if (m < 1) return "< 1m";
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatShortDate(d) {
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
