// Time-series builders for the dashboard charts. Pure reads, no writes.

/**
 * Daily net worth, oldest → today, as [{ day: 'YYYY-MM-DD', cents }].
 * Real snapshot totals are used for any day where EVERY active account has a
 * snapshot; other days are derived by walking today's balances backward
 * through the transaction history (balance at end of day d = balance at end
 * of d+1 minus d+1's transactions). Days before an account's history assume
 * a constant balance — an approximation that fades as snapshots accumulate.
 */
export function netWorthSeries(db) {
  const accounts = db.prepare('SELECT id, balance_cents FROM accounts WHERE is_active = 1 AND in_net_worth = 1').all();
  if (accounts.length === 0) return [];
  const today = new Date().toISOString().slice(0, 10);
  const currentTotal = accounts.reduce((s, a) => s + a.balance_cents, 0);

  // Investment accounts are excluded from the backward walk: an internal
  // trade (sell = +cash, -shares) posts as a transaction without changing
  // the account's value, so their history comes from snapshots only.
  const deltas = new Map(); // day -> sum of that day's transactions
  for (const r of db.prepare(
    `SELECT t.posted_at AS day, SUM(t.amount_cents) AS delta
     FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE a.is_active = 1 AND a.in_net_worth = 1 AND a.type != 'investment'
     GROUP BY t.posted_at`
  ).all()) deltas.set(r.day, r.delta);

  const snapTotals = new Map(); // day -> total, only when all accounts reported
  for (const r of db.prepare(
    `SELECT snapshot_date AS day, COUNT(*) AS n, SUM(s.balance_cents) AS total
     FROM account_snapshots s JOIN accounts a ON a.id = s.account_id
     WHERE a.is_active = 1 AND a.in_net_worth = 1 GROUP BY snapshot_date`
  ).all()) {
    if (r.n === accounts.length) snapTotals.set(r.day, r.total);
  }

  const firstDay = [...deltas.keys(), ...snapTotals.keys()].sort()[0] ?? today;
  const series = [];
  let cents = currentTotal;
  for (let d = new Date(`${today}T00:00:00Z`); ; d.setUTCDate(d.getUTCDate() - 1)) {
    const day = d.toISOString().slice(0, 10);
    // a real snapshot re-anchors the backward walk, so days before it derive
    // from the snapshot rather than continuing the possibly-drifted estimate
    const anchored = snapTotals.get(day) ?? cents;
    series.push({ day, cents: anchored });
    if (day <= firstDay) break;
    cents = anchored - (deltas.get(day) ?? 0);
  }
  return series.reverse();
}

/**
 * Monthly cash flow as [{ month: 'YYYY-MM', inCents, outCents, partial }],
 * oldest first. Transfers between the user's own accounts (opposite amounts,
 * different accounts, posted within 3 days) are paired off and excluded —
 * moving money isn't income or spending.
 */
export function cashFlowByMonth(db) {
  const txns = activeNonTransferTxns(db);
  const months = new Map();
  for (const t of txns) {
    const m = t.posted_at.slice(0, 7);
    const e = months.get(m) ?? { month: m, inCents: 0, outCents: 0, partial: false };
    if (t.amount_cents > 0) e.inCents += t.amount_cents;
    else e.outCents -= t.amount_cents;
    months.set(m, e);
  }
  const out = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
  if (out.length) {
    if (!txns[0].posted_at.endsWith('-01')) out[0].partial = true;
    const thisMonth = new Date().toISOString().slice(0, 7);
    const last = out[out.length - 1];
    if (last.month === thisMonth) last.partial = true;
  }
  return out;
}

/** All transactions of active accounts, oldest first, with own-account
 * transfer pairs (opposite amounts, different accounts, within 3 days)
 * removed. Shared by the cash flow chart and the Sankey. */
export function activeNonTransferTxns(db) {
  // investment accounts excluded: internal trades and dividends aren't
  // spendable cash flow and would distort income/spending charts
  const txns = db.prepare(
    `SELECT t.id, t.account_id, t.posted_at, t.amount_cents, t.description, t.category
     FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE a.is_active = 1 AND a.type != 'investment' AND t.amount_cents != 0
     ORDER BY t.posted_at, t.id`
  ).all();
  const transfer = new Set();
  const open = new Map(); // |amount| -> unmatched candidates
  for (const t of txns) {
    const key = Math.abs(t.amount_cents);
    const dayNum = Date.parse(`${t.posted_at}T00:00:00Z`) / 86400_000;
    const list = open.get(key) ?? [];
    const i = list.findIndex((o) =>
      o.accountId !== t.account_id &&
      Math.sign(o.amount) === -Math.sign(t.amount_cents) &&
      dayNum - o.dayNum <= 3);
    if (i >= 0) {
      transfer.add(list.splice(i, 1)[0].id);
      transfer.add(t.id);
    } else {
      list.push({ id: t.id, accountId: t.account_id, amount: t.amount_cents, dayNum });
      open.set(key, list);
    }
  }
  return txns.filter((t) => !transfer.has(t.id));
}

/** Merchant label from a raw bank description: strip processor prefixes,
 * reference digits, and symbols, then title-case the leading words. */
export function merchantLabel(desc) {
  const cleaned = desc
    .toLowerCase()
    .replace(/^(tst|sq|py|pp|paypal|sp|dd|ach)\s*\*\s*/i, '')
    .replace(/x{3,}/g, ' ')          // masked digits ("SUNOCOXXXXXXQPS")
    .replace(/[#*\d]+/g, ' ')
    .replace(/[^a-z&' .-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let words = cleaned.split(' ').filter(Boolean).slice(0, 3);
  // drop a trailing short processor code ("qps", "pos") but keep real words
  const keepShort = new Set(['to', 'from', 'of', 'co', 'inc', 'llc', 'bar', 'gas']);
  if (words.length > 1 && words[words.length - 1].length <= 3 && !keepShort.has(words[words.length - 1])) {
    words = words.slice(0, -1);
  }
  if (words.length === 0) return 'Other';
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * Income sources and spending destinations for the Sankey, grouped by
 * merchant, since `sinceDay` ('YYYY-MM-DD'). Small groups fold into 'Other'.
 * Returns { inflows: [{label, cents}], outflows: [{label, cents}], totalIn, totalOut }.
 */
export function cashFlowBreakdown(db, sinceDay, maxIn = 5, maxOut = 8) {
  const txns = activeNonTransferTxns(db).filter((t) => t.posted_at >= sinceDay);
  const group = (list) => {
    const m = new Map();
    for (const t of list) {
      const label = merchantLabel(t.description);
      m.set(label, (m.get(label) ?? 0) + Math.abs(t.amount_cents));
    }
    return [...m.entries()].map(([label, cents]) => ({ label, cents }))
      .sort((a, b) => b.cents - a.cents);
  };
  const fold = (rows, max) => {
    if (rows.length <= max) return rows;
    const kept = rows.slice(0, max - 1);
    const other = rows.slice(max - 1).reduce((s, r) => s + r.cents, 0);
    return [...kept, { label: 'Other', cents: other }];
  };
  const inflows = fold(group(txns.filter((t) => t.amount_cents > 0)), maxIn);
  const outflows = fold(group(txns.filter((t) => t.amount_cents < 0)), maxOut);
  return {
    inflows, outflows,
    totalIn: inflows.reduce((s, r) => s + r.cents, 0),
    totalOut: outflows.reduce((s, r) => s + r.cents, 0),
  };
}
