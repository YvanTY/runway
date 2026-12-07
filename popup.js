import { RouterAPI } from "./src/router-api.js";
import { icon, hydrateIcons } from "./src/icons.js";
import { renderLineChart, niceTicks, monotonePath } from "./src/charts.js";
import { forecastCycle, fullDaySeries } from "./src/forecast.js";
import {
  GB,
  PLAN_PRESETS,
  getConfig,
  saveConfig,
  getDeviceMeta,
  setDeviceMetaEntry,
  getCycleState,
  getDevLog,
  getCycleInfo,
  cycleUsedBytes,
  bucketUsage,
  isValidStats,
  routerBytesFromStats,
  overrideCycleUsedGb,
  markCalibrated,
  dateKey,
  hourKey,
  addDays,
  formatBytes,
  formatGb,
  formatMinutes,
  formatShortDate,
  mbps,
} from "./src/storage.js";

const $ = (id) => document.getElementById(id);
const api = new RouterAPI();

const S = {
  config: null,
  meta: {},
  cycle: null,
  devLog: { devices: {} },
  stats: {},
  devices: [],
  selfMac: "",
  rate: { enabled: false, rules: [] },
  mac: { mode: "0", blackList: [], whiteList: [] },
  url: { enabled: false, blackRules: [] },
  sleep: {},
  net: {},
  firmware: "",
  live: { down: 0, up: 0, routerBytes: null, connected: true, netType: "", uptime: 0 },
  spark: new Array(60).fill(0),
  selectedDay: null,
  view: "home",
  timers: [],
  relogging: false,
};

const VIEW_META = {
  home: ["Overview", () => greeting()],
  usage: ["Usage", () => "This cycle, day by day"],
  devices: ["Devices", () => `${S.devices.length} connected now`],
  control: ["Control", () => "Speed, Work Mode, blocking"],
  tools: ["Tools", () => "Plan, counter, network"],
};

/* ================= helpers ================= */

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function iconEl(name, cls = "") {
  const span = el("span", cls);
  span.innerHTML = icon(name); // static SVG only
  return span;
}

function greeting() {
  const h = new Date().getHours();
  const part = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  return `${part} · ${new Date().toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}`;
}

/** Writes text only when it changed, so 2-second refreshes don't trigger layout for nothing. */
function setText(id, text) {
  const n = typeof id === "string" ? $(id) : id;
  if (n && n.textContent !== text) n.textContent = text;
}

function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.toggle("error", isError);
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 3000);
}

/** Runs an action with the trigger disabled, reports errors, then reloads box data. */
async function act(trigger, fn, { reload = true } = {}) {
  if (trigger) trigger.disabled = true;
  if (trigger?.classList) trigger.classList.add("busy");
  try {
    await fn();
  } catch (err) {
    toast(err?.message || "Something went wrong", true);
  } finally {
    if (trigger) trigger.disabled = false;
    if (trigger?.classList) trigger.classList.remove("busy");
  }
  if (reload) await loadBox().catch(() => {});
}

function okOrThrow(ok, msg) {
  if (!ok) throw new Error(msg);
}

function deviceName(dev) {
  return S.meta[dev.mac]?.alias || dev.hostname || dev.name || "Unknown device";
}

function deviceIcon(dev) {
  const n = `${deviceName(dev)} ${dev.hostname || ""}`.toLowerCase();
  if (dev.type === "cable") return "lan";
  if (/tv|bravia|roku|chromecast|fire.?tv|android.?tv|smarttv/.test(n)) return "tv";
  if (/iphone|android|galaxy|sm-|redmi|xiaomi|tecno|infinix|itel|pixel|phone|oppo|vivo|huawei|nokia|honor|realme/.test(n)) return "phone";
  if (/desktop|laptop|pc|macbook|book|windows|thinkpad|dell|hp-|lenovo|asus|acer|surface/.test(n)) return "laptop";
  return "globe";
}

/* ================= sheet (dialog) ================= */

function openSheet(build) {
  const sheet = $("sheet");
  sheet.innerHTML = "";
  build(sheet, closeSheet);
  hydrateIcons(sheet);
  $("sheet-backdrop").classList.add("show");
  sheet.classList.add("show");
}

function closeSheet() {
  $("sheet-backdrop").classList.remove("show");
  $("sheet").classList.remove("show");
}

function confirmSheet({ title, text, confirmLabel, danger = false }) {
  return new Promise((resolve) => {
    openSheet((sheet, close) => {
      sheet.append(el("h3", "", title), el("p", "sub", text));
      const actions = el("div", "actions");
      const cancel = el("button", "btn ghost", "Cancel");
      const ok = el("button", `btn ${danger ? "danger" : "primary"}`, confirmLabel);
      cancel.onclick = () => {
        close();
        resolve(false);
      };
      ok.onclick = () => {
        close();
        resolve(true);
      };
      actions.append(cancel, ok);
      sheet.append(actions);
    });
  });
}

/* ================= views & connection ================= */

