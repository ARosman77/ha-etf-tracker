/* ETF Tracker: sidebar panel and Lovelace card. No external dependencies. */
(() => {
"use strict";
if (customElements.get("etf-tracker-panel")) return;

const PALETTE = {
  light: ["#257de0","#f47230","#00b894","#f2a600","#ee7fac","#008a17","#6a4ce2","#ec4647"],
  dark:  ["#338ced","#e76624","#00a888","#d28e05","#e24d8b","#0aac23","#9887ef","#eb6263"],
};
const OTHER = "#8a8a8a";
const RANGES = ["1M","3M","6M","YTD","1Y","3Y","5Y","ALL"];
const CHARTS = {
  value: "Value vs. invested",
  allocation: "Allocation",
  performance: "Performance (time-weighted)",
  gain: "Profit / loss",
  monthly: "Monthly returns",
  stacked: "Value by ETF",
  compare: "ETF price comparison",
  price: "Price and my trades",
  drawdown: "Drawdown",
};
const DEFAULT_PREFS = {
  range: "1Y", charts: ["value","allocation","performance","monthly"],
  hidden: [], area: true, hideValues: false, height: 260, priceEtf: null,
};

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };

function formats(hass, currency, hide) {
  const lang = hass?.locale?.language || "en";
  const num = (v, o) => new Intl.NumberFormat(lang, o).format(v);
  return {
    money: (v, c) => v == null ? "–" : hide ? "••••" : num(v, { style: "currency", currency: c || currency }),
    axisMoney: (v) => hide ? "••" : num(v, { notation: "compact", maximumFractionDigits: 1 }),
    price: (v, c) => v == null ? "–" : num(v, { style: "currency", currency: c, maximumFractionDigits: 4 }),
    qty: (v) => hide ? "••" : num(v, { maximumFractionDigits: 4 }),
    pct: (v) => v == null ? "–" : (v > 0 ? "+" : "") + num(v, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + "%",
    plain: (v) => num(v, { maximumFractionDigits: 1 }) + "%",
    date: (d) => new Date(d + "T12:00:00").toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }),
    tick: (d, long) => new Date(d + "T12:00:00").toLocaleDateString(lang, long ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" }),
  };
}

const colorOf = (item, dark) => item.color || PALETTE[dark ? "dark" : "light"][item.slot] || OTHER;

/* ------------------------------------------------------------ charts */

function niceTicks(min, max, count = 4) {
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) ticks.push(+v.toFixed(10));
  return ticks;
}

function legend(items) {
  if (items.length < 2) return "";
  return `<div class="legend">${items.map((s) =>
    `<span><i style="background:${esc(s.color)}"></i>${esc(s.name)}</span>`).join("")}</div>`;
}

