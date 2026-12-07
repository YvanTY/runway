/**
 * MTN Box (T30PRO 4G CPE) Router API Client
 * Verified against CPE_T30PRO_230A firmware (/reqproc/proc_get & /reqproc/proc_post).
 */

export function btoaUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export async function sha256Hex(str) {
  const data = new TextEncoder().encode(str);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Decodes router UCS-2 / UTF-16BE hex strings used in SMS & USSD responses.
 */
export function decodeUcs2Hex(hex) {
  if (!hex || typeof hex !== "string") return "";
  const cleaned = hex.trim();
  if (/^[0-9a-fA-F]{4,}$/.test(cleaned) && cleaned.length % 4 === 0) {
    let out = "";
    for (let i = 0; i < cleaned.length; i += 4) {
      const code = parseInt(cleaned.slice(i, i + 4), 16);
      if (code === 0) continue;
      out += String.fromCharCode(code);
    }
    return out;
  }
  return cleaned;
}

export class RouterAPI {
  constructor(baseUrl = "http://192.168.1.1") {
    this.setBaseUrl(baseUrl);
  }

  setBaseUrl(url) {
    this.baseUrl = (url || "http://192.168.1.1").replace(/\/+$/, "");
  }

  async _fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 8000);
    try {
      const res = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
        ...options,
      });
      const text = await res.text();
      if (!text || !text.trim()) return {};
      try {
        return JSON.parse(text);
      } catch {
        // Some CGI calls return trailing characters or plain text
        const match = text.match(/\{[\s\S]*\}/);
        if (match) return JSON.parse(match[0]);
        throw new Error(`Invalid router JSON response`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async get(cmd, extraParams = {}) {
    const cmdStr = Array.isArray(cmd) ? cmd.join(",") : cmd;
    const params = new URLSearchParams({
      isTest: "false",
      cmd: cmdStr,
    });
    if (cmdStr.includes(",")) {
      params.set("multi_data", "1");
    }
    for (const [k, v] of Object.entries(extraParams)) {
      if (v !== undefined && v !== null) params.set(k, String(v));
    }
    return this._fetchJson(`${this.baseUrl}/reqproc/proc_get?${params.toString()}`, {
      method: "GET",
    });
  }

  async post(payload, { skipToken = false } = {}) {
    const bodyObj = { isTest: "false", ...payload };
    if (!skipToken) {
      try {
        const tokRes = await this.get("get_token_identity");
        if (tokRes && tokRes.token) {
          bodyObj.CSRFToken = await sha256Hex(tokRes.token);
        }
      } catch {
        // Proceed if endpoint doesn't return token
      }
    }
    const pairs = [];
    for (const [k, v] of Object.entries(bodyObj)) {
      if (v === undefined || v === null) continue;
      pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
    return this._fetchJson(`${this.baseUrl}/reqproc/proc_post`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: pairs.join("&"),
    });
  }

  async checkSession() {
    const data = await this.get(["loginfo", "network_provider", "cr_version"]);
    // The box's own UI treats only loginfo === "ok" as signed in. Other fields can be
    // non-empty without a session, and reading counters then returns empty strings.
    const loggedIn = data.loginfo === "ok";
    return {
      reachable: true,
      loggedIn,
      provider: data.network_provider || "",
      firmware: data.cr_version || "",
      loginfo: data.loginfo || "",
    };
  }

  async login(username, password) {
    const randRes = await this.get("get_random_login");
    const randomLogin = randRes.random_login || "";
    const passwordHash = await sha256Hex(randomLogin + password);
    const uniqueCreds =
      (await sha256Hex(Math.random().toString())) +
      (await sha256Hex(Math.random().toString()));

    const res = await this.post({
      goformId: "LOGIN",
      username: btoaUtf8(username),
      password: btoaUtf8(passwordHash),
      unique_login_credentials: uniqueCreds,
    });

    const ok = res && (res.result === 0 || res.result === "0" || res.result === "success");
    return { ok, raw: res };
  }

  async logout() {
    return this.post({ goformId: "LOGOUT" });
  }

  async getStatus() {
    const [normal, info] = await Promise.all([
      this.get("NORMAL_DATA"),
      this.get([
        "network_type",
        "rssi",
        "rscp",
        "lte_rsrp",
        "wan_ipaddr",
        "ppp_status",
        "rj45_state",
        "battery_percentage",
        "battery_exist",
        "power_exist",
        "SSID1",
        "MAX_Access_num",
        "lan_ipaddr",
        "client_mac_address",
        "msisdn",
      ]),
    ]);
    return { ...normal, ...info };
  }

  /**
   * Cheap call for the 2-second live view. realtime_*_thrpt are bytes per second
   * (realtime_*_bytes are session totals, not speeds).
   */
  async getLive() {
    return this.get([
      "loginfo",
      "realtime_rx_thrpt",
      "realtime_tx_thrpt",
      "realtime_time",
      "ppp_status",
      "network_type",
      "monthly_rx_bytes",
      "monthly_tx_bytes",
      "traffic_alined_delta",
    ]);
  }

  async getTrafficStats() {
    return this.get([
      "loginfo",
      "realtime_rx_thrpt",
      "realtime_tx_thrpt",
      "data_volume_limit_switch",
      "data_volume_limit_unit",
      "data_volume_limit_size",
      "data_volume_alert_percent",
      "monthly_tx_bytes",
      "monthly_rx_bytes",
      "monthly_time",
      "traffic_alined_delta",
      "use_flow_day0",
      "use_flow_day1",
      "use_flow_day2",
      "use_flow_day3",
      "use_flow_day4",
      "use_flow_day5",
      "use_flow_day6",
      "month_use",
      "realtime_tx_bytes",
      "realtime_rx_bytes",
      "realtime_time",
      "rx_since_restore",
      "tx_since_restore",
      "total_since_restore",
      "flow_rate_limit_switch",
      "flow_rate_limit_unit",
      "flow_rate_limit_up",
      "flow_rate_limit_down",
      "tz_rate_limit_up",
      "tz_rate_limit_down",
      "tz_rate_limit_enable",
      "tz_rate_limit_unit",
    ]);
  }

  async setDataLimit({ enabled, limitValue, unitFactor = "1024", alertPercent = 80 }) {
    const payload = {
      goformId: "DATA_LIMIT_SETTING",
      data_volume_limit_switch: enabled ? "1" : "0",
      data_remind_sms_switch: "0",
    };
    if (enabled) {
      payload.data_volume_limit_unit = "data";
      payload.data_volume_limit_size = `${limitValue}_${unitFactor}`;
      payload.data_volume_alert_percent = String(alertPercent);
    }
    const res = await this.post(payload);
    return res && res.result === "success";
  }

  async calibrateDataMb(mb) {
    const res = await this.post({
      goformId: "FLOW_CALIBRATION_MANUAL",
      calibration_way: "data",
      time: 0,
      data: String(Math.round(Number(mb) || 0)),
    });
    return res && res.result === "success";
  }

  async setWanTrafficLimit({ enabled, unit = "KB", up = 256, down = 640 }) {
    const res = await this.post({
      goformId: "SET_TRAFFIC_WAN_LIMIT",
      flow_rate_limit_switch: enabled ? "yes" : "no",
      flow_rate_limit_unit: unit,
      flow_rate_limit_up: String(up),
      flow_rate_limit_down: String(down),
    });
    return res && res.result === "success";
  }

  async setWanRestriction({ enabled, unit = "KB", up = 256, down = 640 }) {
    const res = await this.post({
      goformId: "GOFORM_SET_WAN_RESTRICTION",
      tz_rate_limit_enable: enabled ? "yes" : "no",
      tz_rate_limit_unit: unit,
      tz_rate_limit_up: String(up),
      tz_rate_limit_down: String(down),
    });
    return res && res.result === "success";
  }

  async getRateLimits() {
    const cmds = ["RateLimitEnable"];
    for (let i = 0; i < 10; i++) cmds.push(`RateLimitRules_${i}`);
    const data = await this.get(cmds);
    const rules = [];
    for (let i = 0; i < 10; i++) {
      const raw = data[`RateLimitRules_${i}`];
      if (raw) {
        const parts = raw.split(",");
        rules.push({
          index: i,
          ip: parts[0] || "",
          downKbps: Number(parts[1] || 0),
          upKbps: Number(parts[2] || 0),
          comment: parts[3] || "",
          ipv6: parts[4] || "",
        });
      }
    }
    return {
      enabled: data.RateLimitEnable === "1",
      rules,
    };
  }

  async setRateLimitEnable(enabled) {
    const res = await this.post({
      goformId: "ADD_RATE_LIMIT",
      RateLimitEnable: enabled ? "1" : "0",
    });
    return res && res.result === "success";
  }

  async addRateLimit({ ip, downloadKbps, uploadKbps, comment = "" }) {
    const res = await this.post({
      goformId: "ADD_RATE_LIMIT",
      ip_address: ip,
      ipv6_ip_address: "",
      download_speed: String(downloadKbps),
      upload_speed: String(uploadKbps),
      comment: String(comment).slice(0, 30),
    });
    return res && res.result === "success";
  }

  async deleteRateLimits(indices) {
    if (!indices || indices.length === 0) return true;
    const res = await this.post({
      goformId: "DEL_RATE_LIMIT",
      delete_id: indices.join(";") + ";",
    });
    return res && res.result === "success";
  }

  async getConnectedDevices() {
    const [wifiRes, cableRes, namesRes, clientRes] = await Promise.all([
      this.get("station_list"),
      this.get("lan_station_list").catch(() => ({})),
      this.get("hostNameList").catch(() => ({})),
      this.get(["client_mac_address", "user_ip_addr"]).catch(() => ({})),
    ]);

    const nameMap = {};
    if (Array.isArray(namesRes.hostNameList)) {
      for (const item of namesRes.hostNameList) {
        if (item.mac) nameMap[item.mac.toUpperCase()] = item.hostname || "";
      }
    } else if (Array.isArray(namesRes.devices)) {
      for (const item of namesRes.devices) {
        if (item.mac) nameMap[item.mac.toUpperCase()] = item.hostname || "";
      }
    }

    const devices = [];
    const seenMacs = new Set();

    const wifiList = Array.isArray(wifiRes.station_list) ? wifiRes.station_list : [];
    for (const d of wifiList) {
      const mac = (d.mac_addr || "").toUpperCase();
      if (mac) seenMacs.add(mac);
      devices.push({
        type: "wifi",
        ssidIndex: d.ssid_index || "1",
        mac,
        ip: d.ip_addr || "",
        hostname: (mac && nameMap[mac]) || d.hostname || "Unknown",
      });
    }

    const cableList = Array.isArray(cableRes.lan_station_list)
      ? cableRes.lan_station_list
      : Array.isArray(cableRes.station_list)
      ? cableRes.station_list
      : [];
    for (const d of cableList) {
      const mac = (d.mac_addr || "").toUpperCase();
      if (mac && seenMacs.has(mac)) continue;
      devices.push({
        type: "cable",
        ssidIndex: "LAN",
        mac,
        ip: d.ip || d.ip_addr || "",
        hostname: (mac && nameMap[mac]) || d.hostname || "Unknown",
      });
    }

    return {
      devices,
      selfMac: (clientRes.client_mac_address || "").toUpperCase(),
      selfIp: clientRes.user_ip_addr || "",
    };
  }

  async editHostname(mac, hostname) {
    const res = await this.post({
      goformId: "EDIT_HOSTNAME",
      mac,
      hostname,
    });
    return res && res.result === "success";
  }

  async getMacFilter() {
    const data = await this.get([
      "ACL_mode",
      "wifi_mac_black_list",
      "wifi_mac_white_list",
      "client_mac_address",
    ]);
    const mode = String(data.ACL_mode || "0");
    const black = data.wifi_mac_black_list
      ? data.wifi_mac_black_list.split(";").filter(Boolean)
      : [];
    const white = data.wifi_mac_white_list
      ? data.wifi_mac_white_list.split(";").filter(Boolean)
      : [];
    return {
      mode,
      blackList: black.map((m) => m.toUpperCase()),
      whiteList: white.map((m) => m.toUpperCase()),
      selfMac: (data.client_mac_address || "").toUpperCase(),
    };
  }

  async setMacFilter({ mode, blackList, whiteList }) {
    const payload = {
      goformId: "WIFI_MAC_FILTER",
      ACL_mode: String(mode),
    };
    if (String(mode) === "1") {
      payload.wifi_mac_white_list = (whiteList || []).join(";");
    } else if (String(mode) === "2") {
      payload.wifi_mac_black_list = (blackList || []).join(";");
    }
    const res = await this.post(payload);
    return res && res.result === "success";
  }

  async getUrlFilter() {
    const [status, blackRes, whiteRes] = await Promise.all([
      this.get(["url_filter_enable", "url_filter_rule"]),
      this.get("websURLFilters"),
      this.get("websWhiteURLFilters").catch(() => ({})),
    ]);
    const parseList = (str) =>
      str
        ? str
            .split(";")
            .filter(Boolean)
            .map((url, index) => ({ index, url }))
        : [];
    return {
      enabled: status.url_filter_enable === "1",
      ruleMode: status.url_filter_rule || "0",
      blackRules: parseList(blackRes.websURLFilters),
      whiteRules: parseList(whiteRes.websWhiteURLFilters),
    };
  }

  async setUrlFilterEnable(enabled, ruleMode = "0") {
    const res = await this.post({
      goformId: "URL_FILTER_SWITCH",
      url_filter_enable: enabled ? "1" : "0",
      url_filter_rule: String(ruleMode),
    });
    return res && res.result === "success";
  }

  async addUrlFilter(url, isWhite = false) {
    const res = await this.post({
      goformId: isWhite ? "WHITE_URL_FILTER_ADD" : "URL_FILTER_ADD",
      addURLFilter: url.trim(),
    });
    return res && res.result === "success";
  }

  async deleteUrlFilters(indices, isWhite = false) {
    if (!indices || indices.length === 0) return true;
    const res = await this.post({
      goformId: isWhite ? "GOFORM_WHITE_URL_FILTER_DELETE" : "URL_FILTER_DELETE",
      url_filter_delete_id: indices.join(";") + ";",
    });
    return res && res.result === "success";
  }

  async getSleepSettings() {
    return this.get([
      "dormancy_support_enable",
      "workstate_wait_time",
      "tz_lightoff_time",
      "dormancy_when_low_flux",
      "mins_of_flux_count",
      "low_flux_limit",
      "flux_startTime",
      "flux_endTime",
      "gui_lcd_dormancy_time",
    ]);
  }

  async setSleepSettings(settings) {
    const res = await this.post({
      goformId: "GOFORM_DORMANCY_TIME",
      ...settings,
    });
    return res && res.result === "success";
  }

  async getNetworkMode() {
    return this.get([
      "current_network_mode",
      "net_select",
      "net_select_mode",
      "ppp_status",
    ]);
  }

  async setBearerPreference(bearerPreference) {
    const res = await this.post({
      goformId: "SET_BEARER_PREFERENCE",
      BearerPreference: bearerPreference,
    });
    return res && res.result === "success";
  }

  async setMobileConnection(connect) {
    const res = await this.post({
      goformId: connect ? "CONNECT_NETWORK" : "DISCONNECT_NETWORK",
      disconnect_internet: connect ? "0" : "1",
      notCallback: "true",
    });
    return res && res.result === "success";
  }

  async getSmsMessages(page = 0, count = 15) {
    const data = await this.get("sms_data_total", {
      page,
      data_per_page: count,
      mem_store: 1,
      tags: 10,
      order_by: "order by id desc",
    });
    const rawList = Array.isArray(data.messages) ? data.messages : [];
    return rawList.map((m) => ({
      id: m.id,
      number: m.number || "",
      content: decodeUcs2Hex(m.content || ""),
      date: m.date || "",
      tag: m.tag || "",
    }));
  }

  async runUssd(command, sendOrReply = "send") {
    const payload = {
      goformId: "USSD_PROCESS",
      USSD_operator: sendOrReply === "reply" ? "ussd_reply" : "ussd_send",
      notCallback: "true",
    };
    if (sendOrReply === "reply") {
      payload.USSD_reply_number = command;
    } else {
      payload.USSD_send_number = command;
    }
    const postRes = await this.post(payload);
    if (!postRes || postRes.result !== "success") {
      throw new Error("USSD command failed to send");
    }

    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((r) => setTimeout(r, 900));
      const flagRes = await this.get("ussd_write_flag");
      const flag = String(flagRes.ussd_write_flag || "");
      if (flag === "15") continue;
      if (flag === "16") {
        const info = await this.get("ussd_data_info");
        return {
          text: decodeUcs2Hex(info.ussd_data || ""),
          action: info.ussd_action || "0",
        };
      }
      const errMap = {
        "1": "No service / SIM not ready",
        "2": "Network terminated USSD session",
        "3": "USSD timed out",
        "4": "USSD timed out",
        "10": "USSD busy — retry",
        "41": "Operation not supported (switch off 4G-Only mode first)",
        "99": "USSD unsupported in current mode",
        unknown: "USSD unknown error",
      };
      throw new Error(errMap[flag] || `USSD error (flag=${flag})`);
    }
    throw new Error("USSD timed out waiting for network response");
  }

  async rebootRouter() {
    const res = await this.post({ goformId: "REBOOT_DEVICE" });
    return res && res.result === "success";
  }
}