function setView(name) {
  S.view = name;
  document.querySelectorAll(".rail-btn[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  updateHeader();
  if (name === "usage") renderUsage();
}

function updateHeader() {
  const [title, sub] = VIEW_META[S.view] || ["", () => ""];
  $("view-title").textContent = title;
  $("view-sub").textContent = sub();
}

function setConn(text, tone) {
  const pill = $("conn-pill");
  pill.className = `conn ${tone}`;
  pill.querySelector("span").textContent = text;
}

function showLogin(hint) {
  S.running = false;
  stopTimers();
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  $("view-login").classList.add("active");
  document.body.classList.add("signed-out");
  $("view-title").textContent = "Welcome";
  $("view-sub").textContent = "Runway · 4G box data manager";
  if (hint) $("login-hint").textContent = hint;
}

function showMain() {
  document.body.classList.remove("signed-out");
  setView(S.view === "login" ? "home" : S.view);
}

async function connect() {
  setConn("Checking", "muted");
  try {
    let session = await api.checkSession();
    S.firmware = session.firmware;
    if (!session.loggedIn && S.config.autoLogin && S.config.password) {
      const res = await api.login(S.config.username || "admin", S.config.password);
      if (res.ok) session = await api.checkSession();
    }
    if (!session.loggedIn) {
      setConn("Locked", "warn");
      showLogin("Use the admin password printed on the sticker under the box.");
      return;
    }
    showMain();
    chrome.runtime.sendMessage({ type: "POLL_NOW" }).catch(() => {});
    await Promise.all([loadBox(), loadHistory()]);
    startTimers();
  } catch {
    setConn("Offline", "bad");
    showLogin(`Can't reach ${S.config.baseUrl}. Make sure this computer is connected to your 4G box (Wi-Fi or cable).`);
  }
}

function startTimers() {
  stopTimers();
  S.running = true;
  if (document.hidden) return; // resumes on visibilitychange
  tickLive();
  S.timers.push(setInterval(tickLive, 2000));
  S.timers.push(setInterval(() => loadBox().catch(() => {}), 60000));
}

function stopTimers() {
  S.timers.forEach(clearInterval);
  S.timers = [];
}

// A hidden tab polls nothing; the background worker keeps recording history on its own.
document.addEventListener("visibilitychange", () => {
  if (!S.running) return;
  if (document.hidden) {
    stopTimers();
  } else {
    startTimers();
    loadBox().catch(() => {});
    renderCharts();
  }
});

/* ================= data loading ================= */

async function loadHistory() {
  [S.cycle, S.devLog] = await Promise.all([getCycleState(), getDevLog()]);
  renderQuota();
  renderCharts();
  if (S.view === "usage") renderUsage();
}

async function loadBox() {
  const [stats, rate, dev, mac, url, sleep, net] = await Promise.all([
    api.getTrafficStats(),
    api.getRateLimits().catch(() => S.rate),
    api.getConnectedDevices().catch(() => ({ devices: S.devices, selfMac: S.selfMac })),
    api.getMacFilter().catch(() => S.mac),
    api.getUrlFilter().catch(() => S.url),
    api.getSleepSettings().catch(() => S.sleep),
    api.getNetworkMode().catch(() => S.net),
  ]);
  if (stats.loginfo !== undefined && stats.loginfo !== "ok") {
    await handleSessionLost();
    return;
  }
  S.stats = stats;
  S.rate = rate;
  S.devices = dev.devices || [];
  S.selfMac = dev.selfMac || mac.selfMac || S.selfMac;
  S.mac = mac;
  S.url = url;
  S.sleep = sleep;
  S.net = net;

  if (S.selfMac && Object.keys(S.meta).length === 0) {
    S.meta = await setDeviceMetaEntry(S.selfMac, { isWork: true });
  }
  if (isValidStats(stats)) S.live.routerBytes = routerBytesFromStats(stats);

  renderQuota();
  renderTiles();
  renderDevices();
  renderControl();
  fillTools();
  updateHeader();
}

async function handleSessionLost() {
  if (S.relogging) return;
  S.relogging = true;
  try {
    if (S.config.autoLogin && S.config.password) {
      const res = await api.login(S.config.username || "admin", S.config.password).catch(() => ({ ok: false }));
      if (res.ok) return;
    }
    setConn("Locked", "warn");
    showLogin("Your box session expired. Sign in again.");
  } finally {
    S.relogging = false;
  }
}

async function tickLive() {
  let d;
  try {
    d = await api.getLive();
  } catch {
    setConn("Offline", "bad");
    return;
  }
  if (d.loginfo !== "ok") {
    await handleSessionLost();
    return;
  }
  S.live.down = Number(d.realtime_rx_thrpt) || 0;
  S.live.up = Number(d.realtime_tx_thrpt) || 0;
  S.live.connected = d.ppp_status === "ppp_connected";
  S.live.netType = d.network_type || "";
  S.live.uptime = Number(d.realtime_time) || 0;
  if (isValidStats(d)) S.live.routerBytes = routerBytesFromStats(d);

  S.spark.push(S.live.down);
  if (S.spark.length > 60) S.spark.shift();

  setConn(S.live.connected ? `${S.live.netType || "4G"} · Online` : "No internet", S.live.connected ? "ok" : "warn");
  renderLive();
  renderQuota();
}

/* ================= usage math ================= */

/** Bytes counted since the background worker's last reading (not yet in history). */
function pendingBytes() {
  const st = S.cycle;
  if (!st || !st.hasReading || S.live.routerBytes == null) return 0;
  const diff = S.live.routerBytes - st.lastRouterBytes;
  return diff > 0 ? diff : 0;
}

function cycleUsedLive() {
  const st = S.cycle;
  if (!st || !st.hasReading) return S.live.routerBytes || 0;
  return cycleUsedBytes(st) + pendingBytes();
}

function dayUsed(dk) {
  const base = bucketUsage(S.cycle?.daily?.[dk]);
  return dk === dateKey() ? base + pendingBytes() : base;
}

function hourUsed(dk, h) {
  const hk = `${dk}T${String(h).padStart(2, "0")}`;
  const base = bucketUsage(S.cycle?.hourly?.[hk]);
  const now = new Date();
  return dk === dateKey(now) && h === now.getHours() ? base + pendingBytes() : base;
}

/* ================= render: home ================= */

const GAUGE = { cx: 110, cy: 110, r: 84, start: 135, sweep: 270, ticks: 54 };

function polar(deg, r) {
  const a = (deg * Math.PI) / 180;
  return [GAUGE.cx + r * Math.cos(a), GAUGE.cy + r * Math.sin(a)];
}

function arcPath(fromDeg, toDeg, r) {
  const [x1, y1] = polar(fromDeg, r);
  const [x2, y2] = polar(toDeg, r);
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function buildGauge() {
  const svg = $("gauge");
  const NS = "http://www.w3.org/2000/svg";
  // Stop colors come from CSS classes so each theme paints its own gauge.
  svg.innerHTML = `
    <defs>
      <linearGradient id="gGrad" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" class="g-a"/><stop offset="1" class="g-b"/>
      </linearGradient>
      <linearGradient id="gGradBad" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" class="g-bad-a"/><stop offset="1" class="g-bad-b"/>
      </linearGradient>
    </defs>`;
  for (let i = 0; i <= GAUGE.ticks; i++) {
    const deg = GAUGE.start + (GAUGE.sweep * i) / GAUGE.ticks;
    const [x1, y1] = polar(deg, GAUGE.r + 12);
    const [x2, y2] = polar(deg, GAUGE.r + (i % 9 === 0 ? 19 : 16));
    const line = document.createElementNS(NS, "line");
    line.setAttribute("x1", x1);
    line.setAttribute("y1", y1);
    line.setAttribute("x2", x2);
    line.setAttribute("y2", y2);
    line.setAttribute("class", "tick");
    svg.appendChild(line);
  }
  const mk = (cls, attrs) => {
    const p = document.createElementNS(NS, cls === "knob" ? "circle" : "path");
    p.setAttribute("class", cls);
    for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
    svg.appendChild(p);
    return p;
  };
  mk("track", { d: arcPath(GAUGE.start, GAUGE.start + GAUGE.sweep, GAUGE.r), fill: "none", "stroke-width": 12, "stroke-linecap": "round" });
  mk("prog", { id: "g-prog", fill: "none", "stroke-width": 12, "stroke-linecap": "round", stroke: "url(#gGrad)" });
  mk("knob", { id: "g-knob", r: 5.5, cx: -20, cy: -20 });
  S.gaugeTicks = [...svg.querySelectorAll(".tick")];
}

function drawGauge(fraction, bad) {
  const f = Math.max(0, Math.min(0.9999, fraction));
  const key = `${f.toFixed(4)}|${bad}`;
  if (S.gaugeKey === key) return; // nothing moved: skip SVG work
  S.gaugeKey = key;
  const end = GAUGE.start + GAUGE.sweep * f;
  const visible = f > 0.002;
  const prog = $("g-prog");
  prog.setAttribute("d", visible ? arcPath(GAUGE.start, end, GAUGE.r) : "");
  prog.setAttribute("stroke", bad ? "url(#gGradBad)" : "url(#gGrad)");
  const [kx, ky] = polar(end, GAUGE.r);
  const knob = $("g-knob");
  knob.setAttribute("cx", visible ? kx : -20);
  knob.setAttribute("cy", visible ? ky : -20);
  const lit = Math.round(GAUGE.ticks * f);
  S.gaugeTicks.forEach((t, i) => t.classList.toggle("on", visible && i <= lit));
}

function renderQuota() {
  if (!S.config) return;
  const cfg = S.config;
  const info = getCycleInfo(cfg);
  const quota = (Number(cfg.quotaGb) || 400) * GB;
  const used = cycleUsedLive();
  const remaining = Math.max(0, quota - used);
  const fraction = quota > 0 ? used / quota : 0;
  const alertAt = (Number(cfg.alertPercent) || 80) / 100;

  setText("plan-name", `${cfg.planName} · ${cfg.quotaGb} GB`);
  setText("cycle-line", `Day ${info.daysElapsed} of 30 · renews ${formatShortDate(info.end)}`);
  const remGb = remaining / GB;
  setText("g-remaining", remGb >= 100 ? remGb.toFixed(0) : remGb.toFixed(1));
  setText("g-of", `of ${cfg.quotaGb} GB premium`);
  setText("h-used", formatGb(used));
  setText("h-budget", formatGb(remaining / info.daysRemaining));
  setText("h-days", String(info.daysRemaining));
  drawGauge(fraction, fraction >= alertAt);

  const expected = quota * info.elapsedFraction;
  const ratio = expected > 0 ? used / expected : 0;
  let cls = "status good";
  let text = "On pace";
  if (fraction >= alertAt) {
    cls = "status bad";
    text = `${Math.round(fraction * 100)}% used`;
  } else if (info.elapsedFraction < 0.02) {
    cls = "status";
    text = "New cycle";
  } else if (ratio > 1.15) {
    cls = "status warn";
    text = "Ahead of pace";
  } else if (ratio < 0.85) {
    text = "Under pace";
  }
  const chip = $("pace-chip");
  if (chip.className !== cls) chip.className = cls;
  setText(chip, text);
}

function renderLive() {
  setText("live-down", mbps(S.live.down));
  setText("live-up", mbps(S.live.up));
  setText("live-net", S.live.connected ? `${S.live.netType || "4G"} · up ${formatUptime(S.live.uptime)}` : "Disconnected");
  drawSpark();
  renderTiles();
}

function formatUptime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** The sparkline's nodes are created once; each tick only rewrites two path strings. */
function drawSpark() {
  const svg = $("spark");
  if (!S.sparkLine) {
    svg.innerHTML = `
      <defs><linearGradient id="spFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" class="c-stop-top"/><stop offset="1" class="c-stop-bottom"/>
      </linearGradient></defs>
      <path class="sp-area" fill="url(#spFill)"/>
      <path class="sp-line"/>`;
    S.sparkArea = svg.querySelector(".sp-area");
    S.sparkLine = svg.querySelector(".sp-line");
  }
  const W = 300;
  const H = 64;
  const pts = S.spark;
  const max = Math.max(125000, ...pts) * 1.15; // floor at 1 Mbps so idle noise stays flat
  const step = W / (pts.length - 1);
  const xy = pts.map((v, i) => [i * step, H - 2 - (v / max) * (H - 8)]);
  const d = monotonePath(xy);
  S.sparkLine.setAttribute("d", d);
  S.sparkArea.setAttribute("d", `${d} L ${W} ${H} L 0 ${H} Z`);
}

function renderTiles() {
  const setTile = (name, on, sub) => {
    const t = S.tileEls?.[name] || document.querySelector(`.tile[data-tile="${name}"]`);
    if (!t) return;
    if (t.classList.contains("on") !== Boolean(on)) t.classList.toggle("on", Boolean(on));
    setText(`tile-${name}-sub`, sub);
  };
  const cfg = S.config || {};
  const workCount = S.devices.filter((d) => S.meta[d.mac]?.isWork).length;
  setTile("work", cfg.workModeActive, cfg.workModeActive ? `Others at ${(cfg.nonWorkDownKbps / 1000).toFixed(1)} Mbps` : `${workCount} work device${workCount === 1 ? "" : "s"} tagged`);
  const blocked = (S.url.blackRules || []).length;
  setTile("blocker", S.url.enabled, S.url.enabled ? `${blocked} site${blocked === 1 ? "" : "s"} blocked` : "Off");
  const capOn = isOn(S.stats.flow_rate_limit_switch);
  setTile("cap", capOn, capOn ? `${S.stats.flow_rate_limit_down || "?"} ${unitLabel(S.stats.flow_rate_limit_unit)} down` : "Full speed");
  setTile("data", S.live.connected, S.live.connected ? "Connected" : "Turned off");
}

function isOn(v) {
  return v === "yes" || v === "1" || v === 1 || v === true;
}

function unitLabel(u) {
  return { KB: "KB/s", MB: "MB/s", B: "B/s", b: "bps" }[u] || "KB/s";
}

function renderHourBars(container, dk) {
  container.innerHTML = "";
  const vals = [];
  for (let h = 0; h < 24; h++) vals.push(hourUsed(dk, h));
  const max = Math.max(1, ...vals);
  const now = new Date();
  vals.forEach((v, h) => {
    const bar = el("div", `h${v > 0 ? " has" : ""}${dk === dateKey(now) && h === now.getHours() ? " now" : ""}`);
    bar.style.height = `${Math.max(4, (v / max) * 100)}%`;
    bar.title = `${String(h).padStart(2, "0")}:00 · ${formatBytes(v)}`;
    container.appendChild(bar);
  });
  return vals.reduce((a, b) => a + b, 0);
}

/* ================= render: home charts ================= */

/** Picks GB or MB for an axis so labels stay short and readable. */
function axisUnit(maxBytes) {
  return maxBytes >= 0.8 * GB ? { div: GB, suffix: "GB" } : { div: 1024 * 1024, suffix: "MB" };
}

function tickLabel(v, suffix) {
  if (v === 0) return "0";
  const s = v >= 10 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1);
  return `${s} ${suffix}`;
}

function renderCharts() {
  if (!S.config || !S.cycle) return;
  S.fc = computeForecast();
  renderForecast(S.fc);
  renderCycleChart();
  render24hChart();
}

/* ================= render: forecast ================= */

const DAY = 86400000;

function computeForecast() {
  const info = getCycleInfo(S.config);
  const now = new Date();
  const fc = forecastCycle({
    quotaBytes: (Number(S.config.quotaGb) || 400) * GB,
    usedBytes: cycleUsedLive(),
    info,
    series: fullDaySeries(S.cycle, info, now),
    now,
  });
  fc.info = info;
  return fc;
}

const perDay = (b) => `${formatGb(b)}/day`;
const pctText = (p) => `${Math.min(99, Math.max(1, Math.round(p * 100)))}%`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function renderForecast(fc) {
  const { info } = fc;
  const quota = (Number(S.config.quotaGb) || 400) * GB;
  const chipState = {
    out: ["status bad", "Used up"],
    short: ["status bad", `At risk · ${pctText(fc.probability)}`],
    tight: ["status warn", `Tight · ${pctText(fc.probability)}`],
    safe: ["status good", `Safe · ${pctText(fc.probability)}`],
  }[fc.verdict];
  const chip = $("fc-chip");
  chip.className = chipState[0];
  chip.textContent = chipState[1];
  chip.title = fc.verdict === "out" ? "" : "Chance the premium data lasts until renewal, given how much your daily use varies";

  const lasts = fc.verdict !== "out" && fc.leftover >= 0;
  const headline = $("fc-headline");
  headline.className = `fc-headline ${fc.verdict}`;
  let detail;
  if (fc.verdict === "out") {
    headline.textContent = "Premium data used up";
    detail = `MTN slows the line until renewal on ${dayFmt(info.end)}.`;
  } else if (!fc.runOut) {
    headline.textContent = "Lasts until renewal";
    detail = "No usage recorded yet this cycle.";
  } else if (lasts) {
    headline.textContent = "Lasts until renewal";
    detail = `At ${perDay(fc.rate)} you reach renewal on ${dayFmt(info.end)} with about ${formatGb(fc.leftover)} left. The data itself would last until ${dayFmt(fc.runOut)}.`;
    if (fc.verdict === "tight") detail += " It's close: a few heavy days could tip it.";
  } else {
    headline.textContent = `Runs out around ${dayFmt(fc.runOut)}`;
    const daysEarly = (info.end - fc.runOut) / DAY;
    const gap = daysEarly < 1 ? "a few hours" : plural(Math.round(daysEarly), "day");
    detail = `That's ${gap} before renewal on ${dayFmt(info.end)}, at ${perDay(fc.rate)}. Most likely between ${formatShortDate(fc.runOutEarly)} and ${formatShortDate(fc.runOutLate)}.`;
  }
  if (fc.early && fc.verdict !== "out") {
    detail += ` Early estimate: ${fc.fullDays === 0 ? "no full day" : `only ${plural(fc.fullDays, "full day")}`} recorded so far.`;
  }
  setText("fc-detail", detail);

  setText("fc-rate", perDay(fc.rate));
  setText("fc-safe", fc.verdict === "out" ? "—" : perDay(fc.safeRate));
  setText("fc-left-k", fc.verdict === "out" ? "Over by" : lasts ? "Left at renewal" : "Short by");
  const left = $("fc-left");
  left.textContent = fc.verdict === "out" ? formatGb(fc.used - quota) : formatGb(Math.abs(fc.leftover));
  left.className = `v ${lasts ? "ok" : "over"}`;
  const until = $("fc-until");
  until.textContent = fc.verdict === "out" ? "Used up" : fc.runOut ? formatShortDate(fc.runOut) : "—";
  until.className = `v ${lasts ? "ok" : "over"}`;

  // Timeline over the 30-day billing period
  const pos = (days) => Math.max(0, Math.min(1, days / 30));
  const pct = (f) => `${(f * 100).toFixed(2)}%`;
  const today = pos(fc.elapsedDays);
  const out = fc.verdict === "out" ? today : pos(fc.runOutX);
  $("fc-used").style.width = pct(today);
  Object.assign($("fc-proj").style, { left: pct(today), width: pct(Math.max(0, out - today)) });
  const gapEl = $("fc-gap");
  Object.assign(gapEl.style, { display: out < 1 ? "" : "none", left: pct(out) });
  $("fc-tick-today").style.left = pct(today);
  Object.assign($("fc-tick-out").style, { display: out < 1 ? "" : "none", left: pct(out) });
  const clampLab = (f) => pct(Math.max(0.07, Math.min(0.93, f)));
  const labToday = $("fc-lab-today");
  labToday.style.left = clampLab(today);
  labToday.style.visibility = out < 1 && Math.abs(out - today) < 0.22 ? "hidden" : "";
  const labOut = $("fc-lab-out");
  labOut.textContent = fc.verdict === "out" ? "Used up" : out < 1 ? `Runs out ${formatShortDate(fc.runOut)}` : "";
  labOut.style.left = clampLab(out);
  setText("fc-start", formatShortDate(info.start));
  setText("fc-end", `Renewal · ${formatShortDate(info.end)}`);

  let tip;
  if (fc.verdict === "out") tip = "Work Mode keeps what speed is left for your work devices until renewal.";
  else if (fc.verdict === "safe") tip = `You can use up to ${perDay(fc.safeRate)} and still reach renewal.`;
  else tip = `Stay under ${perDay(fc.safeRate)}${fc.cutFraction > 0.01 ? ` (${Math.round(fc.cutFraction * 100)}% less than now)` : ""} to reach renewal. Work Mode slows video on the other devices.`;
  setText("fc-tip-text", tip);
}

const dayFmt = (d) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

function renderCycleChart() {
  const cfg = S.config;
  const info = getCycleInfo(cfg);
  const quota = (Number(cfg.quotaGb) || 400) * GB;
  const used = cycleUsedLive();
  const todayIdx = info.daysElapsed - 1;
  const nowX = Math.max(0.04, info.elapsedFraction * 30);

  const dayVals = [];
  for (let i = 0; i <= todayIdx; i++) dayVals.push(dayUsed(dateKey(addDays(info.start, i))));
  // Usage counted before history began (install day, manual corrections) sits at the start.
  const carried = Math.max(0, used - dayVals.reduce((a, b) => a + b, 0));

  const points = [{ x: 0, v: carried, date: info.start, day: 0, start: true }];
  let run = carried;
  for (let i = 0; i <= todayIdx; i++) {
    run += dayVals[i];
    const isToday = i === todayIdx;
    points.push({ x: isToday ? nowX : i + 1, v: isToday ? used : run, date: addDays(info.start, i), day: dayVals[i], today: isToday });
  }

  // Forecast line uses the same pace as the forecast card, so the two always agree.
  const fc = S.fc || computeForecast();
  const projected = fc.runOut && fc.verdict !== "out" ? fc.projectedTotal : null;
  const runsOutInCycle = projected && fc.runOutX < 30;
  const top = Math.max(quota, used, projected || 0);
  const unit = axisUnit(top);
  const ticks = niceTicks(top / unit.div);

  setText("cc-total", `${formatGb(used)} of ${cfg.quotaGb} GB`);
  renderLineChart($("chart-cycle"), {
    domain: 30,
    points,
    max: ticks.max * unit.div,
    guide: [
      [0, 0],
      [30, quota],
    ],
    projection: projected ? [
      [nowX, used],
      [30, projected],
    ] : null,
    limit: quota,
    mark: runsOutInCycle ? { x: fc.runOutX, v: quota } : null,
    yTicks: ticks.ticks.map((v) => ({ v: v * unit.div, label: tickLabel(v, unit.suffix) })),
    xLabels: [formatShortDate(info.start), formatShortDate(addDays(info.start, 15)), formatShortDate(info.end)],
    tipOf: (p) => ({
      value: formatGb(p.v),
      title: p.start ? `Cycle start · ${formatShortDate(p.date)}` : `${p.today ? "Today" : dayFmt(p.date)} · +${formatGb(p.day)}`,
    }),
  });
}

function render24hChart() {
  const now = new Date();
  const points = [];
  let total = 0;
  let peak = null;
  for (let i = 23; i >= 0; i--) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - i);
    const v = hourUsed(dateKey(t), t.getHours());
    total += v;
    const p = { v, hour: t.getHours(), now: i === 0 };
    if (!peak || v > peak.v) peak = p;
    points.push(p);
  }
  const unit = axisUnit(Math.max(...points.map((p) => p.v)));
  const ticks = niceTicks(Math.max(...points.map((p) => p.v)) / unit.div || 1);
  const hh = (h) => `${String((h + 24) % 24).padStart(2, "0")}:00`;

  setText("c24-total", formatGb(total));
  setText("c24-peak", peak && peak.v > 0 ? `Peak ${hh(peak.hour)} · ${formatGb(peak.v)}` : "");
  renderLineChart($("chart-24h"), {
    domain: 23,
    points,
    max: ticks.max * unit.div,
    yTicks: ticks.ticks.map((v) => ({ v: v * unit.div, label: tickLabel(v, unit.suffix) })),
    xLabels: [hh(points[0].hour), hh(points[6].hour), hh(points[12].hour), hh(points[18].hour), "Now"],
    tipOf: (p) => ({ value: formatGb(p.v), title: p.now ? `${hh(p.hour)}–now` : `${hh(p.hour)}–${hh(p.hour + 1)}` }),
  });
}

