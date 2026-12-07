# Runway

**Will your data bundle last until renewal?** Runway is a Chrome extension for 4G home boxes (built and tested on the **T30PRO** home box sold by MTN Cameroon). It tracks how much data you use, forecasts the day your premium volume runs out, and gives you controls for the speed limits and filters that the box's own web page hides.

![Runway dashboard, dark theme](docs/screenshots/dashboard-dark.png)

## Why

Home 4G plans give you a fixed premium volume (for example 400 GB for 30 days), then slow the line down to about 1 Mbps. The box shows a counter, but it doesn't tell you the thing you need to know: **at the way you're using it, will the data last until renewal?** Runway answers that, and gives you levers to slow things down before it's too late.

## Features

**Forecast**
- Run-out date and the chance that your data lasts until renewal. The estimate weights recent days more, so it reacts when your habits change.
- *Safe pace*: the most you can use per day and still reach renewal.
- A timeline of the billing period, and a notification as soon as the forecast says you won't make it.

**Usage**
- Remaining premium data on a gauge, plus live download and upload speed.
- Cumulative usage since renewal, with an even-pace line, the forecast and the premium limit.
- The last 24 hours, hour by hour.
- Daily bars for the whole cycle, and which devices were online each day.

**Control**
- **Work Mode**: one tap keeps your work devices at full speed and limits every other device (for example to 1.5 Mbps), so video streams use less data.
- Per-device speed limits, block or unblock a device, and rename devices.
- Whole-box speed caps and a site blocker. Both are hidden in the box's own UI.
- Box data limit, counter calibration, network mode (4G/3G/2G), USSD codes, SMS inbox and sleep-when-idle settings.

**Design**
- Light and dark themes (or follow Windows), in a 420×600 popup with phone-style bottom tabs or a full-page dashboard.
- Light on resources: nothing polls while the page is hidden, there are no blur effects, and only values that changed are redrawn.

| Popup | Forecast (light, at risk) | Devices |
|---|---|---|
| ![](docs/screenshots/popup-dark.png) | ![](docs/screenshots/popup-forecast-light.png) | ![](docs/screenshots/popup-devices-dark.png) |

![Runway dashboard, light theme, forecast at risk](docs/screenshots/dashboard-light-at-risk.png)

## Install

Runway isn't on the Chrome Web Store. Load it unpacked:

1. Download this repository (**Code → Download ZIP**) and unzip it, or `git clone` it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the folder that contains `manifest.json`.
4. Pin Runway, open it while connected to your box, and sign in with the admin password printed on the sticker under the box.

Turn on **Stay signed in** so usage keeps being recorded in the background (once a minute) while Chrome is open.

## How the forecast works

- **Pace**: a blend of the cycle average and a recent-weighted average of full days (half-life 3 days). The recent part gets more weight as more days are known, up to 70% after a week. The renewal day and the first day of recording are skipped, because they're usually partial.
- **Uncertainty**: how much your daily usage varies gives a probability of lasting until renewal and a likely run-out window, instead of a single date.
- **Example**: with a 400 GB plan, 8 GB on day 1 and 12 GB on day 2 is about 10 GB/day. The data would last about 40 days, so the 30-day cycle is covered with roughly 100 GB to spare. At 20 GB/day it runs out around day 20.

## Compatibility

- Built for the **T30PRO 4G CPE** (firmware `CPE_T30PRO_230A_B-P42U17-240710-NV7645`) at `http://192.168.1.1`.
- Other boxes that use the same `/reqproc/proc_get` and `/reqproc/proc_post` web API (many ZTE-based firmwares do) may work. Host permissions cover `192.168.1.1`, `192.168.0.1` and `192.168.8.1`.
- The box doesn't count data per device, so Runway shows how long each device was online instead.
- Data is only recorded while Chrome runs on a computer connected to the box.

## Privacy and safety

- Everything stays on your computer. Runway only talks to your box on the local network. It has no server, analytics or tracking.
- If you choose **Stay signed in**, the box password is saved in Chrome's local extension storage on this computer.
- Some controls use firmware settings that the box's own UI hides. They're read back after saving, but run a speed test to confirm that a cap or limit actually applies on your firmware.
- Restart and mobile-data-off ask for confirmation first.

## Project layout

```
manifest.json       MV3 manifest
background.js       service worker: polls the box every minute, records usage, badge and alerts
popup.html/.css/.js the dashboard (popup and full page)
theme.js            applies the light/dark theme before first paint
rules.json          adds the Referer/Origin headers the box's API expects
src/router-api.js   box API client (login, stats, devices, limits, filters, USSD, SMS)
src/storage.js      settings, 30-day cycle tracking, history buckets, formatters
src/forecast.js     run-out forecast
src/charts.js       lightweight SVG line charts
src/icons.js        inline SVG icons
```

## Disclaimer

Runway is an independent project. It is not affiliated with, endorsed by, or supported by MTN or the box manufacturer. Use it at your own risk.

## License

[MIT](LICENSE)
