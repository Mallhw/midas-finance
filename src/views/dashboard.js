import { db } from '../db.js';
import { html, raw } from './layout.js';
import { fmtUSD, fmtDate, fmtMonthDay } from '../lib/format.js';
import { netWorthSeries, cashFlowByMonth, cashFlowBreakdown } from '../lib/series.js';
import { categoryBreakdown, categorySpent, categoryRecentTxns, dailySpending, dailyTopSpends, categorize, CATEGORIES } from '../lib/categorize.js';

const SPEND_DAYS = 5; // today + the previous four
import { COLLEGE, billedTotal, aidTotal, outsideTotal } from '../lib/college.js';
import { HOLDINGS, earningsSeries, earningsSeriesFull } from '../lib/investments.js';
import { fetchQuotes, fetchHistory } from '../lib/quotes.js';
import { netWorthChart, cashFlowChart, dailyBudgetChart, sankeyChart, pieChart, chartTable } from './charts.js';

// Investments and College tabs only appear once their config files exist
// (data/investments.json, data/college.json — see samples/).
const NAV = [
  { href: '/', label: 'Dashboard' },
  { href: '/charts', label: 'Charts' },
  ...(HOLDINGS.length ? [{ href: '/invest', label: 'Investments' }] : []),
  ...(COLLEGE ? [{ href: '/college', label: 'College' }] : []),
];

// Direct visits to an unconfigured tab explain how to turn it on.
const setupCard = (active, title, sample, target) => html`
  <main id="app">
    ${topbar(active)}
    <section class="card group">
      <h2>${title}</h2>
      <p class="muted">This tab is off until you create <code>${target}</code>.
      Copy <code>${sample}</code> there, edit it with your own figures, and
      restart the server — the file is gitignored, so your numbers stay on
      this machine.</p>
    </section>
  </main>`;

const stat = (label, value, cls = '') => html`
  <div class="card stat">
    <p class="muted">${label}</p>
    <p class="stat-value num ${cls}">${value}</p>
  </div>`;

// Shared header: net-worth headline left, page tabs right. The sync button
// only renders on the dashboard because /api/sync swaps in dashboardFragment.
// The tuition owed shrinks as College-category payments post — otherwise a
// tuition payment would hit net worth twice (asset down, liability unchanged).
export function tuitionOwedCents() {
  if (!COLLEGE) return 0;
  return Math.max(0, COLLEGE.netBilledCents * 4 - categorySpent(db, 'College'));
}

// Net worth = assets - liabilities: net-worth accounts plus scholarship money
// receivable, minus the remaining 4-year tuition estimate. Must stay
// consistent with the dashboard groups and the (offset) net worth chart.
export function netWorthParts() {
  const rows = db.prepare(
    'SELECT type, balance_cents, balance_as_of FROM accounts WHERE is_active = 1 AND in_net_worth = 1'
  ).all();
  const sum = (list) => list.reduce((s, a) => s + a.balance_cents, 0);
  const assets = sum(rows.filter((a) => !LIABILITY_TYPES.has(a.type))) + outsideTotal;
  const liabilities = sum(rows.filter((a) => LIABILITY_TYPES.has(a.type))) - tuitionOwedCents();
  const asOf = rows.map((a) => a.balance_as_of).sort().at(-1) ?? null;
  return { assets, liabilities, net: assets + liabilities, asOf };
}

function topbar(active, { sync = false, flash = null } = {}) {
  const { net } = netWorthParts();
  return html`
  <header class="topbar">
    <div class="headline">
      <p class="nw-label">Net worth</p>
      <h1 class="${net < 0 ? 'neg' : ''}">${fmtUSD(net)}</h1>
      ${sync ? html`
      <p class="sync-row">
        <button hx-post="/api/sync" hx-target="#app" hx-swap="outerHTML" hx-indicator="#syncing">
          Sync now
        </button>
        <span id="syncing" class="htmx-indicator muted">syncing…</span>
      </p>
      ${flash ? html`<p class="flash">${flash}</p>` : ''}` : ''}
    </div>
    <nav class="tabs">
      ${NAV.map((t) => html`<a href="${t.href}" class="${t.href === active ? 'active' : ''}">${t.label}</a>`)}
    </nav>
  </header>`;
}