/* ================= render: usage ================= */

function renderUsage() {
  if (!S.config || !S.cycle) return;
  const cfg = S.config;
  const info = getCycleInfo(cfg);
  const quota = cfg.quotaGb * GB;
  const share = quota / 30;
  const todayKey = dateKey();
  if (!S.selectedDay) S.selectedDay = todayKey;

  $("u-range").textContent = `${formatShortDate(info.start)} → ${formatShortDate(info.end)}`;
  $("u-share").textContent = formatGb(share);

  const days = [];
  for (let i = 0; i < 30; i++) {
    const date = addDays(info.start, i);
    const dk = dateKey(date);
    days.push({ date, dk, val: dk <= todayKey ? dayUsed(dk) : 0, future: dk > todayKey });
  }
  const max = Math.max(share * 1.25, ...days.map((d) => d.val));
  const wrap = $("u-days");
  wrap.innerHTML = "";
  for (const d of days) {
    const b = el("button", "d");
    if (d.future) b.classList.add("future");
    else if (d.val > 0) b.classList.add(d.val > share ? "over" : "has");
    if (d.dk === S.selectedDay) b.classList.add("sel");
    const fill = el("i");
    fill.style.height = `${Math.max(3, (d.val / max) * 100)}%`;
    b.appendChild(fill);
    b.title = `${formatShortDate(d.date)} · ${formatBytes(d.val)}`;
    if (!d.future) {
      b.onclick = () => {
        S.selectedDay = d.dk;
        renderUsage();
      };
    }
    wrap.appendChild(b);
  }
  const line = el("div", "share");
  line.style.bottom = `${(share / max) * 100}%`;
  wrap.appendChild(line);

  const used = cycleUsedLive();
  const elapsedDays = Math.max(0.25, info.elapsedFraction * 30);
  $("u-avg").textContent = formatGb(used / elapsedDays);
  const peak = days.filter((d) => !d.future).reduce((a, b) => (b.val > a.val ? b : a), { val: 0 });
  setText("u-peak", peak.val > 0 ? formatGb(peak.val) : "—");
  setText($("u-peak").previousElementSibling, peak.val > 0 ? `Busiest · ${formatShortDate(peak.date)}` : "Busiest day");
  const fc = S.fc || computeForecast();
  const proj = $("u-proj");
  proj.textContent = formatGb(fc.projectedTotal);
  proj.className = `v ${fc.projectedTotal > quota ? "over" : "ok"}`;
  proj.title = fc.projectedTotal > quota ? "At your pace the premium data runs out before renewal" : "At your pace you finish under your quota";

  // Selected day
  const sel = S.selectedDay;
  const selDate = new Date(`${sel}T00:00:00`);
  const isToday = sel === todayKey;
  $("u-day-title").textContent = isToday ? "Today, hour by hour" : formatShortDate(selDate);
  $("u-day-total").textContent = formatGb(dayUsed(sel));
  const hourTotal = renderHourBars($("u-day-hours"), sel);
  $("u-day-note").textContent = hourTotal === 0 && dayUsed(sel) > 0 ? "Hourly detail is kept for the last 4 days." : "";

  // Devices online that day
  $("u-dev-day").textContent = isToday ? "Today" : formatShortDate(selDate);
  const list = $("u-dev-list");
  list.innerHTML = "";
  const entries = Object.entries(S.devLog.devices || {})
    .map(([mac, e]) => ({ mac, ...e, min: e.days?.[sel] || 0 }))
    .filter((e) => e.min >= 1)
    .sort((a, b) => b.min - a.min);
  if (entries.length === 0) {
    list.appendChild(el("div", "empty", "No device activity recorded for this day yet."));
  }
  const maxMin = Math.max(60, ...entries.map((e) => e.min));
  for (const e of entries.slice(0, 12)) {
    const row = el("div", "row");
    row.appendChild(iconEl(deviceIcon(e), "mini-ico"));
    const g = el("div", "grow");
    const name = S.meta[e.mac]?.alias || e.name || e.mac;
    g.appendChild(el("div", "name", `${name}${S.meta[e.mac]?.isWork ? " · Work" : ""}`));
    const bar = el("div", "bar");
    const fill = el("i");
    fill.style.width = `${Math.min(100, (e.min / maxMin) * 100)}%`;
    bar.appendChild(fill);
    g.appendChild(bar);
    row.append(g, el("span", "val", formatMinutes(e.min)));
    list.appendChild(row);
  }
}