/* series: [{name,color,values,area,dashed}], markers: [{i,value,type,label}] */
function xyChart(host, { dates, series, fmt, axisFmt, height, zero, stacked, bars, markers = [], labels, lines }) {
  if (!dates.length || !series.length) { host.innerHTML = `<div class="empty">No data for this period.</div>`; return; }
  const W = Math.max(host.clientWidth || 600, 260), H = height, L = 54, R = 10, T = 8, B = 22;
  const stacks = [];
  if (stacked) {
    let base = dates.map(() => 0);
    for (const s of series) {
      const top = base.map((b, i) => b + (s.values[i] || 0));
      stacks.push({ base, top }); base = top;
    }
  }
  const all = stacked ? [...stacks.flatMap((s) => s.top), 0]
    : [...series.flatMap((s) => s.values), ...markers.map((m) => m.value)].filter((v) => v != null);
  if (zero || bars) all.push(0);
  if (!all.length) { host.innerHTML = `<div class="empty">No price data yet.</div>`; return; }
  const ticks = niceTicks(Math.min(...all), Math.max(...all));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const times = dates.map((d) => Date.parse(d));
  const span = times[times.length - 1] - times[0] || 1;
  const band = (W - L - R) / dates.length;
  const x = bars ? (i) => L + band * (i + 0.5) : (i) => L + ((times[i] - times[0]) / span) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = (vals) => { let d = "", pen = false; vals.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; }); return d; };

  let svg = ticks.map((t) => `<line class="${t === 0 ? "base" : "grid"}" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/>
    <text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${esc(axisFmt(t))}</text>`).join("");
  const n = Math.min(dates.length, Math.max(2, Math.floor((W - L) / 100)));
  const long = span > 320 * 864e5;
  for (let k = 0; k < n; k++) {
    const i = n === 1 ? 0 : Math.round((k * (dates.length - 1)) / (n - 1));
    const anchor = bars ? "middle" : k === 0 ? "start" : k === n - 1 ? "end" : "middle";
    svg += `<text x="${x(i)}" y="${H - 5}" text-anchor="${anchor}">${esc(labels ? labels[i] : lines.tick(dates[i], long))}</text>`;
  }
  if (bars) {
    const w = Math.max(2, Math.min(28, band - 2));
    series[0].values.forEach((v, i) => {
      const top = y(Math.max(v, 0)), h = Math.abs(y(v) - y(0));
      svg += `<rect x="${x(i) - w / 2}" y="${top}" width="${w}" height="${Math.max(h, 1)}" rx="${Math.min(3, w / 3)}" fill="${v >= 0 ? series[0].color : series[0].negative}"/>`;
    });
  } else if (stacked) {
    series.forEach((s, k) => {
      const { base, top } = stacks[k];
      const d = path(top) + base.map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).reverse().join("") + "Z";
      svg += `<path d="${d}" fill="${esc(s.color)}" stroke="var(--card-background-color,#fff)" stroke-width="1.5"/>`;
    });
  } else {
    for (const s of series) {
      const first = s.values.findIndex((v) => v != null);
      if (s.area && first >= 0) {
        let last = s.values.length - 1; while (s.values[last] == null) last--;
        const floor = y(Math.min(Math.max(0, lo), hi));
        svg += `<path d="${path(s.values)}L${x(last)},${floor}L${x(first)},${floor}Z" fill="${esc(s.color)}" opacity=".12"/>`;
      }
      svg += `<path d="${path(s.values)}" fill="none" stroke="${esc(s.color)}" stroke-width="2" stroke-linejoin="round" ${s.dashed ? 'stroke-dasharray="5 4"' : ""}/>`;
      if (dates.length === 1 && first === 0) svg += `<circle cx="${x(0)}" cy="${y(s.values[0])}" r="4" fill="${esc(s.color)}"/>`;
    }
  }
  for (const m of markers) {
    const cx = x(m.i), cy = y(m.value);
    const shape = m.type === "buy" ? `M${cx},${cy - 6}l6,10h-12Z` : `M${cx},${cy + 6}l6,-10h-12Z`;
    svg += `<path class="marker" d="${shape}" fill="${m.type === "buy" ? "#0aac23" : "#dc3c3d"}"/>`;
  }
  svg += `<line class="cross" y1="${T}" y2="${H - B}" x1="0" x2="0" visibility="hidden"/>`;
  host.innerHTML = `${legend(series)}<div class="plot"><svg width="${W}" height="${H}" role="img">${svg}</svg><div class="tip" hidden></div></div>`;

  const el = host.querySelector("svg"), tip = host.querySelector(".tip"), cross = host.querySelector(".cross");
  const move = (e) => {
    const px = e.clientX - el.getBoundingClientRect().left;
    let i = 0, best = Infinity;
    for (let k = 0; k < dates.length; k++) { const d = Math.abs(x(k) - px); if (d < best) { best = d; i = k; } }
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
    const rows = series.filter((s) => s.values[i] != null).map((s) =>
      `<div><i style="background:${esc(s.color)}"></i><b>${esc(fmt(s.values[i]))}</b> <span>${esc(s.name)}</span></div>`);
    const trades = markers.filter((m) => m.i === i).map((m) => `<div>${esc(m.label)}</div>`);
    tip.innerHTML = `<small>${esc(labels ? labels[i] : lines.date(dates[i]))}</small>${rows.join("")}${trades.join("")}`;
    tip.hidden = false;
    tip.style.left = `${x(i) > W / 2 ? Math.max(0, x(i) - tip.offsetWidth - 10) : x(i) + 10}px`;
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerdown", move);
  el.addEventListener("pointerleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
}

function donut(host, slices, fmt, height) {
  let items = slices.filter((s) => s.value > 0).sort((a, b) => b.value - a.value);
  if (items.length > 8) items = [...items.slice(0, 7), { name: "Other", color: OTHER, value: items.slice(7).reduce((a, s) => a + s.value, 0) }];
  const total = items.reduce((a, s) => a + s.value, 0);
  if (!total) { host.innerHTML = `<div class="empty">No holdings yet.</div>`; return; }
  const size = Math.min(height, 220), r = size / 2 - 14, C = 2 * Math.PI * r;
  let offset = 0;
  const arcs = items.map((s) => {
    const len = (s.value / total) * C, gap = items.length > 1 ? 2 : 0;
    const arc = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${esc(s.color)}" stroke-width="24"
      stroke-dasharray="${Math.max(len - gap, 0.5)} ${C}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${size / 2} ${size / 2})">
      <title>${esc(s.name)}: ${esc(fmt.money(s.value))} (${esc(fmt.plain(s.value / total * 100))})</title></circle>`;
    offset += len; return arc;
  }).join("");
  host.innerHTML = `<div class="donut"><svg width="${size}" height="${size}">${arcs}
    <text class="center" x="50%" y="52%" text-anchor="middle">${esc(fmt.money(total))}</text></svg>
    <table>${items.map((s) => `<tr><td><i style="background:${esc(s.color)}"></i>${esc(s.name)}</td>
      <td class="num">${esc(fmt.plain(s.value / total * 100))}</td><td class="num">${esc(fmt.money(s.value))}</td>
      ${s.target != null ? `<td class="num muted">target ${esc(fmt.plain(s.target))}</td>` : ""}</tr>`).join("")}</table></div>`;
}

/* Draw one chart. ctx: {data, hist, fmt, dark, prefs} */
function drawChart(host, type, ctx) {
  const { data, hist, fmt, dark, prefs } = ctx;
  const items = data.holdings.filter((h) => !prefs.hidden.includes(h.id));
  const height = Number(prefs.height) || 260;
  if (type === "allocation") {
    donut(host, items.map((h) => ({ name: h.symbol, value: h.value, color: colorOf(h, dark), target: h.target_pct })), fmt, height);
    return;
  }
  if (!hist) { host.innerHTML = `<div class="empty">Loading…</div>`; return; }
  const [c1, c2] = PALETTE[dark ? "dark" : "light"];
  const base = { dates: hist.dates, height, lines: fmt, fmt: fmt.money, axisFmt: fmt.axisMoney };
  // Portfolio charts start at the first day on which something was held.
  let from = hist.total.value.findIndex((v, i) => v > 0 || hist.total.invested[i] > 0 || hist.total.gain[i] !== 0);
  from = from < 0 ? hist.dates.length : from;
  const cut = (a) => a.slice(from);
  const held = { ...base, dates: cut(hist.dates) };
  const percent = { fmt: fmt.pct, axisFmt: (v) => fmt.plain(v) };

  if (type === "value") {
    xyChart(host, { ...held, series: [
      { name: "Value", color: c1, values: cut(hist.total.value), area: prefs.area },
      { name: "Invested", color: c2, values: cut(hist.total.invested), dashed: true }] });
  } else if (type === "gain") {
    xyChart(host, { ...held, zero: true, series: [{ name: "Profit / loss", color: c1, values: cut(hist.total.gain), area: prefs.area }] });
  } else if (type === "performance") {
    xyChart(host, { ...held, ...percent, zero: true, series: [{ name: "Time-weighted return", color: c1, values: cut(hist.total.twr), area: prefs.area }] });
  } else if (type === "drawdown") {
    let peak = 1;
    const values = cut(hist.total.twr).map((v) => { const i = 1 + v / 100; peak = Math.max(peak, i); return (i / peak - 1) * 100; });
    xyChart(host, { ...held, ...percent, zero: true, series: [{ name: "Below previous peak", color: c1, values, area: true }] });
  } else if (type === "monthly") {
    const months = [], values = []; let previous = 1;
    for (let i = from; i < hist.dates.length; i++) {
      const month = hist.dates[i].slice(0, 7);
      if (i + 1 < hist.dates.length && hist.dates[i + 1].slice(0, 7) === month) continue;
      const index = 1 + hist.total.twr[i] / 100;
      months.push(month + "-01"); values.push((index / previous - 1) * 100); previous = index;
    }
    xyChart(host, { ...base, ...percent, dates: months, bars: true,
      labels: months.map((m) => new Date(m + "T12:00:00").toLocaleDateString(undefined, { month: "short", year: "2-digit" })),
      series: [{ name: "Return", color: "#257de0", negative: "#ec4647", values }] });
  } else if (type === "stacked") {
    xyChart(host, { ...held, stacked: true, series: items.filter((h) => hist.instruments[h.id]).map((h) =>
      ({ name: h.symbol, color: colorOf(h, dark), values: cut(hist.instruments[h.id].value) })) });
  } else if (type === "compare") {
    xyChart(host, { ...base, ...percent, zero: true, series: items.filter((h) => hist.instruments[h.id]).map((h) => {
      const prices = hist.instruments[h.id].price, start = prices.find((p) => p != null);
      return { name: h.symbol, color: colorOf(h, dark), values: prices.map((p) => p == null ? null : (p / start - 1) * 100) };
    }) });
  } else if (type === "price") {
    const h = items.find((i) => i.id === prefs.priceEtf || i.symbol === prefs.priceEtf) || items[0];
    if (!h || !hist.instruments[h.id]) { host.innerHTML = `<div class="empty">No ETF selected.</div>`; return; }
    const prices = hist.instruments[h.id].price;
    const markers = data.transactions.filter((t) => t.instrument_id === h.id && t.type !== "dividend" && t.date >= hist.dates[0]).map((t) => {
      const i = hist.dates.findIndex((d) => d >= t.date);
      return i < 0 || prices[i] == null ? null : { i, value: prices[i], type: t.type,
        label: `${t.type === "buy" ? "▲ Bought" : "▼ Sold"} ${fmt.qty(t.quantity)} @ ${fmt.price(t.price, h.currency)}` };
    }).filter(Boolean);
    xyChart(host, { ...base, markers, fmt: (v) => fmt.price(v, h.currency), axisFmt: (v) => String(v),
      series: [{ name: `${h.symbol} (${h.currency})`, color: colorOf(h, dark), values: prices, area: prefs.area }] });
  }
}

const STYLE = `
  :host { display:block; color:var(--primary-text-color); font-family:var(--ha-font-family-body, system-ui, sans-serif); }
  * { box-sizing:border-box; }
  .card { background:var(--card-background-color,#fff); border:1px solid var(--divider-color,#ddd); border-radius:var(--ha-card-border-radius,12px); padding:16px; min-width:0; }
  h3 { margin:0 0 10px; font-size:15px; font-weight:600; }
  svg { display:block; max-width:100%; touch-action:pan-y; }
  svg text { fill:var(--secondary-text-color,#666); font-size:11px; font-variant-numeric:tabular-nums; }
  svg text.center { fill:var(--primary-text-color); font-size:15px; font-weight:600; }
  .grid { stroke:var(--divider-color,#e7e7e7); } .base,.cross { stroke:var(--secondary-text-color,#999); }
  .marker { stroke:var(--card-background-color,#fff); stroke-width:2; }
  .plot { position:relative; }
  .tip { position:absolute; top:4px; pointer-events:none; background:var(--card-background-color,#fff); border:1px solid var(--divider-color,#ddd); border-radius:8px; padding:6px 10px; font-size:12px; white-space:nowrap; box-shadow:0 2px 10px #0003; z-index:2; }
  .tip span, .muted, small { color:var(--secondary-text-color,#666); }
  i { display:inline-block; width:10px; height:10px; border-radius:3px; margin-right:6px; }
  .legend { display:flex; flex-wrap:wrap; gap:4px 14px; font-size:12px; margin-bottom:6px; }
  .donut { display:flex; flex-wrap:wrap; align-items:center; gap:16px; justify-content:center; }
  table { border-collapse:collapse; font-size:13px; }
  td,th { padding:7px 8px; text-align:left; border-bottom:1px solid var(--divider-color,#eee); white-space:nowrap; }
  th { font-weight:500; color:var(--secondary-text-color,#666); }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .empty { padding:32px 8px; text-align:center; color:var(--secondary-text-color,#666); }
`;

/* ------------------------------------------------------------ panel */

class EtfTrackerPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.tab = "overview";
    this.prefs = { ...DEFAULT_PREFS };
    this.data = null; this.hist = null; this.token = 0;
  }

  set hass(hass) {
    const first = !this._hass, dark = !!hass.themes?.darkMode, changed = this._hass && dark !== this.dark;
    this._hass = hass; this.dark = dark;
    if (first && this.isConnected) this.start();
    else if (changed && this.data) this.render();
    const menu = this.shadowRoot.querySelector(".menu");
    if (menu) menu.hidden = !this._narrow;
  }
  set narrow(v) { this._narrow = v; const m = this.shadowRoot.querySelector(".menu"); if (m) m.hidden = !v; }
  set panel(_) {}
  set route(_) {}

  connectedCallback() {
    this.width = 0;
    this.observer = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (this.width && w !== this.width && this.data) this.drawAll();
      this.width = w;
    });
    this.observer.observe(this);
    if (this._hass) this.start();
  }

  disconnectedCallback() {
    this.observer?.disconnect();
    this.unsubscribe?.then((u) => u()).catch(() => {});
    this.unsubscribe = null;
  }

  ws(type, extra = {}) { return this._hass.connection.sendMessagePromise({ type: `etf_tracker/${type}`, ...extra }); }
  get admin() { return !!this._hass.user?.is_admin; }

  async start() {
    if (!this.shadowRoot.firstChild) this.skeleton();
    try {
      const saved = await this._hass.connection.sendMessagePromise({ type: "frontend/get_user_data", key: "etf_tracker" });
      if (saved?.value) this.prefs = { ...DEFAULT_PREFS, ...saved.value };
    } catch (e) { /* defaults are fine */ }
    if (!this.unsubscribe) {
      this.unsubscribe = this._hass.connection.subscribeMessage(() => this.load(), { type: "etf_tracker/subscribe" });
      this.unsubscribe.catch((e) => this.toast(e.message));
    }
    await this.load();
  }

  savePrefs() {
    this._hass.connection.sendMessagePromise({ type: "frontend/set_user_data", key: "etf_tracker", value: this.prefs }).catch(() => {});
  }

  async load() {
    const token = ++this.token;
    try {
      const data = await this.ws("get");
      const hist = await this.ws("history", { range: this.prefs.range, ...this.filter(data) });
      if (token !== this.token) return;
      this.data = data;
      this.hist = hist;
      this.render();
    } catch (e) { this.toast(e.message || "Loading failed"); }
  }

  filter(data) {
    if (!this.prefs.hidden.length) return {};
    const ids = data.holdings.filter((h) => !this.prefs.hidden.includes(h.id)).map((h) => h.id);
    return { ids: ids.length ? ids : ["none"] };
  }

  skeleton() {
    this.shadowRoot.innerHTML = `<style>${STYLE}
      :host { background:var(--primary-background-color,#fafafa); min-height:100vh; }
      header { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:8px 16px; background:var(--app-header-background-color,var(--primary-color,#03a9f4)); color:var(--app-header-text-color,#fff); }
      header h1 { font-size:20px; font-weight:400; margin:0 16px 0 0; }
      header button { background:none; border:0; color:inherit; font:inherit; padding:8px 10px; cursor:pointer; opacity:.75; border-bottom:2px solid transparent; }
      header button.on { opacity:1; border-bottom-color:currentColor; }
      main { padding:16px; max-width:1300px; margin:0 auto; display:grid; gap:16px; grid-template-columns:minmax(0,1fr); }
      .bar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      button.b, select, input { font:inherit; font-size:13px; color:var(--primary-text-color); background:var(--card-background-color,#fff); border:1px solid var(--divider-color,#ccc); border-radius:8px; padding:7px 12px; }
      button.b { cursor:pointer; } button.b.on, button.b.primary { background:var(--primary-color,#03a9f4); border-color:var(--primary-color,#03a9f4); color:var(--text-primary-color,#fff); }
      button.b.danger { color:var(--error-color,#db4437); } button.b.small { padding:3px 8px; }
      .stats { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); }
      .stats b { display:block; font-size:22px; font-weight:600; margin:4px 0 2px; }
      .up { color:var(--success-color,#006c10); } .down { color:var(--error-color,#c62828); }
      .charts { display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr)); }
      .scroll { overflow-x:auto; } .scroll table { width:100%; }
      .warn { border-color:var(--warning-color,#ffa600); }
      dialog { color:var(--primary-text-color); background:var(--card-background-color,#fff); border:1px solid var(--divider-color,#ccc); border-radius:14px; padding:20px; width:min(520px,94vw); }
      dialog::backdrop { background:#0007; }
      form { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
      label { display:grid; gap:4px; font-size:12px; color:var(--secondary-text-color,#666); }
      .full { grid-column:1/-1; }
      input[type=checkbox] { width:auto; } label.check { display:flex; align-items:center; gap:8px; font-size:14px; color:var(--primary-text-color); }
      .error { color:var(--error-color,#c62828); font-size:13px; }
      .results button { display:block; width:100%; text-align:left; margin-top:6px; }
      .toast { position:fixed; bottom:20px; left:50%; transform:translateX(-50%); background:#323232; color:#fff; padding:10px 16px; border-radius:8px; z-index:10; }
    </style>
    <header><button class="menu" data-act="menu" aria-label="Menu" ${this._narrow ? "" : "hidden"}>☰</button><h1>ETF Tracker</h1>
      ${["overview","charts","etfs","transactions"].map((t) => `<button data-tab="${t}">${{ overview: "Overview", charts: "Charts", etfs: "My ETFs", transactions: "Transactions" }[t]}</button>`).join("")}
    </header><main><div class="empty">Loading…</div></main><dialog></dialog>`;
    this.shadowRoot.addEventListener("click", (e) => this.onClick(e));
    this.shadowRoot.addEventListener("change", (e) => this.onChange(e));
  }

  toast(text) {
    const el = document.createElement("div");
    el.className = "toast"; el.textContent = text;
    this.shadowRoot.appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  render() {
    const d = this.data, root = this.shadowRoot, main = root.querySelector("main");
    this.fmt = formats(this._hass, d.base_currency, this.prefs.hideValues);
    root.querySelectorAll("header [data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === this.tab));
    const errors = Object.entries(d.errors);
    const warn = errors.length ? `<div class="card warn">⚠ Some prices could not be updated, older data is shown: ${errors.map(([s, m]) => `<b>${esc(s)}</b> (${esc(m)})`).join(", ")}</div>` : "";
    if (!d.holdings.length) {
      main.innerHTML = `${warn}<div class="card empty"><h3>No ETFs yet</h3><p>Add your first ETF, then record what you bought.</p>
        ${this.admin ? `<button class="b primary" data-act="add-etf">Add ETF</button> <button class="b" data-act="import">Import CSV</button>` : "Ask an administrator to add ETFs."}</div>`;
      return;
    }
    main.innerHTML = warn + this[`view_${this.tab}`]();
    this.drawAll();
  }

  toolbar() {
    return `<div class="bar">${RANGES.map((r) => `<button class="b ${r === this.prefs.range ? "on" : ""}" data-range="${r}">${r}</button>`).join("")}
      <span style="flex:1"></span>
      <button class="b" data-act="privacy">${this.prefs.hideValues ? "Show amounts" : "Hide amounts"}</button>
      <button class="b" data-act="customize">Customize</button></div>`;
  }

  stats() {
    const t = this.data.totals, f = this.fmt;
    const tile = (label, value, sub = "", sign = 0) =>
      `<div class="card"><small>${label}</small><b>${esc(value)}</b><span class="${sign > 0 ? "up" : sign < 0 ? "down" : "muted"}">${sign > 0 ? "▲ " : sign < 0 ? "▼ " : ""}${esc(sub)}</span></div>`;
    return `<div class="stats">
      ${tile("Portfolio value", f.money(t.value), `invested ${f.money(t.cost)}`)}
      ${tile("Today", f.money(t.day_change), f.pct(t.day_change_pct), Math.sign(t.day_change))}
      ${tile("Unrealized gain", f.money(t.unrealized), f.pct(t.unrealized_pct), Math.sign(t.unrealized))}
      ${tile("Total return", f.money(t.total_return), f.pct(t.total_return_pct), Math.sign(t.total_return))}
      ${tile("Annual return (XIRR)", f.pct(t.xirr_pct), `dividends ${f.money(t.dividends)}`)}</div>`;
  }

  chartCard(type) {
    const extra = type === "price" ? `<select data-pref="priceEtf">${this.data.holdings.map((h) =>
      `<option value="${esc(h.id)}" ${h.id === this.prefs.priceEtf ? "selected" : ""}>${esc(h.symbol)}</option>`).join("")}</select>` : "";
    return `<div class="card"><div class="bar" style="justify-content:space-between;margin-bottom:8px"><h3 style="margin:0">${CHARTS[type]}</h3>${extra}</div><div data-chart="${type}"></div></div>`;
  }

  view_overview() {
    return `${this.toolbar()}${this.stats()}<div class="charts">${this.prefs.charts.filter((c) => CHARTS[c]).map((c) => this.chartCard(c)).join("")}</div>`;
  }

  view_charts() {
    const type = this.single || "value";
    return `${this.toolbar()}<div class="bar"><select data-single>${Object.entries(CHARTS).map(([k, v]) =>
      `<option value="${k}" ${k === type ? "selected" : ""}>${v}</option>`).join("")}</select>
      <button class="b" data-act="table">${this.table ? "Hide data table" : "Show data table"}</button></div>
      ${this.chartCard(type)}${this.table ? this.dataTable() : ""}`;
  }

  dataTable() {
    const h = this.hist, f = this.fmt;
    if (!h) return "";
    const rows = h.dates.map((d, i) => `<tr><td>${esc(f.date(d))}</td><td class="num">${esc(f.money(h.total.value[i]))}</td><td class="num">${esc(f.money(h.total.invested[i]))}</td><td class="num">${esc(f.money(h.total.gain[i]))}</td><td class="num">${esc(f.pct(h.total.twr[i]))}</td></tr>`).reverse();
    return `<div class="card scroll" style="max-height:420px;overflow:auto"><table><tr><th>Date</th><th class="num">Value</th><th class="num">Invested</th><th class="num">Profit / loss</th><th class="num">Return</th></tr>${rows.join("")}</table></div>`;
  }

  view_etfs() {
    const f = this.fmt;
    const rows = this.data.holdings.map((h) => {
      const cls = (v) => v > 0 ? "up" : v < 0 ? "down" : "";
      return `<tr><td><i style="background:${esc(colorOf(h, this.dark))}"></i><b>${esc(h.symbol)}</b><br><small>${esc(h.name)}</small></td>
        <td class="num">${esc(f.price(h.price, h.currency))}<br><small class="${cls(h.price_change_pct)}">${esc(f.pct(h.price_change_pct))}</small></td>
        <td class="num">${esc(f.qty(h.quantity))}</td>
        <td class="num">${h.fx_missing ? "no FX rate" : esc(f.money(h.value))}<br><small>cost ${esc(f.money(h.cost))}</small></td>
        <td class="num ${cls(h.unrealized)}">${esc(f.money(h.unrealized))}<br><small>${esc(f.pct(h.unrealized_pct))}</small></td>
        <td class="num ${cls(h.total_return)}">${esc(f.money(h.total_return))}<br><small>${esc(f.pct(h.total_return_pct))}</small></td>
        <td class="num">${esc(f.plain(h.weight_pct))}<br><small>${h.target_pct != null ? "target " + esc(f.plain(h.target_pct)) : ""}</small></td>
        <td>${this.admin ? `<button class="b small primary" data-act="add-tx" data-id="${esc(h.id)}">Buy / sell</button> <button class="b small" data-act="edit-etf" data-id="${esc(h.id)}">Edit</button>` : ""}</td></tr>`;
    }).join("");
    return `<div class="bar">${this.admin ? `<button class="b primary" data-act="add-etf">Add ETF</button><button class="b" data-act="refresh">Refresh prices</button>` : ""}</div>
      <div class="card scroll"><table><tr><th>ETF</th><th class="num">Price</th><th class="num">Shares</th><th class="num">Value</th><th class="num">Unrealized</th><th class="num">Total return</th><th class="num">Weight</th><th></th></tr>${rows}</table></div>`;
  }

  view_transactions() {
    const f = this.fmt, by = Object.fromEntries(this.data.holdings.map((h) => [h.id, h]));
    const rows = [...this.data.transactions].sort((a, b) => b.date.localeCompare(a.date)).map((t) => {
      const h = by[t.instrument_id];
      const total = t.type === "dividend" ? t.amount - t.fees : t.quantity * t.price + (t.type === "buy" ? t.fees : -t.fees);
      return `<tr><td>${esc(f.date(t.date))}</td><td>${esc(t.type)}</td><td>${esc(h.symbol)}</td>
        <td class="num">${t.type === "dividend" ? "" : esc(f.qty(t.quantity))}</td>
        <td class="num">${t.type === "dividend" ? "" : esc(f.price(t.price, h.currency))}</td>
        <td class="num">${esc(f.money(t.fees, h.currency))}</td><td class="num">${esc(f.money(total, h.currency))}</td><td>${esc(t.note)}</td>
        <td>${this.admin ? `<button class="b small" data-act="edit-tx" data-id="${esc(t.id)}">Edit</button> <button class="b small danger" data-act="del-tx" data-id="${esc(t.id)}">Delete</button>` : ""}</td></tr>`;
    }).join("");
    return `<div class="bar">${this.admin ? `<button class="b primary" data-act="add-tx">Add transaction</button><button class="b" data-act="import">Import CSV</button>` : ""}<button class="b" data-act="export">Export CSV</button></div>
      <div class="card scroll"><table><tr><th>Date</th><th>Type</th><th>ETF</th><th class="num">Shares</th><th class="num">Price</th><th class="num">Fees</th><th class="num">Total</th><th>Note</th><th></th></tr>${rows}</table>
      ${rows ? "" : `<div class="empty">No transactions yet.</div>`}</div>`;
  }

  drawAll() {
    const ctx = { data: this.data, hist: this.hist, fmt: this.fmt, dark: this.dark, prefs: this.prefs };
    this.shadowRoot.querySelectorAll("[data-chart]").forEach((el) => drawChart(el, el.dataset.chart, ctx));
  }

  /* ---------------- events */

  onClick(e) {
    const t = e.target.closest("button");
    if (!t) return;
    const { tab, range, act, id } = t.dataset;
    if (tab) { this.tab = tab; if (this.data) this.render(); return; }
    if (range) { this.prefs.range = range; this.savePrefs(); this.load(); return; }
    const actions = {
      menu: () => this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true })),
      privacy: () => { this.prefs.hideValues = !this.prefs.hideValues; this.savePrefs(); this.render(); },
      table: () => { this.table = !this.table; this.render(); },
      customize: () => this.customize(),
      "add-etf": () => this.addEtf(),
      "edit-etf": () => this.editEtf(id),
      "add-tx": () => this.editTx(null, id),
      "edit-tx": () => this.editTx(this.data.transactions.find((x) => x.id === id)),
      "del-tx": () => this.confirm("Delete this transaction?", () => this.ws("transaction/delete", { transaction_id: id })),
      refresh: async () => { this.toast("Refreshing…"); try { await this.ws("refresh"); } catch (err) { this.toast(err.message); } },
      import: () => this.importCsv(),
      export: () => this.exportCsv(),
      close: () => this.shadowRoot.querySelector("dialog").close(),
    };
    actions[act]?.();
  }

  onChange(e) {
    if (e.target.matches("[data-single]")) { this.single = e.target.value; this.render(); }
    else if (e.target.dataset.pref) { this.prefs[e.target.dataset.pref] = e.target.value; this.savePrefs(); this.drawAll(); }
  }

  /* ---------------- dialogs */

  dialog(title, body, submit, label = "Save") {
    const dlg = this.shadowRoot.querySelector("dialog");
    dlg.innerHTML = `<h3>${esc(title)}</h3><form>${body}<div class="full error"></div>
      <div class="full bar" style="justify-content:flex-end"><button type="button" class="b" data-act="close">${submit ? "Cancel" : "Close"}</button>
      ${submit ? `<button class="b primary">${esc(label)}</button>` : ""}</div></form>`;
    const form = dlg.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!submit) return;
      const button = form.querySelector(".primary");
      button.disabled = true;
      form.querySelector(".error").textContent = "";
      try { if (await submit(Object.fromEntries(new FormData(form)), form) !== false) dlg.close(); }
      catch (err) { form.querySelector(".error").textContent = err.message || "Failed"; }
      button.disabled = false;
    });
    if (!dlg.open) dlg.showModal();
    return dlg;
  }

  confirm(text, action) {
    this.dialog("Please confirm", `<p class="full">${esc(text)}</p>`, action, "Delete");
  }

  addEtf() {
    const dlg = this.dialog("Add ETF", `<label class="full">Search by name, ticker or ISIN<input name="q" autocomplete="off" required></label>
      <div class="full results"></div>`, async (v) => { await search(v.q); return false; }, "Search");
    const box = dlg.querySelector(".results"), error = () => dlg.querySelector(".error");
    const add = async (symbol, name) => {
      try { await this.ws("instrument/add", { symbol, ...(name ? { name } : {}) }); dlg.close(); this.tab = "etfs"; await this.load(); }
      catch (err) { error().textContent = err.message; }
    };
    const search = async (q) => {
      box.textContent = "Searching…";
      const button = (symbol, name, sub) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "b";
        b.innerHTML = `<b>${esc(symbol)}</b> ${esc(name)} <small>${esc(sub)}</small>`;
        b.addEventListener("click", () => add(symbol, name));
        box.appendChild(b);
      };
      try {
        const found = await this.ws("search", { query: q });
        box.textContent = found.length ? "" : "Nothing found.";
        found.forEach((r) => button(r.symbol, r.name, `${r.exchange} · ${r.type}`));
      } catch (err) { box.textContent = err.message; }
      if (/^[A-Za-z0-9.\-=^]{1,20}$/.test(q)) button(q.toUpperCase(), "", "add this exact symbol");
    };
  }

  editEtf(id) {
    const h = this.data.holdings.find((x) => x.id === id);
    const dlg = this.dialog(`${h.symbol} (${h.currency})`, `
      <label class="full">Name<input name="name" value="${esc(h.name)}" required></label>
      <label>Chart color<input name="color" type="color" value="${esc(colorOf(h, this.dark))}"></label>
      <label>Target weight %<input name="target" type="number" min="0" max="100" step="any" value="${h.target_pct ?? ""}"></label>
      <div class="full"><button type="button" class="b danger" data-remove>Remove this ETF</button></div>`,
      async (v) => {
        const changes = { instrument_id: id, name: v.name, target_pct: v.target === "" ? null : Number(v.target) };
        if (v.color !== colorOf(h, this.dark)) changes.color = v.color;
        await this.ws("instrument/update", changes);
      });
    dlg.querySelector("[data-remove]").addEventListener("click", () =>
      this.confirm(`Remove ${h.symbol} and all its transactions? This cannot be undone.`, () => this.ws("instrument/remove", { instrument_id: id })));
  }

  editTx(tx, instrumentId) {
    const t = tx || { type: "buy", date: today(), instrument_id: instrumentId || this.data.holdings[0].id };
    const num = (name, label, hint = "") => `<label data-field="${name}">${label}<input name="${name}" type="number" min="0" step="any" value="${t[name] || ""}" placeholder="${hint}"></label>`;
    const dlg = this.dialog(tx ? "Edit transaction" : "New transaction", `
      <label>ETF<select name="instrument_id">${this.data.holdings.map((h) => `<option value="${esc(h.id)}" ${h.id === t.instrument_id ? "selected" : ""}>${esc(h.symbol)} (${esc(h.currency)})</option>`).join("")}</select></label>
      <label>Type<select name="type">${["buy","sell","dividend"].map((k) => `<option ${k === t.type ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <label class="full">Date<input name="date" type="date" max="${today()}" value="${esc(t.date)}" required></label>
      ${num("quantity", "Shares")}${num("price", "Price per share")}${num("amount", "Dividend received (net)")}${num("fees", "Fees")}
      ${num("fx_rate", `Exchange rate to ${esc(this.data.base_currency)}`, "automatic")}
      <label class="full">Note<input name="note" maxlength="200" value="${esc(t.note || "")}"></label>
      <small class="full">Price, amount and fees are in the ETF's currency. Enter shares and price as they were on that day; splits are handled automatically.</small>`,
      (v) => this.ws("transaction/save", { transaction: { ...v, ...(tx ? { id: tx.id } : {}) } }));
    const type = dlg.querySelector("[name=type]");
    const toggle = () => {
      const div = type.value === "dividend";
      for (const [f, show] of [["quantity", !div], ["price", !div], ["amount", div]]) dlg.querySelector(`[data-field=${f}]`).hidden = !show;
    };
    type.addEventListener("change", toggle); toggle();
  }

  customize() {
    const order = [...this.prefs.charts.filter((c) => CHARTS[c]), ...Object.keys(CHARTS).filter((c) => !this.prefs.charts.includes(c))];
    const row = (c) => `<div class="bar full" data-row="${c}"><label class="check" style="flex:1"><input type="checkbox" name="chart" value="${c}" ${this.prefs.charts.includes(c) ? "checked" : ""}>${CHARTS[c]}</label>
      <button type="button" class="b small" data-move="-1" aria-label="Move up">↑</button><button type="button" class="b small" data-move="1" aria-label="Move down">↓</button></div>`;
    const dlg = this.dialog("Customize", `<b class="full">Overview charts</b>${order.map(row).join("")}
      <b class="full">ETFs included in charts</b>${this.data.holdings.map((h) => `<label class="check"><input type="checkbox" name="etf" value="${esc(h.id)}" ${this.prefs.hidden.includes(h.id) ? "" : "checked"}>${esc(h.symbol)}</label>`).join("")}
      <label>Chart height<select name="height">${[200,260,340,440].map((v) => `<option ${v == this.prefs.height ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="check"><input type="checkbox" name="area" ${this.prefs.area ? "checked" : ""}>Fill area under lines</label>`,
      async (_, form) => {
        const checked = (n) => [...form.querySelectorAll(`[name=${n}]:checked`)].map((i) => i.value);
        const shown = checked("etf");
        this.prefs.charts = checked("chart");
        this.prefs.hidden = this.data.holdings.map((h) => h.id).filter((i) => !shown.includes(i));
        this.prefs.height = Number(form.elements.height.value);
        this.prefs.area = form.elements.area.checked;
        this.savePrefs();
        await this.load();
      });
    dlg.querySelectorAll("[data-move]").forEach((b) => b.addEventListener("click", () => {
      const r = b.closest("[data-row]"), up = b.dataset.move === "-1";
      const other = up ? r.previousElementSibling : r.nextElementSibling;
      if (other?.dataset.row) up ? other.before(r) : other.after(r);
    }));
  }

  importCsv() {
    this.dialog("Import CSV", `<p class="full">Columns: <code>date,type,symbol,quantity,price,fees,amount,fx_rate,note</code><br>
      Dates as YYYY-MM-DD, symbols as on Yahoo Finance (for example VWCE.DE). Comma or semicolon separated. Importing the same file twice creates duplicates.</p>
      <label class="full">File<input type="file" name="file" accept=".csv,text/csv" required></label>`,
      async (_, form) => {
        const rows = parseCsv(await form.elements.file.files[0].text());
        const { imported } = await this.ws("import", { rows });
        this.toast(`Imported ${imported} transactions`);
      }, "Import");
  }

  exportCsv() {
    const by = Object.fromEntries(this.data.holdings.map((h) => [h.id, h.symbol]));
    const cols = ["date","type","symbol","quantity","price","fees","amount","fx_rate","note"];
    const cell = (v) => {
      let s = String(v ?? "");
      if (/^[=+\-@]/.test(s)) s = "'" + s; // no spreadsheet formulas
      return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [cols.join(","), ...this.data.transactions.map((t) => cols.map((c) => cell(c === "symbol" ? by[t.instrument_id] : t[c])).join(","))];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = "etf-transactions.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

function parseCsv(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const sep = (clean.split("\n")[0].match(/;/g) || []).length ? ";" : ",";
  const rows = [[""]]; let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i], row = rows[rows.length - 1];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') { row[row.length - 1] += c; i++; }
      else if (c === '"') quoted = false;
      else row[row.length - 1] += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) row.push("");
    else if (c === "\n") rows.push([""]);
    else if (c !== "\r") row[row.length - 1] += c;
  }
  const [head, ...body] = rows.filter((r) => r.some((v) => v.trim()));
  const names = head.map((h) => h.trim().toLowerCase());
  const numeric = ["quantity","price","fees","amount","fx_rate"];
  return body.map((r) => Object.fromEntries(names.map((n, i) => {
    let v = (r[i] || "").trim();
    // Semicolon files usually use a decimal comma.
    if (sep === ";" && numeric.includes(n) && v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
    return [n, v];
  })));
}

/* ------------------------------------------------------------ dashboard card */

class EtfTrackerCard extends HTMLElement {
  constructor() { super(); this.attachShadow({ mode: "open" }); }

  static getStubConfig() { return { chart: "value", range: "1Y" }; }
  static getConfigForm() {
    const select = (options) => ({ select: { mode: "dropdown", options } });
    return { schema: [
      { name: "title", selector: { text: {} } },
      { name: "chart", required: true, selector: select(Object.entries(CHARTS).map(([value, label]) => ({ value, label }))) },
      { name: "range", selector: select(RANGES) },
      { name: "symbols", selector: { text: {} } },
      { name: "height", selector: { number: { min: 150, max: 700, mode: "box" } } },
      { name: "hide_values", selector: { boolean: {} } },
    ] };
  }

  setConfig(config) {
    const chart = config.chart || "value";
    if (!CHARTS[chart]) throw new Error(`Unknown chart "${chart}". Use one of: ${Object.keys(CHARTS).join(", ")}`);
    this.config = { range: "1Y", height: 240, ...config, chart };
    this.stamp = null;
    if (this._hass) this.load();
  }
  getCardSize() { return 5; }

  set hass(hass) {
    this._hass = hass;
    const dark = !!hass.themes?.darkMode;
    if (this.isConnected && !this.unsubscribe) this.subscribe();
    if (dark !== this.dark) { this.dark = dark; this.draw(); }
  }
  connectedCallback() {
    this.observer = new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width);
      if (w !== this.width) { this.width = w; this.draw(); }
    });
    this.observer.observe(this);
    if (this._hass) this.subscribe();
  }
  disconnectedCallback() {
    this.observer?.disconnect();
    this.unsubscribe?.then((u) => u()).catch(() => {});
    this.unsubscribe = null;
  }
  subscribe() {
    this.unsubscribe = this._hass.connection.subscribeMessage(() => this.load(), { type: "etf_tracker/subscribe" });
    this.unsubscribe.catch(() => {});
    this.load();
  }

  symbols() {
    const s = this.config.symbols;
    return (Array.isArray(s) ? s : String(s || "").split(",")).map((x) => x.trim().toUpperCase()).filter(Boolean);
  }

  async load() {
    if (!this.config) return;
    const conn = this._hass.connection;
    try {
      const data = await conn.sendMessagePromise({ type: "etf_tracker/get" });
      const wanted = this.symbols();
      const ids = data.holdings.filter((h) => wanted.includes(h.symbol)).map((h) => h.id);
      this.hist = await conn.sendMessagePromise({ type: "etf_tracker/history", range: this.config.range,
        ...(wanted.length ? { ids: ids.length ? ids : ["none"] } : {}) });
      this.data = data; this.error = null;
    } catch (e) { this.error = e.message; }
    this.draw();
  }

  draw() {
    if (!this.config || (!this.data && !this.error)) return;
    const title = this.config.title ?? CHARTS[this.config.chart];
    this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card class="card" style="display:block">${title ? `<h3>${esc(title)}</h3>` : ""}<div></div></ha-card>`;
    const host = this.shadowRoot.querySelector("ha-card > div");
    if (this.error) { host.textContent = this.error; return; }
    const wanted = this.symbols();
    const hidden = wanted.length ? this.data.holdings.filter((h) => !wanted.includes(h.symbol)).map((h) => h.id) : [];
    drawChart(host, this.config.chart, {
      data: this.data, hist: this.hist, dark: this.dark,
      fmt: formats(this._hass, this.data.base_currency, this.config.hide_values),
      prefs: { hidden, height: this.config.height, area: true, priceEtf: wanted[0] },
    });
  }
}

customElements.define("etf-tracker-panel", EtfTrackerPanel);
customElements.define("etf-tracker-card", EtfTrackerCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "etf-tracker-card", name: "ETF Tracker chart", description: "Charts of your ETF portfolio" });
})();