const monthName = (ym) => new Date(`${ym}-15T00:00:00`)
  .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

// Category override dropdown: "" (Auto) clears the override so the rules
// decide again; picking a category stores it on the transaction.
function catSelect(t, view) {
  return html`
  <select class="cat-select" name="category" aria-label="Category"
    hx-post="/api/txns/${t.id}/category" hx-vals='${JSON.stringify({ view })}'
    hx-target="#app" hx-swap="outerHTML">
    <option value="">Auto: ${categorize(t.description)}</option>
    ${CATEGORIES.map((c) => html`<option value="${c}"${t.category === c ? raw(' selected') : ''}>${c}</option>`)}
  </select>`;
}

const txnRow = (t) => html`
  <tr class="${t.pending ? 'pending' : ''}">
    <td class="muted nowrap">${fmtMonthDay(t.posted_at)}</td>
    <td>${t.description}${t.pending ? raw(' <span class="muted">(pending)</span>') : ''}</td>
    <td class="num ${t.amount_cents < 0 ? 'neg' : 'pos'}">${fmtUSD(t.amount_cents)}</td>
  </tr>`;

export async function investFragment() {
  if (!HOLDINGS.length) {
    return setupCard('/invest', 'Investments', 'samples/investments.sample.json', 'data/investments.json');
  }
  let quotes = null;
  try {
    quotes = await fetchQuotes(HOLDINGS.map((h) => h.symbol));
  } catch { /* degrade to basis-only display */ }
  const rows = HOLDINGS.map((h) => {
    const q = quotes?.[h.symbol];
    const value = q ? h.qty * q.priceCents : null;
    const dayCh = q ? h.qty * (q.priceCents - q.prevCloseCents) : null;
    const gain = value != null ? value - h.costBasisCents : null;
    return { ...h, q, value, dayCh, gain };
  });
  const allQuoted = rows.every((r) => r.value != null);
  const totBasis = HOLDINGS.reduce((s, h) => s + h.costBasisCents, 0);
  const totGain = allQuoted ? rows.reduce((s, r) => s + r.gain, 0) : null;
  const totDay = allQuoted ? rows.reduce((s, r) => s + r.dayCh, 0) : null;
  let series;
  try {
    series = await earningsSeriesFull(db, fetchHistory);
  } catch {
    series = earningsSeries(db); // history source down: snapshot-only
  }
  const cls = (v) => (v < 0 ? 'neg' : 'pos');
  const money = (v) => (v == null ? '—' : fmtUSD(v));
  return html`
  <main id="app">
    ${topbar('/invest')}
    <section class="stats">
      ${stat('Earnings, all holdings', money(totGain), totGain != null ? cls(totGain) : '')}
      ${stat('Today', money(totDay), totDay != null ? cls(totDay) : '')}
      ${stat('Return on cost', totGain != null ? `${((totGain / totBasis) * 100).toFixed(1)}%` : '—', totGain != null ? cls(totGain) : '')}
    </section>
    <div class="cols">
      <section class="card chart-card">
        <h2>Earnings over time</h2>
        <p class="muted chart-sub">market performance only — contributions never count as earnings · pre-tracking history reconstructed from market data</p>
        ${netWorthChart(series, 'Earnings', true)}
      </section>
      <section class="recent">
        <h2>Holdings</h2>
        <table>
          <thead><tr><th>Position</th><th class="num">Price</th><th class="num">Day</th><th class="num">Gain</th><th class="num">Value</th></tr></thead>
          <tbody>
            ${rows.map((r) => html`
            <tr>
              <td>${r.symbol} <span class="muted">${r.qty} sh · ${r.account}</span></td>
              <td class="num">${r.q ? fmtUSD(r.q.priceCents) : '—'}</td>
              <td class="num ${r.dayCh != null ? cls(r.dayCh) : ''}">${money(r.dayCh)}</td>
              <td class="num ${r.gain != null ? cls(r.gain) : ''}">${money(r.gain)}</td>
              <td class="num">${money(r.value)}</td>
            </tr>`)}
          </tbody>
        </table>
        ${quotes ? html`<p class="muted">Quotes delayed (Yahoo Finance) · gain is vs cost basis, unrealized</p>`
                 : html`<p class="muted">Quotes unavailable right now — showing positions only. Cost basis total: ${fmtUSD(totBasis)}.</p>`}
      </section>
    </div>
  </main>`;
}