/* ================= render: devices ================= */

function renderDevices() {
  const grid = $("dev-list");
  grid.innerHTML = "";
  if (S.devices.length === 0) {
    const c = el("div", "card");
    c.appendChild(el("div", "empty", "No devices reported by the box."));
    grid.appendChild(c);
  }
  const todayKey = dateKey();
  for (const dev of S.devices) {
    const meta = S.meta[dev.mac] || {};
    const isSelf = S.selfMac && dev.mac === S.selfMac;
    const isWork = Boolean(meta.isWork);
    const isBlocked = S.mac.mode === "2" && (S.mac.blackList || []).includes(dev.mac);
    const rule = S.rate.rules.find((r) => r.ip === dev.ip);
    const online = S.devLog.devices?.[dev.mac]?.days?.[todayKey] || 0;
    const name = deviceName(dev);

    const card = el("div", `card dev${isWork ? " work" : ""}${isBlocked ? " blocked" : ""}`);
    const head = el("div", "dev-head");
    head.appendChild(iconEl(deviceIcon(dev), "dev-ico"));
    const main = el("div", "dev-main");
    const nameRow = el("div", "dev-name");
    nameRow.appendChild(el("span", "txt", name));
    if (isSelf) nameRow.appendChild(el("span", "you", "This PC"));
    main.appendChild(nameRow);
    main.appendChild(el("div", "dev-meta", `${dev.ip || "no IP"} · ${dev.type === "cable" ? "Cable" : "Wi-Fi"} · ${formatMinutes(online)} today`));
    head.appendChild(main);
    const renameBtn = el("button", "icon-btn");
    renameBtn.title = "Rename";
    renameBtn.innerHTML = icon("pencil");
    renameBtn.onclick = () => startRename(nameRow, dev, name);
    head.appendChild(renameBtn);
    card.appendChild(head);

    const foot = el("div", "dev-foot");
    const workBtn = el("button", `pill-btn${isWork ? " work-on" : ""}`);
    workBtn.innerHTML = icon("briefcase");
    workBtn.append(isWork ? "Work" : "Mark as work");
    workBtn.title = "Work devices keep full speed in Work Mode";
    workBtn.onclick = async () => {
      S.meta = await setDeviceMetaEntry(dev.mac, { isWork: !isWork });
      renderDevices();
      renderTiles();
      renderControl();
    };
    foot.appendChild(workBtn);

    if (dev.ip) {
      const capBtn = el("button", `pill-btn${rule ? " on" : ""}`);
      capBtn.innerHTML = icon("gauge");
      capBtn.append(rule ? `${(rule.downKbps / 1000).toFixed(1)} Mbps` : "Limit speed");
      capBtn.onclick = () => openCapSheet(dev, name, rule);
      foot.appendChild(capBtn);
    }
    foot.appendChild(el("span", "spacer"));
    if (!isSelf && dev.mac) {
      const blk = el("button", "pill-btn danger");
      blk.innerHTML = icon(isBlocked ? "check" : "x");
      blk.append(isBlocked ? "Unblock" : "Block");
      blk.onclick = () => toggleBlock(blk, dev, name, isBlocked);
      foot.appendChild(blk);
    }
    card.appendChild(foot);
    grid.appendChild(card);
  }

  // blocked list
  const modeLabel = S.mac.mode === "2" ? "Blocking on" : S.mac.mode === "1" ? "Allow-list mode" : "Off";
  const mm = $("mac-mode");
  mm.textContent = modeLabel;
  mm.className = `status${S.mac.mode === "2" ? " bad" : ""}`;
  const ml = $("mac-list");
  ml.innerHTML = "";
  const bl = S.mac.blackList || [];
  if (bl.length === 0) ml.appendChild(el("div", "empty", "No blocked devices."));
  for (const m of bl) {
    const row = el("div", "row");
    row.appendChild(iconEl("lock", "mini-ico"));
    const g = el("div", "grow");
    g.appendChild(el("div", "name", S.meta[m]?.alias || S.devLog.devices?.[m]?.name || "Device"));
    g.appendChild(el("div", "meta", m));
    row.appendChild(g);
    const un = el("button", "btn ghost sm", "Unblock");
    un.onclick = () =>
      act(un, async () => {
        const next = bl.filter((x) => x !== m);
        okOrThrow(await api.setMacFilter({ mode: next.length ? "2" : "0", blackList: next }), "Couldn't unblock");
        toast("Device unblocked");
      });
    row.appendChild(un);
    ml.appendChild(row);
  }
}

