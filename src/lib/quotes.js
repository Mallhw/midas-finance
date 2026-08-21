// Delayed stock quotes via Yahoo Finance's public chart endpoint (no key).
// Same hardening posture as the SimpleFIN client: fixed https host,
// redirects refused, timeout, response size cap, numeric validation.
// Quotes cache in-process for 15 minutes so page loads don't hammer it.
const TTL_MS = 15 * 60 * 1000;
const cache = new Map(); // SYMBOL -> { at, priceCents, prevCloseCents }

const histCache = new Map(); // SYMBOL -> { at, days: [{day, closeCents}] }
const HIST_TTL_MS = 12 * 60 * 60 * 1000;

/** Daily close history for one symbol -> [{day: 'YYYY-MM-DD', closeCents}]. */
export async function fetchHistory(symbol, range = '2y') {
  const c = histCache.get(symbol);
  if (c && Date.now() - c.at < HIST_TTL_MS) return c.days;
  if (!/^[A-Za-z0-9.-]{1,10}$/.test(symbol)) throw new Error('quotes: bad symbol');
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error(`quotes: HTTP ${res.status} for ${symbol} history`);
  const text = await res.text();
  if (text.length > 2_000_000) throw new Error('quotes: oversized history');
  const result = JSON.parse(text)?.chart?.result?.[0];
  const ts = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const days = [];
  for (let i = 0; i < ts.length; i++) {
    const closeCents = Math.round(Number(closes[i]) * 100);
    if (!Number.isFinite(closeCents) || closeCents <= 0) continue;
    days.push({ day: new Date(ts[i] * 1000).toISOString().slice(0, 10), closeCents });
  }
  if (days.length < 2) throw new Error(`quotes: no history for ${symbol}`);
  histCache.set(symbol, { at: Date.now(), days });
  return days;
}

/** symbols: ['VTI', ...] -> { VTI: {priceCents, prevCloseCents} }.
 * Throws if any symbol can't be quoted — callers degrade gracefully. */
export async function fetchQuotes(symbols) {
  const out = {};
  const need = [];
  for (const s of symbols) {
    const c = cache.get(s);
    if (c && Date.now() - c.at < TTL_MS) out[s] = c;
    else need.push(s);
  }
  await Promise.all(need.map(async (s) => {
    if (!/^[A-Za-z0-9.-]{1,10}$/.test(s)) throw new Error('quotes: bad symbol');
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?range=1d&interval=1d`;
    const res = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) throw new Error(`quotes: HTTP ${res.status} for ${s}`);
    const text = await res.text();
    if (text.length > 500_000) throw new Error('quotes: oversized response');
    const meta = JSON.parse(text)?.chart?.result?.[0]?.meta;
    const priceCents = Math.round(Number(meta?.regularMarketPrice) * 100);
    const prevCloseCents = Math.round(Number(meta?.chartPreviousClose) * 100);
    if (!Number.isFinite(priceCents) || priceCents <= 0 ||
        !Number.isFinite(prevCloseCents) || prevCloseCents <= 0) {
      throw new Error(`quotes: bad numbers for ${s}`);
    }
    const rec = { at: Date.now(), priceCents, prevCloseCents };
    cache.set(s, rec);
    out[s] = rec;
  }));
  return out;
}