export function collegeFragment() {
  if (!COLLEGE) {
    return setupCard('/college', 'College', 'samples/college.sample.json', 'data/college.json');
  }
  const plan529 = db.prepare(
    `SELECT a.balance_cents FROM accounts a JOIN institutions i ON i.id = a.institution_id
     WHERE a.is_active = 1 AND i.name LIKE '%529%'`
  ).get();
  const cents529 = plan529?.balance_cents ?? 0;
  const resources = cents529 + outsideTotal;
  const perQuarter = Math.round(resources / COLLEGE.totalQuarters);
  const avgQuarterBill = Math.round(COLLEGE.netBilledCents / COLLEGE.quarters.length);
  // 4-year cost net of college resources and College-category spending so far
  const collegePaid = categorySpent(db, 'College');
  const remaining4yr = COLLEGE.netBilledCents * 4 - resources - collegePaid;
  const row = (label, cents, cls = '') => html`
    <div class="group-row">
      <span class="group-name">${label}</span>
      <span class="num ${cls}">${fmtUSD(cents)}</span>
    </div>`;
  return html`
  <main id="app">
    ${topbar('/college')}
    <section class="stats">
      ${stat('Billed expense / quarter', fmtUSD(avgQuarterBill), 'neg')}
      ${stat('College fund / quarter', fmtUSD(perQuarter), 'pos')}
      ${stat('4-year cost after resources', fmtUSD(remaining4yr), remaining4yr > 0 ? 'neg' : 'pos')}
    </section>
    <div class="groups">
      <section class="card group">
        <header class="group-head">
          <h2>${COLLEGE.school ?? 'College'} billing ${COLLEGE.year} <span class="muted">from the aid letter</span></h2>
          <span class="group-total num neg">${fmtUSD(COLLEGE.netBilledCents)}</span>
        </header>
        ${row('Billed expenses', billedTotal)}
        ${row('Scholarships and grants', -aidTotal, 'pos')}
        <details class="chart-data">
          <summary>Full breakdown</summary>
          <table>
            <tbody>
              ${COLLEGE.billed.map(([l, c]) => html`<tr><td>${l}</td><td class="num">${fmtUSD(c)}</td></tr>`)}
              ${COLLEGE.aid.map(([l, c]) => html`<tr><td>${l}</td><td class="num pos">${fmtUSD(-c)}</td></tr>`)}
            </tbody>
          </table>
        </details>
      </section>
      <section class="card group">
        <header class="group-head">
          <h2>College fund <span class="muted">spread over ${COLLEGE.totalQuarters} quarters</span></h2>
          <span class="group-total num pos">${fmtUSD(resources)}</span>
        </header>
        ${row('529 plan', cents529, 'pos')}
        ${COLLEGE.outsideScholarships.map(([l, c]) => row(l, c, 'pos'))}
      </section>
    </div>
    <p class="muted college-note">
      The letter expects $${(COLLEGE.studentResponsibilityCents / 100).toLocaleString()} from you
      (summer earnings + work-study) and $${(COLLEGE.familySupportCents / 100).toLocaleString()} from family.
      Many schools reduce institutional scholarship dollar-for-dollar for outside awards
      beyond the student responsibility — report awards to your aid office and check
      its policy. 529 withdrawals are tax-free when they pay qualified expenses
      (tuition, fees, housing and food) in the same year they're billed.
    </p>
  </main>`;
}

// Donut slices in fixed CATEGORIES order so adjacent slices follow the
// validated palette ordering and a category keeps its hue across renders
// (as long as the set of top categories is stable). Top 6 by spend keep a
// hue; the tail folds into gray Other.
function pieData(outflows) {
  const keep = new Set(
    [...outflows].filter((r) => r.label !== 'Other')
      .sort((a, b) => b.cents - a.cents).slice(0, 6).map((r) => r.label)
  );
  const rows = [];
  let other = 0;
  for (const cat of CATEGORIES) {
    const r = outflows.find((o) => o.label === cat);
    if (!r) continue;
    if (keep.has(cat)) rows.push({ label: cat, cents: r.cents, slot: rows.length + 1 });
    else other += r.cents;
  }
  if (other > 0) rows.push({ label: 'Other', cents: other, slot: 0 });
  return rows;
}