function startRename(nameRow, dev, current) {
  nameRow.innerHTML = "";
  const input = el("input");
  input.value = current;
  input.maxLength = 30;
  nameRow.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const clean = input.value.trim();
    if (save && clean && clean !== current) {
      S.meta = await setDeviceMetaEntry(dev.mac, { alias: clean });
      api.editHostname(dev.mac, clean).catch(() => {});
      toast("Renamed");
    }
    renderDevices();
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  };
  input.onblur = () => finish(true);
}

function openCapSheet(dev, name, rule) {
  openSheet((sheet, close) => {
    sheet.append(el("h3", "", `Limit ${name}`), el("p", "sub", "Video adapts to the speed you set, so lower limits save the most data."));
    const seg = el("div", "seg");
    seg.style.marginTop = "14px";
    const presets = [
      [1000, "480p"],
      [1500, "Saver"],
      [2500, "720p"],
      [4000, "HD"],
    ];
    let chosen = rule?.downKbps || 1500;
    const custom = el("input");
    custom.type = "number";
    custom.min = "64";
    custom.max = "80000";
    custom.value = String(chosen);
    const buttons = presets.map(([kbps, label]) => {
      const b = el("button", "", `${(kbps / 1000).toFixed(1).replace(".0", "")} Mbps`);
      b.appendChild(el("small", "", label));
      b.onclick = () => {
        chosen = kbps;
        custom.value = String(kbps);
        buttons.forEach((x) => x.classList.toggle("active", x === b));
      };
      if (kbps === chosen) b.classList.add("active");
      seg.appendChild(b);
      return b;
    });
    custom.oninput = () => {
      chosen = Number(custom.value) || chosen;
      buttons.forEach((x) => x.classList.remove("active"));
    };
    const field = el("label", "field");
    field.style.marginTop = "12px";
    field.append(el("span", "", "Download limit (kbps)"), custom);
    sheet.append(seg, field);

    const actions = el("div", "actions");
    const left = el("button", "btn ghost", rule ? "Remove limit" : "Cancel");
    left.onclick = async () => {
      if (!rule) return close();
      await act(left, async () => {
        okOrThrow(await api.deleteRateLimits([rule.index]), "Couldn't remove the limit");
        toast(`${name} is back to full speed`);
      });
      close();
    };
    const apply = el("button", "btn primary", "Apply");
    apply.onclick = async () => {
      const down = Math.max(64, Math.min(80000, Number(custom.value) || 1500));
      await act(apply, async () => {
        if (!S.rate.enabled) await api.setRateLimitEnable(true);
        if (rule) await api.deleteRateLimits([rule.index]);
        okOrThrow(
          await api.addRateLimit({ ip: dev.ip, downloadKbps: down, uploadKbps: Math.max(64, Math.round(down / 3)), comment: name.slice(0, 20) }),
          "Couldn't add the limit (the box allows 10)"
        );
        toast(`${name} limited to ${(down / 1000).toFixed(1)} Mbps`);
      });
      close();
    };
    actions.append(left, apply);
    sheet.appendChild(actions);
  });
}

