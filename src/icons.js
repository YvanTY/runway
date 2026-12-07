/**
 * Inline stroke icons (24x24, currentColor). Static strings only — never interpolate data here.
 */
const PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v11.5h13V9"/><path d="M10 20.5v-6h4v6"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7.5 16v-4"/><path d="M12 16V8"/><path d="M16.5 16v-6.5"/>',
  devices: '<rect x="2.5" y="4.5" width="13" height="10" rx="2"/><path d="M6.5 18.5h5"/><rect x="17.5" y="8" width="4.5" height="11.5" rx="1.4"/>',
  sliders: '<path d="M4 6h9"/><path d="M17 6h3"/><circle cx="15" cy="6" r="2"/><path d="M4 12h3"/><path d="M11 12h9"/><circle cx="9" cy="12" r="2"/><path d="M4 18h11"/><path d="M19 18h1"/><circle cx="17" cy="18" r="2"/>',
  tools: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>',
  refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 3.5V8H16"/>',
  expand: '<path d="M14.5 3.5h6v6"/><path d="m20.5 3.5-7 7"/><path d="M9.5 20.5h-6v-6"/><path d="m3.5 20.5 7-7"/>',
  down: '<path d="M12 4.5v15"/><path d="m6 13.5 6 6 6-6"/>',
  up: '<path d="M12 19.5v-15"/><path d="m6 10.5 6-6 6 6"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2V7"/><path d="M3 12.5h18"/>',
  shield: '<path d="M12 3 19.5 6v5.5c0 4.6-3.2 8.1-7.5 9.5-4.3-1.4-7.5-4.9-7.5-9.5V6z"/><path d="m9.5 9.5 5 5M14.5 9.5l-5 5"/>',
  power: '<path d="M12 3v8.5"/><path d="M6.6 6.6a7.6 7.6 0 1 0 10.8 0"/>',
  gauge: '<path d="M4 18a9 9 0 1 1 16 0"/><path d="m12 13.5 4.5-4.5"/><circle cx="12" cy="14" r="1.2"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.5 18.5h3"/>',
  laptop: '<rect x="4" y="4.5" width="16" height="11" rx="1.6"/><path d="M2 19.5h20"/>',
  tv: '<rect x="2.5" y="4.5" width="19" height="13" rx="2"/><path d="M8 21h8"/><path d="M12 17.5V21"/>',
  lan: '<rect x="4" y="9" width="16" height="11.5" rx="2"/><path d="M8.5 9V4.5h7V9"/><path d="M9 15h.01M12 15h.01M15 15h.01"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z"/>',
  x: '<path d="M17.5 6.5 6.5 17.5M6.5 6.5l11 11"/>',
  pencil: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-4-4L4 16z"/>',
  zap: '<path d="M13 2.5 4.5 14h7l-1 7.5 8.5-11.5h-7z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  signal: '<path d="M4 20v-3"/><path d="M9 20v-7"/><path d="M14 20V9"/><path d="M19 20V4.5"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/>',
  logout: '<path d="M14.5 4h4.5v16h-4.5"/><path d="m10 8-4 4 4 4"/><path d="M6 12h10"/>',
  moon: '<path d="M20 14.5A8.2 8.2 0 1 1 9.5 4a6.6 6.6 0 0 0 10.5 10.5z"/>',
  link: '<path d="M14 4h6v6"/><path d="m20 4-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  lock: '<rect x="5" y="11" width="14" height="9.5" rx="2.2"/><path d="M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11"/>',
  hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.8 16a5 5 0 0 1 6.4 0"/><path d="M12 19.5h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.8h.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  auto: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
  trend: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
};

export function icon(name, cls = "") {
  const body = PATHS[name] || PATHS.globe;
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function hydrateIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((node) => {
    if (!node.dataset.iconDone) {
      node.innerHTML = icon(node.dataset.icon);
      node.dataset.iconDone = "1";
    }
  });
}