// Hidden per-category transaction panels for the sankey's click-to-inspect
// side rail; public/charts.js toggles them by data-cat key.
function catPanels(bd, recent) {
  const entries = [
    ...bd.inflows.map((r) => ['in', r]),
    ...bd.outflows.map((r) => ['out', r]),
  ];
  return entries.map(([dir, r]) => {
    const txns = recent.get(`${dir}:${r.label}`) ?? [];
    return html`
    <div class="cat-txns" data-cat="${dir}:${r.label}" hidden>
      <h3>${r.label} <span class="muted">${dir === 'in' ? 'money in' : 'money out'} · ${fmtUSD(dir === 'in' ? r.cents : -r.cents)}</span></h3>
      ${txns.length === 0 ? html`<p class="muted">No transactions in this window.</p>` : html`
      <table>
        <tbody>
          ${txns.map((t) => html`
          <tr>
            <td class="muted nowrap">${fmtMonthDay(t.posted_at)}</td>
            <td>${t.description} ${catSelect(t, 'charts')}</td>
            <td class="num ${t.amount_cents < 0 ? 'neg' : 'pos'}">${fmtUSD(t.amount_cents)}</td>
          </tr>`)}
        </tbody>
      </table>`}
    </div>`;
  });
}

// Balance-sheet groups for the dashboard. Sign convention holds: liabilities
// are negative, so Assets + Liabilities = what you'd have after settling up.
function balanceGroup(title, list, totalCents) {
  const rowHtml = (a) => html`
    <div class="group-row">
      <span class="group-name">${a.name} <span class="muted">${a.institution}${a.type ? ` · ${a.type}` : ''}</span></span>
      <span class="num ${a.balance_cents < 0 ? 'neg' : ''}">${fmtUSD(a.balance_cents)}</span>
    </div>`;
  const top = list.slice(0, 3);
  const rest = list.slice(3);
  return html`
  <section class="card group">
    <header class="group-head">
      <h2>${title}</h2>
      <span class="group-total num ${totalCents < 0 ? 'neg' : 'pos'}">${fmtUSD(totalCents)}</span>
    </header>
    ${list.length === 0 ? html`<p class="muted">None.</p>` : top.map(rowHtml)}
    ${rest.length ? html`
    <details class="txn-more">
      <summary>Show ${rest.length} more</summary>
      ${rest.map(rowHtml)}
    </details>` : ''}
  </section>`;
}

// Cash in / cash out over the window, grouped by merchant (same grouping and
// transfer exclusion as the Sankey). Expenses render negative in red, income
// positive in green, matching the transaction list's sign convention.
function flowGroup(title, rows, totalCents, negate) {
  const amt = (c) => fmtUSD(negate ? -c : c);
  const cls = negate ? 'neg' : 'pos';
  return html`
  <section class="card group">
    <header class="group-head">
      <h2>${title} <span class="muted">last 30 days</span></h2>
      <span class="group-total num ${cls}">${amt(totalCents)}</span>
    </header>
    ${rows.length === 0 ? html`<p class="muted">Nothing in this window.</p>` : rows.map((r) => html`
    <div class="group-row">
      <span class="group-name">${r.label}</span>
      <span class="num ${cls}">${amt(r.cents)}</span>
    </div>`)}
  </section>`;
}

const LIABILITY_TYPES = new Set(['credit', 'loan']);