async function toggleBlock(btn, dev, name, isBlocked) {
  if (!isBlocked) {
    const yes = await confirmSheet({
      title: `Block ${name}?`,
      text: "It will be disconnected from the box until you unblock it.",
      confirmLabel: "Block",
      danger: true,
    });
    if (!yes) return;
  }
  await act(btn, async () => {
    const set = new Set(S.mac.blackList || []);
    if (isBlocked) set.delete(dev.mac);
    else set.add(dev.mac);
    okOrThrow(await api.setMacFilter({ mode: "2", blackList: [...set] }), "Couldn't update blocked devices");
    toast(isBlocked ? `${name} unblocked` : `${name} blocked`);
  });
}

/* ================= render: control ================= */

function renderControl() {
  const cfg = S.config;
  const workCount = S.devices.filter((d) => S.meta[d.mac]?.isWork).length;
  const others = S.devices.length - workCount;
  $("work-switch").checked = Boolean(cfg.workModeActive);
  $("work-card").classList.toggle("on", Boolean(cfg.workModeActive));
  $("work-summary").textContent = cfg.workModeActive
    ? `On. ${workCount} work device${workCount === 1 ? "" : "s"} at full speed, ${others} other${others === 1 ? "" : "s"} limited to ${(cfg.nonWorkDownKbps / 1000).toFixed(1)} Mbps.`
    : `Keeps your ${workCount} work device${workCount === 1 ? "" : "s"} fast and slows everything else, so video uses less data. Tag work devices in Devices.`;
  document.querySelectorAll("#work-presets button").forEach((b) => b.classList.toggle("active", Number(b.dataset.down) === Number(cfg.nonWorkDownKbps)));
  $("work-block-sites").checked = Boolean(cfg.workModeBlockUrls);

  $("rl-master").checked = S.rate.enabled;
  const list = $("rl-list");
  list.innerHTML = "";
  if (S.rate.rules.length === 0) list.appendChild(el("div", "empty", "No limits. Add one from a device card."));
  for (const r of S.rate.rules) {
    const row = el("div", "row");
    row.appendChild(iconEl("gauge", "mini-ico"));
    const g = el("div", "grow");
    g.appendChild(el("div", "name", r.comment || r.ip));
    g.appendChild(el("div", "meta", `${r.ip} · ↓ ${(r.downKbps / 1000).toFixed(1)} Mbps · ↑ ${(r.upKbps / 1000).toFixed(1)} Mbps`));
    row.appendChild(g);
    const del = el("button", "icon-btn danger");
    del.title = "Remove";
    del.innerHTML = icon("x");
    del.onclick = () =>
      act(del, async () => {
        okOrThrow(await api.deleteRateLimits([r.index]), "Couldn't remove the limit");
        toast("Limit removed");
      });
    row.appendChild(del);
    list.appendChild(row);
  }

  const st = S.stats;
  $("wan1-on").checked = isOn(st.flow_rate_limit_switch);
  if (st.flow_rate_limit_down) $("wan1-down").value = st.flow_rate_limit_down;
  if (st.flow_rate_limit_up) $("wan1-up").value = st.flow_rate_limit_up;
  if (st.flow_rate_limit_unit) $("wan1-unit").value = st.flow_rate_limit_unit;
  $("wan2-on").checked = isOn(st.tz_rate_limit_enable);
  if (st.tz_rate_limit_down) $("wan2-down").value = st.tz_rate_limit_down;
  if (st.tz_rate_limit_up) $("wan2-up").value = st.tz_rate_limit_up;
  if (st.tz_rate_limit_unit) $("wan2-unit").value = st.tz_rate_limit_unit;

  $("url-on").checked = S.url.enabled;
  const existing = new Set((S.url.blackRules || []).map((r) => r.url.toLowerCase()));
  document.querySelectorAll("#url-presets .chip").forEach((c) => c.classList.toggle("added", existing.has(c.dataset.url)));
  const ul = $("url-list");
  ul.innerHTML = "";
  for (const r of S.url.blackRules || []) {
    const row = el("div", "row");
    row.appendChild(iconEl("globe", "mini-ico"));
    row.appendChild(el("div", "grow name", r.url));
    const del = el("button", "icon-btn danger");
    del.innerHTML = icon("x");
    del.title = "Unblock";
    del.onclick = () =>
      act(del, async () => {
        okOrThrow(await api.deleteUrlFilters([r.index], false), "Couldn't remove");
        toast(`${r.url} unblocked`);
      });
    row.appendChild(del);
    ul.appendChild(row);
  }
}

async function toggleWorkMode(trigger) {
  const turningOn = !S.config.workModeActive;
  await act(trigger, async () => {
    if (turningOn) {
      const snapshot = { rateLimitEnabled: S.rate.enabled, rules: S.rate.rules, urlFilterEnabled: S.url.enabled };
      if (S.rate.rules.length) await api.deleteRateLimits(S.rate.rules.map((r) => r.index));
      await api.setRateLimitEnable(true);
      let applied = 0;
      for (const dev of S.devices.filter((d) => d.ip && !S.meta[d.mac]?.isWork).slice(0, 10)) {
        const ok = await api.addRateLimit({
          ip: dev.ip,
          downloadKbps: S.config.nonWorkDownKbps,
          uploadKbps: S.config.nonWorkUpKbps,
          comment: `WRK:${deviceName(dev)}`.slice(0, 24),
        });
        if (ok) applied++;
      }
      if (S.config.workModeBlockUrls) {
        const have = new Set((S.url.blackRules || []).map((r) => r.url.toLowerCase()));
        for (const dom of S.config.workModeDomains || []) if (!have.has(dom)) await api.addUrlFilter(dom, false);
        await api.setUrlFilterEnable(true, "0");
      }
      S.config = await saveConfig({ workModeActive: true, savedNonWorkRuleSnapshot: snapshot });
      toast(`Work Mode on · ${applied} device${applied === 1 ? "" : "s"} slowed down`);
    } else {
      const snap = S.config.savedNonWorkRuleSnapshot;
      const latest = await api.getRateLimits().catch(() => ({ rules: [] }));
      if (latest.rules.length) await api.deleteRateLimits(latest.rules.map((r) => r.index));
      if (snap) {
        await api.setRateLimitEnable(Boolean(snap.rateLimitEnabled));
        for (const r of snap.rules || []) {
          await api.addRateLimit({ ip: r.ip, downloadKbps: r.downKbps, uploadKbps: r.upKbps, comment: r.comment });
        }
        if (S.config.workModeBlockUrls && !snap.urlFilterEnabled) await api.setUrlFilterEnable(false, "0");
      } else {
        await api.setRateLimitEnable(false);
      }
      S.config = await saveConfig({ workModeActive: false, savedNonWorkRuleSnapshot: null });
      toast("Work Mode off · everyone back to full speed");
    }
  });
}

/* ================= tools ================= */

let toolsFilled = false;

