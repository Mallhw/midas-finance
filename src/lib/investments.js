// Optional hand-maintained investment positions, configured by
// data/investments.json — gitignored because it holds your real holdings.
// Brokerage data via SimpleFIN only carries account balances, not positions,
// so update the file on trades. Copy samples/investments.sample.json to
// data/investments.json to enable the Investments tab. Cost basis in integer
// cents, from the brokerage's cost basis display; `since` = purchase date,
// used to reconstruct pre-tracking earnings from market history.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function load() {
  try {
    return JSON.parse(readFileSync(join(root, 'data', 'investments.json'), 'utf8'));
  } catch {
    return { holdings: [], contributions: [] }; // no config: tab hidden
  }
}

const CONFIG = load();

export const HOLDINGS = CONFIG.holdings ?? [];

// Cash moved INTO investment accounts after earnings tracking began — netted
// out of the account-value series so contributions never read as earnings.
// (Contributions on/before the first snapshot day are inside the baseline.)
export const CONTRIBUTIONS = CONFIG.contributions ?? [];

/**
 * Earnings since tracking began: investment-account value per snapshot day,
 * minus the first day's value (baseline) and any contributions after it.
 * Pure market performance — deposits never show as gains.
 */
/**
 * Full earnings history: before snapshot tracking began, reconstruct from
 * market close history (sum over holdings owned that day of qty x close
 * minus cost basis); from the first snapshot on, splice in the
 * snapshot-based series anchored to the reconstruction. Positions sold
 * before tracking began aren't in the reconstruction, so the pre-history is
 * an approximation of the current holdings' journey.
 */
export async function earningsSeriesFull(db, fetchHistory) {
  const snap = earningsSeries(db);
  const d0 = snap[0]?.day ?? null;
  const early = HOLDINGS.filter((h) => !d0 || h.since < d0);
  const histories = await Promise.all(early.map(async (h) => ({ h, days: await fetchHistory(h.symbol) })));
  const byDay = new Map();
  for (const { h, days } of histories) {
    for (const d of days) {
      if (d.day < h.since || (d0 && d.day >= d0)) continue;
      const cur = byDay.get(d.day) ?? { total: 0, holdings: [] };
      cur.total += h.qty * d.closeCents - h.costBasisCents;
      cur.holdings.push(h.symbol);
      byDay.set(d.day, cur);
    }
  }
  // only keep days where every already-owned holding has a close (avoids dips
  // from missing data when multiple holdings overlap)
  const pre = [...byDay.entries()]
    .filter(([day, v]) => v.holdings.length === early.filter((h) => h.since <= day).length && v.holdings.length > 0)
    .map(([day, v]) => ({ day, cents: v.total }))
    .sort((a, b) => a.day.localeCompare(b.day));
  if (!snap.length) return pre;
  const anchor = pre.length ? pre[pre.length - 1].cents : 0;
  return [...pre, ...snap.map((s) => ({ day: s.day, cents: anchor + s.cents }))];
}

export function earningsSeries(db) {
  const rows = db.prepare(
    `SELECT s.snapshot_date AS day, SUM(s.balance_cents) AS cents
     FROM account_snapshots s
     JOIN accounts a ON a.id = s.account_id
     JOIN institutions i ON i.id = a.institution_id
     WHERE a.is_active = 1 AND a.type = 'investment'
     GROUP BY s.snapshot_date ORDER BY s.snapshot_date`
  ).all();
  if (rows.length === 0) return [];
  const d0 = rows[0].day, v0 = rows[0].cents;
  return rows.map((r) => ({
    day: r.day,
    cents: r.cents - v0 - CONTRIBUTIONS
      .filter((c) => c.date > d0 && c.date <= r.day)
      .reduce((s, c) => s + c.cents, 0),
  }));
}