export function dashboardFragment(flash = null) {
  const txns = db.prepare(
    `SELECT t.id, t.category, t.posted_at, t.amount_cents, t.description, t.pending, a.name AS account
     FROM transactions t JOIN accounts a ON a.id = t.account_id
     ORDER BY t.posted_at DESC, t.id DESC LIMIT 50`
  ).all();
  const recent = txns.slice(0, 5);
  const more = txns.slice(5);
  const accounts = db.prepare(
    `SELECT a.name, a.type, a.balance_cents, i.name AS institution
     FROM accounts a JOIN institutions i ON i.id = a.institution_id
     WHERE a.is_active = 1 AND a.in_net_worth = 1 ORDER BY a.balance_cents DESC`
  ).all();
  const assets = [
    ...accounts.filter((a) => !LIABILITY_TYPES.has(a.type)),
    ...(COLLEGE?.outsideScholarships ?? []).map(([label, cents]) => (
      { name: label, institution: 'scholarship · receivable', balance_cents: cents })),
  ].sort((a, b) => b.balance_cents - a.balance_cents);
  const liabilities = [
    ...accounts.filter((a) => LIABILITY_TYPES.has(a.type)),
    ...(COLLEGE ? [{ name: `${COLLEGE.school ?? 'College'} tuition`, institution: 'billed balance · aid letter estimate', balance_cents: -tuitionOwedCents() }] : []),
  ].sort((a, b) => a.balance_cents - b.balance_cents);
  const sum = (list) => list.reduce((s, a) => s + a.balance_cents, 0);
  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const bd = categoryBreakdown(db, since);
  // spending per day, oldest to newest, ending with today
  const sinceSpend = new Date(Date.now() - (SPEND_DAYS - 1) * 86400_000).toISOString().slice(0, 10);
  const spentBy = dailySpending(db, sinceSpend);
  const topBy = dailyTopSpends(db, sinceSpend);
  const spendDays = Array.from({ length: SPEND_DAYS }, (_, i) => {
    const d = new Date(Date.now() - (SPEND_DAYS - 1 - i) * 86400_000);
    const day = d.toISOString().slice(0, 10);
    return {
      label: i === SPEND_DAYS - 1 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' }),
      cents: spentBy.get(day) ?? 0,
      top: topBy.get(day) ?? [],
    };
  });
  const spentToday = spendDays[spendDays.length - 1].cents;
  const lastRun = db.prepare(
    `SELECT started_at, status, provider, txns_inserted FROM sync_runs ORDER BY id DESC LIMIT 1`
  ).get();

  return html`
  <main id="app" class="dash">
    ${topbar('/', { sync: true, flash })}

    <div class="cols">
      <div class="col-main">
        <section class="card chart-card">
          <h2>Daily spending <span class="muted">last ${SPEND_DAYS} days</span></h2>
          <p class="daily-avail">${fmtUSD(spentToday)} <span class="muted">today</span></p>
          ${dailyBudgetChart(spendDays)}
        </section>

        <div class="groups">
          ${balanceGroup('Assets', assets, sum(assets))}
          ${balanceGroup('Liabilities', liabilities, sum(liabilities))}
        </div>
      </div>

      <section class="recent">
        <h2>Recent transactions</h2>
        ${recent.length === 0 ? html`<p class="muted">Nothing yet.</p>` : html`
        <table>
          <tbody>${recent.map(txnRow)}</tbody>
        </table>
        ${more.length ? html`
        <details class="txn-more">
          <summary>Show ${more.length} more</summary>
          <table>
            <tbody>${more.map(txnRow)}</tbody>
          </table>
        </details>` : ''}`}

        <div class="card chart-card dash-pie">
          <h2>Spending <span class="muted">last 30 days</span></h2>
          ${pieChart(pieData(bd.outflows))}
        </div>
      </section>
    </div>

    <footer class="muted">
      ${lastRun
        ? html`Last sync: ${lastRun.started_at} UTC · ${lastRun.provider} · ${lastRun.status}`
        : 'Never synced.'}
    </footer>
  </main>`;
}