function fillTools() {
  const cfg = S.config;
  const st = S.stats;
  $("fw-line").textContent = S.firmware ? `Firmware ${S.firmware}` : "";
  if (toolsFilled) return; // don't overwrite what the user is typing on later refreshes
  toolsFilled = true;
  const preset = PLAN_PRESETS.find((p) => p.gb === Number(cfg.quotaGb));
  $("cfg-plan").value = preset ? String(preset.gb) : "custom";
  $("cfg-quota").value = cfg.quotaGb;
  $("cfg-start").value = cfg.cycleStart;
  $("cfg-alert").value = cfg.alertPercent;

  $("hw-on").checked = st.data_volume_limit_switch === "1";
  const [val, factor] = String(st.data_volume_limit_size || "").split("_");
  if (Number(val)) $("hw-gb").value = Math.round((Number(val) * Number(factor || 1)) / 1024);
  else $("hw-gb").value = cfg.quotaGb;
  $("hw-alert").value = st.data_volume_alert_percent || cfg.alertPercent;

  if (S.net.net_select) $("bearer-select").value = S.net.net_select;

  const sl = S.sleep;
  $("sleep-on").checked = ["yes", "1", "user_define"].includes(sl.dormancy_when_low_flux);
  if (sl.mins_of_flux_count) $("sleep-mins").value = sl.mins_of_flux_count;
  if (sl.low_flux_limit) $("sleep-kb").value = sl.low_flux_limit;
  if (sl.flux_startTime) $("sleep-start").value = sl.flux_startTime;
  if (sl.flux_endTime) $("sleep-end").value = sl.flux_endTime;
}

/* ================= theme ================= */

const THEME_NEXT = { auto: "light", light: "dark", dark: "auto" };
const THEME_LABEL = { auto: "Theme: automatic (follows Windows)", light: "Theme: light", dark: "Theme: dark" };
const THEME_ICON = { auto: "auto", light: "sun", dark: "moon" };

function themePref() {
  try {
    const p = localStorage.getItem("theme");
    return THEME_NEXT[p] ? p : "auto";
  } catch {
    return "auto";
  }
}

function applyTheme(pref) {
  try {
    localStorage.setItem("theme", pref);
  } catch {}
  const root = document.documentElement;
  const light = matchMedia("(prefers-color-scheme: light)").matches;
  root.dataset.themePref = pref;
  root.dataset.theme = pref === "auto" ? (light ? "light" : "dark") : pref;
  const btn = $("btn-theme");
  btn.innerHTML = icon(THEME_ICON[pref]);
  btn.title = THEME_LABEL[pref];
}

/* ================= events ================= */

