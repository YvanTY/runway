import { RouterAPI } from "./src/router-api.js";
import {
  GB,
  getConfig,
  getCycleState,
  recordTrafficReading,
  recordDevicePresence,
  getDevLog,
  formatGb,
  formatShortDate,
} from "./src/storage.js";
import { forecastCycle, fullDaySeries } from "./src/forecast.js";

const ALARM_NAME = "mtn-box-poll";
const DEVICE_SAMPLE_MS = 4.5 * 60 * 1000;
let polling = null;

async function setBadge(text, color) {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
}

async function pollRouter() {
  const config = await getConfig();
  const api = new RouterAPI(config.baseUrl);
  try {
    let session = await api.checkSession();
    if (!session.loggedIn && config.autoLogin && config.password) {
      const res = await api.login(config.username || "admin", config.password);
      if (res.ok) session = await api.checkSession();
    }
    if (!session.loggedIn) {
      await setBadge("", "#64748B");
      return;
    }

    const stats = await api.getTrafficStats();
    const rec = await recordTrafficReading(stats, config);
    if (!rec) return; // session dropped mid-poll: keep the last good numbers

    // The device list is the heaviest request; every 5 minutes is plenty for online-time totals.
    try {
      const log = await getDevLog();
      if (Date.now() - (log.lastSampleAt || 0) >= DEVICE_SAMPLE_MS) {
        const dev = await api.getConnectedDevices();
        await recordDevicePresence(dev.devices);
      }
    } catch {
      /* device list is optional */
    }

    const quotaBytes = (Number(config.quotaGb) || 400) * GB;
    const pct = quotaBytes > 0 ? Math.min(999, Math.round((rec.cycleUsed / quotaBytes) * 100)) : 0;
    const alertAt = Number(config.alertPercent) || 80;
    const color = pct >= alertAt ? "#E5484D" : config.workModeActive ? "#3E7BFA" : "#2A9D5C";
    await setBadge(`${pct}%`, color);

    const state = await getCycleState();
    if (alertAt > 0 && pct >= alertAt && state.lastAlertCycleKey !== rec.info.cycleKey) {
      state.lastAlertCycleKey = rec.info.cycleKey;
      await chrome.storage.local.set({ cycleState: state });
      chrome.notifications.create(`quota-alert-${rec.info.cycleKey}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: `Runway: ${pct}% of your data used`,
        message: `${formatGb(rec.cycleUsed)} of ${config.quotaGb} GB used, ${rec.info.daysRemaining} days left. Turn on Work Mode to slow down video on other devices.`,
        priority: 2,
      });
    }

    // Early warning: once a cycle, as soon as the pace says the data won't reach renewal.
    const fc = forecastCycle({
      quotaBytes,
      usedBytes: rec.cycleUsed,
      info: rec.info,
      series: fullDaySeries(state, rec.info),
    });
    if (fc.verdict === "short" && !fc.early && state.lastForecastAlertCycleKey !== rec.info.cycleKey) {
      state.lastForecastAlertCycleKey = rec.info.cycleKey;
      await chrome.storage.local.set({ cycleState: state });
      chrome.notifications.create(`forecast-alert-${rec.info.cycleKey}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: `Runway: data runs out around ${formatShortDate(fc.runOut)}`,
        message: `At ${formatGb(fc.rate)}/day, your ${config.quotaGb} GB won't reach renewal on ${formatShortDate(rec.info.end)}. Stay under ${formatGb(fc.safeRate)}/day to make it.`,
        priority: 1,
      });
    }
  } catch {
    await setBadge("OFF", "#475569");
  }
}

function pollOnce() {
  if (!polling) polling = pollRouter().finally(() => (polling = null));
  return polling;
}

function ensureAlarm() {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  pollOnce();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  pollOnce();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) pollOnce();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "POLL_NOW") {
    pollOnce()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});
