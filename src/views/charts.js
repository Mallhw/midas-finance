// Server-rendered SVG charts. Marks follow the house dataviz specs: 2px lines,
// ≤24px columns with 4px rounded data-ends (square at the baseline), hairline
// solid gridlines, text in ink tokens (never the series color). The hover
// layer lives in public/charts.js and reads the data-* attributes.
import { html, raw } from './layout.js';
import { fmtUSD } from '../lib/format.js';

const W = 720, H = 230, PAD = { top: 14, right: 76, bottom: 26, left: 52 };
const PW = W - PAD.left - PAD.right, PH = H - PAD.top - PAD.bottom;

function fmtCompact(cents) {
  const d = cents / 100, a = Math.abs(d);
  const s = a >= 1000 ? `${+(a / 1000).toFixed(a >= 10000 ? 0 : 1)}K` : `${Math.round(a)}`;
  return `${d < 0 ? '−' : ''}$${s}`;
}

function niceTicks(min, max, target = 4) {
  const span = max - min || 1;
  const step0 = span / target, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= target) ?? 10 * mag;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(v);
  return ticks;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym) => MONTH_NAMES[Number(ym.slice(5, 7)) - 1];

/** Single-series line: daily net worth. One series -> no legend; title carries identity. */
export function netWorthChart(series, label = 'Net worth', signColored = false) {
  if (series.length < 2) {
    return html`<p class="muted">${label} history appears after a couple of days of syncs.</p>`;
  }
  const vals = series.map((p) => p.cents);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const padV = Math.max((hi - lo) * 0.12, 1000);
  lo -= padV; hi += padV;
  const x = (i) => PAD.left + (i / (series.length - 1)) * PW;
  const y = (v) => PAD.top + PH - ((v - lo) / (hi - lo)) * PH;

  const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(p.cents).toFixed(1)}`);
  const line = `M${pts.join('L')}`;
  // sign-colored charts shade between the curve and the zero line; plain
  // charts shade down to the plot floor
  const zeroY = Math.min(Math.max(y(0), PAD.top), PAD.top + PH);
  const areaBase = signColored ? zeroY : PAD.top + PH;
  const area = `${line}L${x(series.length - 1).toFixed(1)},${areaBase.toFixed(1)}L${PAD.left},${areaBase.toFixed(1)}Z`;

  const yTicks = niceTicks(lo, hi).map((v) => html`
    <line x1="${PAD.left}" x2="${PAD.left + PW}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid"/>
    <text x="${PAD.left - 8}" y="${(y(v) + 3.5).toFixed(1)}" class="tick" text-anchor="end">${fmtCompact(v)}</text>`);

  // long series: quarterly month labels so they don't collide
  const labelEvery = series.length > 300 ? 3 : 1;
  const xTicks = series.flatMap((p, i) =>
    (p.day.endsWith('-01') && (Number(p.day.slice(5, 7)) - 1) % labelEvery === 0) || i === 0
      ? [html`<text x="${x(i).toFixed(1)}" y="${H - 8}" class="tick" text-anchor="middle">${monthLabel(p.day.slice(0, 7))}</text>`]
      : []);

  const last = series[series.length - 1];
  const endX = x(series.length - 1), endY = y(last.cents);

  return html`
  <div class="chart" data-chart="line" data-label="${label.toLowerCase()}" data-points="${JSON.stringify(series.map((p, i) => ({ d: p.day, v: p.cents, x: +x(i).toFixed(1), y: +y(p.cents).toFixed(1) })))}">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label} by day, ${series[0].day} to ${last.day}, currently ${fmtUSD(last.cents)}">
      ${yTicks}
      ${xTicks}
      ${signColored ? html`
      <defs>
        <clipPath id="clip-above"><rect x="0" y="0" width="${W}" height="${zeroY.toFixed(1)}"/></clipPath>
        <clipPath id="clip-below"><rect x="0" y="${zeroY.toFixed(1)}" width="${W}" height="${(H - zeroY).toFixed(1)}"/></clipPath>
      </defs>
      <path d="${area}" class="sign-area-pos" clip-path="url(#clip-above)"/>
      <path d="${area}" class="sign-area-neg" clip-path="url(#clip-below)"/>
      <path d="${line}" class="nw-line sign-line-pos" clip-path="url(#clip-above)"/>
      <path d="${line}" class="nw-line sign-line-neg" clip-path="url(#clip-below)"/>
      <line x1="${PAD.left}" x2="${PAD.left + PW}" y1="${zeroY.toFixed(1)}" y2="${zeroY.toFixed(1)}" class="baseline"/>` : html`
      <path d="${area}" class="nw-area"/>
      <path d="${line}" class="nw-line"/>`}
      <circle cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="4.5" class="${signColored ? (last.cents < 0 ? 'sign-dot-neg' : 'sign-dot-pos') : 'nw-dot'}"/>
      <text x="${(endX + 9).toFixed(1)}" y="${(endY + 4).toFixed(1)}" class="end-label">${fmtUSD(last.cents)}</text>
      <line class="crosshair" y1="${PAD.top}" y2="${PAD.top + PH}" x1="0" x2="0" hidden/>
      <circle class="crosshair-dot" r="4.5" hidden/>
      <rect class="hit" x="${PAD.left}" y="${PAD.top}" width="${PW}" height="${PH}" fill="transparent"/>
    </svg>
    <div class="tooltip" hidden></div>
  </div>`;
}

/** One net column per month: in minus out, above or below the zero line.
 * The hover tooltip still breaks each month into in / out / net. */
export function cashFlowChart(months) {
  if (months.length === 0) return html`<p class="muted">No transactions yet.</p>`;
  const nets = months.map((m) => m.inCents - m.outCents);
  const maxPos = Math.max(...nets, 0);
  const maxNeg = Math.min(...nets, 0);
  // uniform linear scale with round ticks; head/footroom keeps the tallest
  // bar and its label off the plot edges
  const ticks = niceTicks(maxNeg, maxPos, 5);
  const span = (maxPos - maxNeg) || 1;
  const lo = Math.min(maxNeg, ticks[0] ?? 0) - span * 0.08;
  const hi = Math.max(maxPos, ticks[ticks.length - 1] ?? 0) + span * 0.06;
  const y = (v) => PAD.top + PH - ((v - lo) / (hi - lo)) * PH;
  const zero = y(0);

  // no end-label on this chart, so reclaim the wide right margin
  const PWf = W - PAD.left - 12;
  const band = PWf / months.length;
  const barW = Math.min(40, band * 0.5);
  const r = Math.min(4, barW / 2);
  // rounded at the data end, square at the baseline
  const col = (cx, yEnd, up) => up
    ? `M${(cx - barW / 2).toFixed(1)},${zero.toFixed(1)}V${(yEnd + r).toFixed(1)}q0,-${r} ${r},-${r}h${(barW - 2 * r).toFixed(1)}q${r},0 ${r},${r}V${zero.toFixed(1)}Z`
    : `M${(cx - barW / 2).toFixed(1)},${zero.toFixed(1)}V${(yEnd - r).toFixed(1)}q0,${r} ${r},${r}h${(barW - 2 * r).toFixed(1)}q${r},0 ${r},-${r}V${zero.toFixed(1)}Z`;

  const gridlines = ticks.filter((v) => v !== 0).map((v) => html`
    <line x1="${PAD.left}" x2="${PAD.left + PWf}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid"/>`);
  const tickLabels = ticks.map((v) => html`
    <text x="${PAD.left - 8}" y="${(y(v) + 3.5).toFixed(1)}" class="tick" text-anchor="end">${fmtCompact(v)}</text>`);

  const bars = months.map((m, i) => {
    const net = nets[i];
    const cx = PAD.left + band * (i + 0.5);
    return html`
      <g class="flow-month" data-i="${i}">
        ${net !== 0 ? raw(`<path d="${col(cx, y(net), net > 0)}" class="${net > 0 ? 'flow-in' : 'flow-out'}"/>`) : ''}
      </g>
      <text x="${cx.toFixed(1)}" y="${H - 8}" class="tick" text-anchor="middle">${monthLabel(m.month)}${m.partial ? '*' : ''}</text>`;
  });

  // direct label on the latest month only; the rest live in ticks/tooltip/table
  const lastNet = nets[nets.length - 1];
  const lastCx = PAD.left + band * (months.length - 0.5);
  // clamp inside the plot so a full-height bar's label never collides with
  // the month labels below (the halo keeps it readable over the bar)
  const lastLabelY = lastNet >= 0
    ? Math.max(y(lastNet) - 6, 10)
    : Math.min(y(lastNet) + 14, PAD.top + PH - 4);
  const labels = html`
    <text x="${lastCx.toFixed(1)}" y="${lastLabelY.toFixed(1)}" class="end-label" text-anchor="middle">${fmtCompact(lastNet)}</text>`;

  const hits = months.map((m, i) => html`
    <rect class="hit" data-i="${i}" tabindex="0" role="img"
      aria-label="${monthLabel(m.month)}${m.partial ? ' (partial month)' : ''}: in ${fmtUSD(m.inCents)}, out ${fmtUSD(m.outCents)}, net ${fmtUSD(m.inCents - m.outCents)}"
      x="${(PAD.left + band * i).toFixed(1)}" y="${PAD.top}" width="${band.toFixed(1)}" height="${PH}" fill="transparent"/>`);

  return html`
  <div class="chart" data-chart="flow"
    data-months="${JSON.stringify(months.map((m, i) => ({ m: m.month, i: m.inCents, o: m.outCents, p: m.partial ? 1 : 0, cx: +(PAD.left + band * (i + 0.5)).toFixed(1) })))}">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly cash flow, money in versus money out">
      ${gridlines}
      ${tickLabels}
      ${bars}
      <line x1="${PAD.left}" x2="${PAD.left + PWf}" y1="${zero.toFixed(1)}" y2="${zero.toFixed(1)}" class="baseline"/>
      ${labels}
      ${hits}
    </svg>
    <div class="tooltip" hidden></div>
  </div>`;
}

/**
 * Daily spending columns: one solid rounded-top bar per day (the house
 * column style), day label and amount printed underneath. days: [{label,
 * cents}]; a zero day renders a flat gray marker.
 */
export function dailyBudgetChart(days) {
  if (days.length === 0) return html`<p class="muted">No data.</p>`;
  const W2 = 720, H2 = 216, BOT = 48, TOP2 = 14;
  const band = W2 / days.length;
  const maxV = Math.max(...days.map((d) => d.cents), 1) * 1.08;
  const baseY = H2 - BOT;
  const plotH = baseY - TOP2;
  const BW = 44, R2 = 5;

  const cols = days.map((d, i) => {
    const cx = band * (i + 0.5);
    const x0 = (cx - BW / 2).toFixed(1);
    let mark;
    if (d.cents > 0) {
      const top = baseY - Math.max((d.cents / maxV) * plotH, R2 + 2);
      mark = `<path d="M${x0},${baseY.toFixed(1)}V${(top + R2).toFixed(1)}q0,-${R2} ${R2},-${R2}h${BW - 2 * R2}q${R2},0 ${R2},${R2}V${baseY.toFixed(1)}Z" class="day-col"/>`;
    } else {
      mark = `<rect x="${x0}" y="${(baseY - 3).toFixed(1)}" width="${BW}" height="3" rx="1.5" class="day-col zero"/>`;
    }
    return html`
    <g role="img" aria-label="${d.label}: ${fmtUSD(d.cents)} spent">
      ${raw(mark)}
      <text x="${cx.toFixed(1)}" y="${(baseY + 20).toFixed(1)}" text-anchor="middle" class="daily-label">${d.label}</text>
      <text x="${cx.toFixed(1)}" y="${(baseY + 38).toFixed(1)}" text-anchor="middle" class="daily-amt">${fmtUSD(d.cents)}</text>
    </g>`;
  });

  const hits = days.map((d, i) => html`
    <rect class="hit" data-i="${i}" tabindex="0" role="img"
      aria-label="${d.label}: ${fmtUSD(d.cents)} spent${d.top.length ? ', top: ' + d.top.map((t) => `${t.n} ${fmtUSD(t.c)}`).join(', ') : ''}"
      x="${(band * i).toFixed(1)}" y="0" width="${band.toFixed(1)}" height="${baseY}" fill="transparent"/>`);

  return html`
  <div class="chart chart-daily-budget" data-chart="daily"
    data-days="${JSON.stringify(days.map((d, i) => ({ l: d.label, c: d.cents, cx: +(band * (i + 0.5)).toFixed(1), top: d.top })))}">
    <svg viewBox="0 0 ${W2} ${H2}" role="img" aria-label="Spending per day over the last ${days.length} days">
      <line x1="${(band * 0.12).toFixed(1)}" x2="${(W2 - band * 0.12).toFixed(1)}" y1="${baseY}" y2="${baseY}" class="baseline"/>
      ${cols}
      ${hits}
    </svg>
    <div class="tooltip" hidden></div>
  </div>`;
}

/** Donut segment path: outer arc, radial edge, inner arc back. */
function donutSeg(cx, cy, r0, r1, a0, a1) {
  a1 = Math.min(a1, a0 + 2 * Math.PI - 1e-4); // a full circle still renders
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const px = (r, t) => (cx + r * Math.cos(t)).toFixed(1);
  const py = (r, t) => (cy + r * Math.sin(t)).toFixed(1);
  return `M${px(r1, a0)},${py(r1, a0)}A${r1},${r1} 0 ${large} 1 ${px(r1, a1)},${py(r1, a1)}` +
    `L${px(r0, a1)},${py(r0, a1)}A${r0},${r0} 0 ${large} 0 ${px(r0, a0)},${py(r0, a0)}Z`;
}

/**
 * Donut of spending by category. rows: [{label, cents, slot}] where slot
 * 1..6 picks a categorical hue and 0 is the gray "Other". Legend carries
 * labels and amounts (three palette hues sit under 3:1 on white, so identity
 * never rides on color alone); the caller adds the table view.
 */
export function pieChart(rows) {
  const total = rows.reduce((s, r) => s + r.cents, 0);
  if (total <= 0) return html`<p class="muted">No spending in this window.</p>`;
  const CX = 120, CY = 120, R1 = 100, R0 = 64;
  let a = -Math.PI / 2;
  const segs = rows.map((r) => {
    const frac = r.cents / total;
    const a1 = a + frac * 2 * Math.PI;
    const seg = { ...r, frac, d: donutSeg(CX, CY, R0, R1, a, a1) };
    a = a1;
    return seg;
  });
  return html`
  <div class="pie-wrap">
    <div class="chart" data-chart="pie">
      <svg viewBox="0 0 240 240" role="img" aria-label="Spending by category donut, total ${fmtUSD(total)}">
        ${segs.map((s) => html`
        <path d="${s.d}" class="pie-slice pie-c${s.slot}" tabindex="0" role="img"
          data-label="${s.label}" data-cents="${s.cents}" data-frac="${s.frac.toFixed(3)}"
          aria-label="${s.label}: ${fmtUSD(-s.cents)}, ${Math.round(s.frac * 100)}% of spending"/>`)}
        <text x="${CX}" y="${CY - 2}" text-anchor="middle" class="pie-total">${fmtCompact(-total)}</text>
        <text x="${CX}" y="${CY + 16}" text-anchor="middle" class="tick">spent</text>
      </svg>
      <div class="tooltip" hidden></div>
    </div>
    <div class="pie-legend">
      ${segs.map((s) => html`
      <div class="pie-row">
        <span class="swatch pie-c${s.slot}"></span>
        <span class="pie-label">${s.label}</span>
        <span class="num neg">${fmtUSD(-s.cents)}</span>
        <span class="muted pie-pct">${Math.round(s.frac * 100)}%</span>
      </div>`)}
    </div>
  </div>`;
}

/** Collapsed table view so every charted value is reachable without hovering. */
export function chartTable(caption, headers, rows) {
  return html`
  <details class="chart-data">
    <summary>${caption}</summary>
    <table>
      <thead><tr>${headers.map((h) => html`<th class="${h.num ? 'num' : ''}">${h.label}</th>`)}</tr></thead>
      <tbody>${rows.map((cells) => html`<tr>${cells.map((c, i) => html`<td class="${headers[i].num ? 'num' : ''}">${c}</td>`)}</tr>`)}</tbody>
    </table>
  </details>`;
}

// Monarch-style grouping: leaf categories roll up into spending groups that
// form the sankey's third column. Unlisted categories fall into General.
const SANKEY_GROUPS = [
  ['Savings', ['Investing']], // plus the synthesized 'Saved' leaf when income exceeds spending
  ['Fixed', ['Bills & utilities', 'Subscriptions', 'College', 'Credit card payment']],
  ['Essential', ['Groceries', 'Transport']],
  ['Discretionary', ['Food & drink', 'Entertainment', 'Shopping']],
  ['General', []],
];
/**
 * Four-column sankey after the Monarch cash-flow schema: income sources ->
 * Income -> spending groups -> leaf categories, labeled with percentages of
 * total flow. Closed-form layout; a balancing node keeps both sides equal
 * ('Saved' under Savings when income exceeds spending, 'From savings' as a
 * source when spending exceeds income).
 */
export function sankeyChart(bd) {
  if (bd.totalIn === 0 && bd.totalOut === 0) {
    return html`<p class="muted">No cash movement in this window yet.</p>`;
  }
  const T = Math.max(bd.totalIn, bd.totalOut, 1);
  const sources = [...bd.inflows];
  if (bd.totalOut > bd.totalIn) {
    sources.push({ label: 'From savings', cents: bd.totalOut - bd.totalIn, saved: true });
  }
  const groupOf = (cat) => SANKEY_GROUPS.find(([, cats]) => cats.includes(cat))?.[0] ?? 'General';
  const leavesByGroup = new Map(SANKEY_GROUPS.map(([g]) => [g, []]));
  for (const r of bd.outflows) leavesByGroup.get(groupOf(r.label)).push(r);
  if (bd.totalIn > bd.totalOut) {
    leavesByGroup.get('Savings').push({ label: 'Saved', cents: bd.totalIn - bd.totalOut, saved: true });
  }
  const groups = SANKEY_GROUPS
    .map(([g], i) => {
      const leaves = leavesByGroup.get(g);
      return { label: g, slot: i + 1, leaves, cents: leaves.reduce((s, l) => s + l.cents, 0) };
    })
    .filter((g) => g.cents > 0);
  const flatLeaves = groups.flatMap((g) => g.leaves.map((l) => ({ ...l, slot: g.slot, group: g.label })));

  const SW = 810, NODE_W = 10, GAP = 8, TOP = 30, BOTTOM = 16;
  const nMax = Math.max(sources.length, groups.length, flatLeaves.length);
  const SH = Math.max(300, Math.min(560, TOP + BOTTOM + nMax * 38));
  const usable = SH - TOP - BOTTOM - GAP * (nMax - 1);
  const scale = usable / T;
  const MIN_H = 2.5;
  const hOf = (cents) => Math.max(MIN_H, cents * scale);
  const LX = 150, IX = 350, GX = 500, RX = 650; // column left edges
  const trunc = (s) => (s.length > 18 ? s.slice(0, 17) + '…' : s);
  const pctOf = (cents) => {
    const v = (cents / T) * 100;
    return v < 1 ? '<1%' : `${Math.round(v)}%`;
  };
  function layout(nodes) {
    const contentH = nodes.reduce((s, n) => s + hOf(n.cents), 0) + GAP * (nodes.length - 1);
    let y = TOP + Math.max(0, (SH - TOP - BOTTOM - contentH) / 2);
    return nodes.map((n) => {
      const h = hOf(n.cents);
      const out = { ...n, y, h };
      y += h + GAP;
      return out;
    });
  }
  const L = layout(sources), G = layout(groups), R = layout(flatLeaves);
  const incomeH = Math.max(T * scale, MIN_H);
  const incomeY = TOP + Math.max(0, (SH - TOP - BOTTOM - incomeH) / 2);

  const ribbon = (x0, y0, h0, x1, y1, h1) => {
    const mx = ((x0 + x1) / 2).toFixed(1);
    return `M${x0},${y0.toFixed(1)}C${mx},${y0.toFixed(1)} ${mx},${y1.toFixed(1)} ${x1},${y1.toFixed(1)}` +
      `L${x1},${(y1 + h1).toFixed(1)}C${mx},${(y1 + h1).toFixed(1)} ${mx},${(y0 + h0).toFixed(1)} ${x0},${(y0 + h0).toFixed(1)}Z`;
  };

  // sources -> Income
  let accIn = incomeY;
  const sourceRibbons = L.map((n) => {
    const sliceH = n.cents * scale;
    const d = ribbon(LX + NODE_W, n.y, n.h, IX, accIn, sliceH);
    accIn += sliceH;
    return html`<path d="${d}" class="sankey-flow flow-in-r"
      data-label="${n.label}" data-cents="${n.cents}" data-pct="${pctOf(n.cents)}" data-dir="in" tabindex="0" role="img"
      aria-label="${n.label}: ${fmtUSD(n.cents)} in, ${pctOf(n.cents)}"/>`;
  });
  // Income -> groups (informational; not click-to-inspect targets)
  let accOut = incomeY;
  const groupRibbons = G.map((g) => {
    const sliceH = g.cents * scale;
    const d = ribbon(IX + NODE_W, accOut, sliceH, GX, g.y, g.h);
    accOut += sliceH;
    return html`<path d="${d}" class="sankey-flow sankey-g${g.slot}" data-skip="1"
      data-label="${g.label}" data-cents="${g.cents}" data-pct="${pctOf(g.cents)}" data-dir="out" tabindex="0" role="img"
      aria-label="${g.label}: ${fmtUSD(g.cents)}, ${pctOf(g.cents)} of flow"/>`;
  });
  // groups -> leaves
  const gAcc = new Map(G.map((g) => [g.label, g.y]));
  const leafRibbons = R.map((n) => {
    const a = gAcc.get(n.group);
    const sliceH = n.cents * scale;
    const d = ribbon(GX + NODE_W, a, sliceH, RX, n.y, n.h);
    gAcc.set(n.group, a + sliceH);
    return html`<path d="${d}" class="sankey-flow sankey-g${n.slot}"
      data-label="${n.label}" data-cents="${n.cents}" data-pct="${pctOf(n.cents)}" data-dir="${n.saved ? 'saved' : 'out'}" tabindex="0" role="img"
      aria-label="${n.label}: ${fmtUSD(n.cents)} ${n.saved ? 'kept' : 'out'}, ${pctOf(n.cents)}"/>`;
  });

  const nodeRects = [
    ...L.map((n) => html`<rect x="${LX}" y="${n.y.toFixed(1)}" width="${NODE_W}" height="${n.h.toFixed(1)}" rx="2" class="sankey-node node-in"/>`),
    html`<rect x="${IX}" y="${incomeY.toFixed(1)}" width="${NODE_W}" height="${incomeH.toFixed(1)}" rx="2" class="sankey-node node-center"/>`,
    ...G.map((g) => html`<rect x="${GX}" y="${g.y.toFixed(1)}" width="${NODE_W}" height="${g.h.toFixed(1)}" rx="2" class="sankey-node sankey-g${g.slot}"/>`),
    ...R.map((n) => html`<rect x="${RX}" y="${n.y.toFixed(1)}" width="${NODE_W}" height="${n.h.toFixed(1)}" rx="2" class="sankey-node sankey-g${n.slot}"/>`),
  ];

  const labels = [
    ...L.map((n) => html`
      <text x="${LX - 8}" y="${(n.y + n.h / 2 + 3.5).toFixed(1)}" text-anchor="end" class="sankey-label">
        ${trunc(n.label)} <tspan class="sankey-amt">${pctOf(n.cents)}</tspan>
      </text>`),
    html`<text x="${IX + NODE_W / 2}" y="${(incomeY - 8).toFixed(1)}" text-anchor="middle" class="sankey-label">
      Income <tspan class="sankey-amt">${fmtCompact(T)}</tspan></text>`,
    ...G.map((g) => html`
      <text x="${GX + NODE_W / 2}" y="${(g.y - 5).toFixed(1)}" text-anchor="middle" class="sankey-label">
        ${g.label} <tspan class="sankey-amt">${pctOf(g.cents)}</tspan>
      </text>`),
    ...R.map((n) => html`
      <text x="${RX + NODE_W + 8}" y="${(n.y + n.h / 2 + 3.5).toFixed(1)}" class="sankey-label">
        ${trunc(n.label)} <tspan class="sankey-amt">${pctOf(n.cents)}</tspan>
      </text>`),
  ];

  return html`
  <div class="chart" data-chart="sankey">
    <svg viewBox="0 0 ${SW} ${SH}" role="img" aria-label="Cash flow Sankey: income sources through groups to categories">
      ${sourceRibbons}
      ${groupRibbons}
      ${leafRibbons}
      ${nodeRects}
      ${labels}
    </svg>
    <div class="tooltip" hidden></div>
  </div>`;
}