function bindEvents() {
  document.querySelectorAll(".rail-btn[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view)));

  $("btn-expand").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("popup.html?full=1") });
  $("btn-refresh").onclick = async () => {
    const b = $("btn-refresh");
    b.classList.remove("spin");
    void b.offsetWidth;
    b.classList.add("spin");
    chrome.runtime.sendMessage({ type: "POLL_NOW" }).catch(() => {});
    await connect();
  };
  $("sheet-backdrop").onclick = closeSheet;
  $("btn-theme").onclick = () => applyTheme(THEME_NEXT[themePref()]);
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (themePref() === "auto") applyTheme("auto");
  });

  $("login-form").onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    const baseUrl = $("login-url").value.trim().replace(/\/+$/, "");
    const username = $("login-user").value.trim() || "admin";
    const password = $("login-pass").value;
    const remember = $("login-remember").checked;
    api.setBaseUrl(baseUrl);
    S.config = await saveConfig({ baseUrl, username, password: remember ? password : "", autoLogin: remember });
    if (btn) btn.disabled = true;
    try {
      const res = await api.login(username, password);
      if (res.ok) {
        toast("Signed in");
        await connect();
      } else {
        toast("Wrong username or password", true);
      }
    } catch {
      toast(`Can't reach ${baseUrl}`, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // Home tiles
  document.querySelectorAll(".tile").forEach((tile) => {
    tile.onclick = async () => {
      const kind = tile.dataset.tile;
      if (kind === "work") return toggleWorkMode(tile);
      if (kind === "blocker") {
        if (!S.url.enabled && (S.url.blackRules || []).length === 0) {
          setView("control");
          return toast("Add sites to block first");
        }
        return act(tile, async () => {
          okOrThrow(await api.setUrlFilterEnable(!S.url.enabled, "0"), "Couldn't change the site blocker");
          toast(`Site blocker ${S.url.enabled ? "off" : "on"}`);
        });
      }
      if (kind === "cap") {
        const on = isOn(S.stats.flow_rate_limit_switch);
        return act(tile, async () => {
          okOrThrow(
            await api.setWanTrafficLimit({
              enabled: !on,
              unit: S.stats.flow_rate_limit_unit || $("wan1-unit").value,
              down: S.stats.flow_rate_limit_down || $("wan1-down").value,
              up: S.stats.flow_rate_limit_up || $("wan1-up").value,
            }),
            "Couldn't change the cap"
          );
          toast(on ? "Whole-box cap off" : "Whole-box cap on. Run a speed test to confirm");
        });
      }
      if (kind === "data") {
        const target = !S.live.connected;
        if (!target) {
          const yes = await confirmSheet({
            title: "Turn off mobile data?",
            text: "Every device on the box loses internet. The box stays reachable over Wi-Fi, so you can turn it back on from here.",
            confirmLabel: "Turn off",
            danger: true,
          });
          if (!yes) return;
        }
        return act(tile, async () => {
          okOrThrow(await api.setMobileConnection(target), "Couldn't change mobile data");
          toast(target ? "Reconnecting…" : "Mobile data off");
        });
      }
    };
  });

  // Work mode
  $("work-switch").onchange = (e) => {
    e.target.checked = Boolean(S.config.workModeActive); // state follows the box result
    toggleWorkMode(e.target);
  };
  document.querySelectorAll("#work-presets button").forEach((b) => {
    b.onclick = async () => {
      S.config = await saveConfig({ nonWorkDownKbps: Number(b.dataset.down), nonWorkUpKbps: Number(b.dataset.up) });
      renderControl();
      if (S.config.workModeActive) toast("New speed applies next time you turn Work Mode on");
    };
  });
  $("work-block-sites").onchange = async (e) => {
    S.config = await saveConfig({ workModeBlockUrls: e.target.checked });
  };

  // Rate limits
  $("rl-master").onchange = (e) =>
    act(e.target, async () => {
      okOrThrow(await api.setRateLimitEnable(e.target.checked), "Couldn't change per-device limits");
      toast(`Per-device limits ${e.target.checked ? "on" : "off"}`);
    });
  $("btn-add-rl").onclick = (e) => {
    const ip = $("rl-ip").value.trim();
    const down = Number($("rl-down").value);
    const up = Number($("rl-up").value);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || !down || !up) return toast("Enter an IP address and both speeds", true);
    act(e.currentTarget, async () => {
      if (!S.rate.enabled) await api.setRateLimitEnable(true);
      okOrThrow(await api.addRateLimit({ ip, downloadKbps: down, uploadKbps: up, comment: $("rl-label").value.trim() }), "Couldn't add (the box allows 10)");
      $("rl-ip").value = "";
      toast("Limit added");
    });
  };

  // Whole-box caps
  $("btn-wan1").onclick = (e) =>
    act(e.currentTarget, async () => {
      okOrThrow(
        await api.setWanTrafficLimit({ enabled: $("wan1-on").checked, down: $("wan1-down").value, up: $("wan1-up").value, unit: $("wan1-unit").value }),
        "Couldn't save the WAN speed limit"
      );
      toast("WAN speed limit saved");
    });
  $("btn-wan2").onclick = (e) =>
    act(e.currentTarget, async () => {
      okOrThrow(
        await api.setWanRestriction({ enabled: $("wan2-on").checked, down: $("wan2-down").value, up: $("wan2-up").value, unit: $("wan2-unit").value }),
        "Couldn't save the WAN restriction"
      );
      toast("WAN restriction saved");
    });

  // Site blocker
  $("url-on").onchange = (e) =>
    act(e.target, async () => {
      okOrThrow(await api.setUrlFilterEnable(e.target.checked, "0"), "Couldn't change the site blocker");
      toast(`Site blocker ${e.target.checked ? "on" : "off"}`);
    });
  document.querySelectorAll("#url-presets .chip").forEach((c) => {
    c.onclick = () => {
      if (c.classList.contains("added")) return;
      act(c, async () => {
        okOrThrow(await api.addUrlFilter(c.dataset.url, false), "Couldn't add the site");
        toast(`${c.dataset.url} added`);
      });
    };
  });
  const addUrl = (btn) => {
    const dom = $("url-input").value.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!dom) return;
    act(btn, async () => {
      okOrThrow(await api.addUrlFilter(dom, false), "Couldn't add the site");
      $("url-input").value = "";
      toast(`${dom} added`);
    });
  };
  $("btn-add-url").onclick = (e) => addUrl(e.currentTarget);
  $("url-input").onkeydown = (e) => e.key === "Enter" && addUrl($("btn-add-url"));

  // Tools: plan
  $("cfg-plan").onchange = (e) => {
    if (e.target.value !== "custom") $("cfg-quota").value = e.target.value;
  };
  $("btn-save-plan").onclick = async () => {
    const quotaGb = Math.max(1, Number($("cfg-quota").value) || 400);
    const preset = PLAN_PRESETS.find((p) => p.gb === quotaGb);
    const cycleStart = $("cfg-start").value || S.config.cycleStart;
    const alertPercent = Math.max(1, Math.min(100, Number($("cfg-alert").value) || 80));
    S.config = await saveConfig({ quotaGb, planName: preset ? preset.name : "Custom plan", cycleStart, alertPercent });
    toast("Plan saved");
    renderQuota();
    chrome.runtime.sendMessage({ type: "POLL_NOW" }).catch(() => {});
  };

  $("btn-save-hw").onclick = (e) =>
    act(e.currentTarget, async () => {
      okOrThrow(
        await api.setDataLimit({ enabled: $("hw-on").checked, limitValue: Number($("hw-gb").value) || S.config.quotaGb, unitFactor: "1024", alertPercent: Number($("hw-alert").value) || 80 }),
        "Couldn't save the box limit"
      );
      toast("Box limit saved");
    });
  $("btn-override").onclick = async () => {
    const gb = Number($("override-gb").value);
    if (Number.isNaN(gb) || gb < 0 || $("override-gb").value === "") return toast("Enter a number of GB", true);
    S.cycle = await overrideCycleUsedGb(gb);
    $("override-gb").value = "";
    toast(`This cycle set to ${gb} GB used`);
    renderQuota();
  };
  $("btn-calibrate").onclick = (e) => {
    const mb = Number($("calib-mb").value);
    if (Number.isNaN(mb) || mb < 0 || $("calib-mb").value === "") return toast("Enter a number of MB", true);
    act(e.currentTarget, async () => {
      await markCalibrated();
      okOrThrow(await api.calibrateDataMb(mb), "Calibration failed");
      toast(`Box counter set to ${mb} MB`);
    });
  };

  $("btn-save-bearer").onclick = (e) =>
    act(e.currentTarget, async () => {
      okOrThrow(await api.setBearerPreference($("bearer-select").value), "Couldn't change network mode");
      toast("Network mode changed");
    });

  // USSD
  document.querySelectorAll(".ussd-preset").forEach((b) => (b.onclick = () => ($("ussd-input").value = b.dataset.code)));
  const runUssd = async (btn, value, mode) => {
    const out = $("ussd-output");
    out.classList.remove("hidden");
    out.textContent = mode === "reply" ? `Replying ${value}…` : `Sending ${value}…`;
    btn.disabled = true;
    try {
      const res = await api.runUssd(value, mode);
      out.textContent = res.text || "(empty reply)";
      $("ussd-reply-row").classList.toggle("hidden", String(res.action) !== "1");
    } catch (err) {
      out.textContent = err.message;
      $("ussd-reply-row").classList.add("hidden");
    } finally {
      btn.disabled = false;
    }
  };
  $("btn-send-ussd").onclick = (e) => {
    const code = $("ussd-input").value.trim();
    if (code) runUssd(e.currentTarget, code, "send");
  };
  $("btn-reply-ussd").onclick = (e) => {
    const r = $("ussd-reply-input").value.trim();
    if (r) runUssd(e.currentTarget, r, "reply");
    $("ussd-reply-input").value = "";
  };

  // SMS
  $("btn-load-sms").onclick = async (e) => {
    const btn = e.currentTarget; // currentTarget is null again once the handler awaits
    const list = $("sms-list");
    list.innerHTML = "";
    list.appendChild(el("div", "empty", "Loading…"));
    btn.disabled = true;
    try {
      const msgs = await api.getSmsMessages(0, 10);
      list.innerHTML = "";
      if (msgs.length === 0) list.appendChild(el("div", "empty", "No messages."));
      for (const m of msgs) {
        const row = el("div", "row");
        row.style.alignItems = "flex-start";
        row.appendChild(iconEl("message", "mini-ico"));
        const g = el("div", "grow");
        g.appendChild(el("div", "name", m.number || "Unknown"));
        const body = el("div", "meta", m.content);
        body.style.whiteSpace = "pre-wrap";
        g.appendChild(body);
        row.append(g, el("span", "meta", m.date || ""));
        list.appendChild(row);
      }
    } catch {
      list.innerHTML = "";
      list.appendChild(el("div", "empty", "Couldn't load messages."));
    } finally {
      btn.disabled = false;
    }
  };

  $("btn-save-sleep").onclick = (e) =>
    act(e.currentTarget, async () => {
      okOrThrow(
        await api.setSleepSettings({
          workstate_wait_time: S.sleep.workstate_wait_time || "0",
          tz_lightoff_time: S.sleep.tz_lightoff_time || "0",
          gui_lcd_dormancy_time: S.sleep.gui_lcd_dormancy_time || "0",
          dormancy_when_low_flux: $("sleep-on").checked ? "yes" : "no",
          mins_of_flux_count: $("sleep-mins").value || "30",
          low_flux_limit: $("sleep-kb").value || "50",
          flux_startTime: $("sleep-start").value || "00:00",
          flux_endTime: $("sleep-end").value || "06:00",
        }),
        "Couldn't save sleep settings"
      );
      toast("Sleep settings saved");
    });

  document.querySelectorAll(".router-link").forEach((b) => (b.onclick = () => chrome.tabs.create({ url: `${S.config.baseUrl}/index.html${b.dataset.hash}` })));

  $("btn-logout").onclick = async () => {
    await api.logout().catch(() => {});
    S.config = await saveConfig({ autoLogin: false, password: "" });
    setConn("Locked", "warn");
    showLogin("Signed out.");
  };
  $("btn-reboot").onclick = async (e) => {
    const yes = await confirmSheet({
      title: "Restart the box?",
      text: "Internet drops for about a minute on every device.",
      confirmLabel: "Restart",
      danger: true,
    });
    if (!yes) return;
    const ok = await api.rebootRouter().catch(() => false);
    toast(ok ? "Box is restarting…" : "Restart failed", !ok);
  };

  // Background writes history once a minute; follow it live.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.cycleState) S.cycle = changes.cycleState.newValue;
    if (changes.devLog) S.devLog = changes.devLog.newValue || { devices: {} };
    if (document.hidden) return;
    if (changes.cycleState) {
      renderQuota();
      renderCharts();
    }
    if ((changes.cycleState || changes.devLog) && S.view === "usage") renderUsage();
  });
}

/* ================= init ================= */

async function init() {
  if (new URLSearchParams(location.search).get("full") === "1") {
    document.documentElement.classList.add("full");
    $("btn-expand").classList.add("hidden");
  }
  hydrateIcons();
  applyTheme(themePref());
  buildGauge();

  S.config = await getConfig();
  S.meta = await getDeviceMeta();
  [S.cycle, S.devLog] = await Promise.all([getCycleState(), getDevLog()]);
  api.setBaseUrl(S.config.baseUrl);

  $("login-url").value = S.config.baseUrl;
  $("login-user").value = S.config.username || "admin";
  $("login-remember").checked = Boolean(S.config.autoLogin || !S.config.password);

  bindEvents();
  renderQuota();
  renderCharts();
  drawSpark();
  await connect();
}

document.addEventListener("DOMContentLoaded", init);