export function moneyFlowFragment() {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const bd = categoryBreakdown(db, since);
  const cf = cashFlowByMonth(db);
  const net = bd.totalIn - bd.totalOut;
  const rate = bd.totalIn > 0 ? Math.round((net / bd.totalIn) * 100) : null;
  // same assets-minus-liabilities definition as the headline: shift the
  // account-derived series by the scholarship and remaining-tuition constants
  const nwOffset = outsideTotal - tuitionOwedCents();
  const nw = netWorthSeries(db).map((p) => ({ ...p, cents: p.cents + nwOffset }));
  const accounts = db.prepare(
    `SELECT a.id, a.name, a.type, a.balance_cents, a.balance_as_of, a.in_net_worth, i.name AS institution
     FROM accounts a JOIN institutions i ON i.id = a.institution_id
     WHERE a.is_active = 1 ORDER BY i.name, a.name`
  ).all();
  return html`
  <main id="app">
    ${topbar('/charts')}
    <section class="stats">
      ${stat('Income', fmtUSD(bd.totalIn), 'pos')}
      ${stat('Expenses', fmtUSD(-bd.totalOut), 'neg')}
      ${stat('Net income', fmtUSD(net), net < 0 ? 'neg' : 'pos')}
      ${stat('Savings rate', rate === null ? '—' : `${rate}%`, rate !== null && rate < 0 ? 'neg' : 'pos')}
    </section>
    <section class="card chart-card">
      <h2>Money flow</h2>
      <p class="muted chart-sub">last 30 days · by category · transfers between your own accounts excluded · click a category for its transactions</p>
      <div class="sankey-cols">
        ${sankeyChart(bd)}
        <aside class="sankey-side">
          <p class="muted cat-hint">Click a category to see its recent transactions here.</p>
          ${catPanels(bd, categoryRecentTxns(db, since))}
        </aside>
      </div>
      ${bd.inflows.length + bd.outflows.length > 0 ? chartTable('View data',
        [{ label: 'Direction' }, { label: 'Category' }, { label: 'Amount', num: true }],
        [...bd.inflows.map((r) => ['In', r.label, fmtUSD(r.cents)]),
         ...bd.outflows.map((r) => ['Out', r.label, fmtUSD(-r.cents)])]) : ''}
    </section>
    <section class="card chart-card">
      <h2>Cash flow</h2>
      <p class="muted chart-sub">monthly net · transfers between your own accounts excluded</p>
      ${cashFlowChart(cf)}
      ${cf.length ? chartTable('View data',
        [{ label: 'Month' }, { label: 'In', num: true }, { label: 'Out', num: true }, { label: 'Net', num: true }],
        cf.map((m) => [monthName(m.month) + (m.partial ? ' *' : ''), fmtUSD(m.inCents), fmtUSD(-m.outCents), fmtUSD(m.inCents - m.outCents)])) : ''}
    </section>
    <section class="card chart-card">
      <h2>Spending by category</h2>
      <p class="muted chart-sub">last 30 days · transfers between your own accounts excluded</p>
      ${pieChart(pieData(bd.outflows))}
      ${bd.outflows.length ? chartTable('View data',
        [{ label: 'Category' }, { label: 'Amount', num: true }, { label: 'Share', num: true }],
        bd.outflows.map((r) => [r.label, fmtUSD(-r.cents), `${Math.round((r.cents / Math.max(bd.totalOut, 1)) * 100)}%`])) : ''}
    </section>
    <section class="card chart-card">
      <h2>Net worth</h2>
      <p class="muted chart-sub">daily · derived from transaction history until balance snapshots accumulate</p>
      ${netWorthChart(nw)}
      ${nw.length >= 2 ? chartTable('View data', [{ label: 'Date' }, { label: 'Net worth', num: true }],
        nw.map((p) => [fmtDate(p.day), fmtUSD(p.cents)]).reverse()) : ''}
    </section>
    <div class="groups">
      ${flowGroup('Income', bd.inflows, bd.totalIn, false)}
      ${flowGroup('Expenses', bd.outflows, bd.totalOut, true)}
    </div>
    <section class="accounts">
      ${accounts.length === 0
        ? html`<p class="muted empty">No accounts yet. Import a bank CSV:<br>
            <code>npm run import -- --file=export.csv --account="My Checking" --balance=1234.56</code></p>`
        : accounts.map((a) => html`
          <div class="card">
            <div class="muted">${a.institution} · ${a.type}${a.in_net_worth ? '' : ' · not in net worth'}</div>
            <div class="name">${a.name}</div>
            <div class="balance ${a.balance_cents < 0 ? 'neg' : ''}">${fmtUSD(a.balance_cents)}</div>
          </div>`)}
    </section>
  </main>`;
}
