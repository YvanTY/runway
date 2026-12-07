/**
 * Lightweight SVG line charts. Colors come from CSS classes (theme tokens), never from JS.
 * Geometry is drawn in a fixed viewBox (W x H) stretched to the container; strokes use
 * vector-effect: non-scaling-stroke, and dots/labels/tooltips are HTML so they never distort.
 */

const W = 1000;
const H = 300;
const PAD_TOP = 14;
const PAD_BOTTOM = 6;

/** Monotone cubic (Fritsch–Carlson): smooth, never overshoots below zero. */
export function monotonePath(pts) {
  const n = pts.length;
  if (n === 0) return "";
  if (n === 1) return `M ${pts[0][0]} ${pts[0][1]}`;
  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6;
    m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
  }
  const t = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  const f = (v) => v.toFixed(1);
  let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const c1x = pts[i][0] + dx[i] / 3;
    const c1y = pts[i][1] + (t[i] * dx[i]) / 3;
    const c2x = pts[i + 1][0] - dx[i] / 3;
    const c2y = pts[i + 1][1] - (t[i + 1] * dx[i]) / 3;
    d += ` C ${f(c1x)} ${f(c1y)}, ${f(c2x)} ${f(c2y)}, ${f(pts[i + 1][0])} ${f(pts[i + 1][1])}`;
  }
  return d;
}

let gradSeq = 0;

/**
 * @param {HTMLElement} host  empty container (class "chart")
 * @param {object} o
 *   o.domain     number of x units (points are placed at x = index unless point.x given)
 *   o.points     [{x?, v, tip}] main series values
 *   o.max        y max
 *   o.guide      optional [[x, v], [x, v]] dashed reference line (e.g. even pace)
 *   o.projection optional [[x, v], [x, v]] dotted continuation
 *   o.limit      optional y value drawn as a dashed horizontal line (e.g. the quota)
 *   o.mark       optional {x, v} highlighted point (e.g. where the quota runs out)
 *   o.yTicks     [{v, label}]
 *   o.xLabels    [string] spread evenly under the plot
 *   o.tipOf      (point) => {title, value}
 */
export function renderLineChart(host, o) {
  const id = `cg${++gradSeq}`;
  const max = Math.max(1e-9, o.max);
  const X = (x) => (x / Math.max(1e-9, o.domain)) * W;
  const Y = (v) => H - PAD_BOTTOM - (Math.max(0, v) / max) * (H - PAD_TOP - PAD_BOTTOM);
  const pts = o.points.map((p, i) => ({ ...p, px: X(p.x ?? i), py: Y(p.v) }));
  const xy = pts.map((p) => [p.px, p.py]);
  const line = monotonePath(xy);
  const area = xy.length > 1 ? `${line} L ${xy[xy.length - 1][0].toFixed(1)} ${H} L ${xy[0][0].toFixed(1)} ${H} Z` : "";

  let grid = "";
  for (const t of o.yTicks || []) grid += `<line class="c-grid" x1="0" x2="${W}" y1="${Y(t.v).toFixed(1)}" y2="${Y(t.v).toFixed(1)}"/>`;
  const seg = (a, cls) => (a ? `<path class="${cls}" d="M ${X(a[0][0]).toFixed(1)} ${Y(a[0][1]).toFixed(1)} L ${X(a[1][0]).toFixed(1)} ${Y(a[1][1]).toFixed(1)}"/>` : "");

  host.innerHTML = `
    <div class="c-plot">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" class="c-stop-top"/><stop offset="1" class="c-stop-bottom"/>
        </linearGradient></defs>
        ${grid}
        ${o.limit != null ? `<line class="c-limit" x1="0" x2="${W}" y1="${Y(o.limit).toFixed(1)}" y2="${Y(o.limit).toFixed(1)}"/>` : ""}
        ${seg(o.guide, "c-guide")}
        ${area ? `<path class="c-area" d="${area}" fill="url(#${id})"/>` : ""}
        ${seg(o.projection, "c-proj")}
        <path class="c-line" d="${line}"/>
      </svg>
      <div class="c-y"></div>
      <div class="c-cursor"></div>
      <div class="c-dot"></div>
      <div class="c-end"></div>
      ${o.mark ? `<div class="c-mark" style="left:${((X(o.mark.x) / W) * 100).toFixed(2)}%;top:${((Y(o.mark.v) / H) * 100).toFixed(2)}%"></div>` : ""}
      <div class="c-tip"><b></b><span></span></div>
    </div>
    <div class="c-x"></div>`;

  const plot = host.querySelector(".c-plot");
  const yBox = host.querySelector(".c-y");
  for (const t of o.yTicks || []) {
    const lab = document.createElement("span");
    lab.textContent = t.label;
    lab.style.top = `${(Y(t.v) / H) * 100}%`;
    yBox.appendChild(lab);
  }
  const xBox = host.querySelector(".c-x");
  for (const l of o.xLabels || []) {
    const s = document.createElement("span");
    s.textContent = l;
    xBox.appendChild(s);
  }

  // Marker on the latest point
  const last = pts[pts.length - 1];
  const endDot = host.querySelector(".c-end");
  if (last) {
    endDot.style.left = `${(last.px / W) * 100}%`;
    endDot.style.top = `${(last.py / H) * 100}%`;
  } else {
    endDot.style.display = "none";
  }

  // Hover: nearest point
  const cursor = host.querySelector(".c-cursor");
  const dot = host.querySelector(".c-dot");
  const tip = host.querySelector(".c-tip");
  const hide = () => plot.classList.remove("hover");
  plot.onmouseleave = hide;
  plot.onmousemove = (e) => {
    if (!pts.length) return;
    const r = plot.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * W;
    let best = pts[0];
    for (const p of pts) if (Math.abs(p.px - fx) < Math.abs(best.px - fx)) best = p;
    const lx = (best.px / W) * 100;
    const ly = (best.py / H) * 100;
    cursor.style.left = `${lx}%`;
    dot.style.left = `${lx}%`;
    dot.style.top = `${ly}%`;
    const info = o.tipOf ? o.tipOf(best) : { title: "", value: String(best.v) };
    tip.querySelector("b").textContent = info.value;
    tip.querySelector("span").textContent = info.title;
    tip.style.left = `${Math.min(82, Math.max(18, lx))}%`;
    plot.classList.add("hover");
  };
}

/** Rounded ticks (0, step, 2*step) covering maxValue, in plain display units (e.g. GB). */
export function niceTicks(maxValue) {
  const raw = Math.max(maxValue, 1e-6) / 2;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  let step = mag * 10;
  for (const s of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    if (s * mag >= raw) {
      step = s * mag;
      break;
    }
  }
  return { max: step * 2, ticks: [0, step, step * 2] };
}
