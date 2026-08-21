// Rule-based transaction categorization. Runs at render time, so editing a
// rule re-categorizes history instantly — nothing is stored. First match
// wins; patterns test against the lowercased raw description. The lists ship
// as a generic starter set of common US merchants — add your own local
// merchants to the pattern for the category they belong to.
import { activeNonTransferTxns, merchantLabel } from './series.js';

const RULES = [
  ['College', /tuition|univ|college|bookstore|textbook/],
  ['Rewards & interest', /cash ?back|reward|interest paid|bank int|dividend/],
  ['Scholarships & aid', /scholarship|financial aid|stipend|fellowship/],
  ['Credit card payment', /epayment|e-payment|card payment|autopay/],
  // transfers to brokerages: money leaving cash for investments, not spending
  ['Investing', /schwab|vanguard|fidelity|brokerage|e\*?trade|robinhood|wealthfront|betterment/],
  // recurring services; streaming stays in Entertainment, gas in Bills
  ['Subscriptions', /anthropic|claude\.ai|openai|chatgpt|apple\.com\/bill|apl\s?\*\s?itunes|itunes\.com|audible|strava|simplefin|google\s*(one|storage)|icloud|dropbox|notion\.so|github|cloudflare/],
  ['Transport', /\blyft\b|\buber\b|waymo|bikeshare|bike share|citi bike|\blime\b|parking|garage|metro|transit|amtrak|\bmta\b/],
  // person-to-person transfers outrank merchant words: a Zelle memo full of
  // food words must not land in Food & drink
  ['Friends & family', /zelle|venmo|cash app|cashapp|paypal/],
  ['Groceries', /kroger|safeway|albertsons|publix|wegmans|trader joe|whole foods|aldi|lidl|h-?e-?b\b|meijer|harris teeter|giant food|food lion|h ?mart|grocery/],
  ['Food & drink', /restaurant|coffee|cafe|kbbq|bbq|boba|pizza|grill|chipotle|mcdonald|dunkin|starbucks|bakery|sushi|taco|burger|deli|kitchen|matcha|bistro|chick-fil-a|tea\b|sweet|^(tst|sq|dd|py)\s*\*/],
  ['Bills & utilities', /sunoco|shell oil|exxon|chevron|\bbp\b|mobil|speedway|citgo|wawa|valero|comcast|xfinity|verizon|t-mobile|at&t|electric|water bill|insurance|spectrum/],
  ['Entertainment', /fandango|netflix|spotify|hulu|steam|cinema|amc |theatre|ticketmaster/],
  ['Shopping', /\blego\b|amazon|amzn|target|walmart|best buy|nike|uniqlo|etsy|ebay|costco|macy/],
];

export function categorize(desc) {
  const d = desc.toLowerCase();
  for (const [cat, re] of RULES) if (re.test(d)) return cat;
  return 'Other';
}

/** Every category a transaction can hold: rule categories plus the fallback. */
export const CATEGORIES = [...RULES.map(([cat]) => cat), 'Other'];

/** Stored per-transaction override wins; otherwise the rules decide. */
export const categorizeTxn = (t) => t.category ?? categorize(t.description);

/**
 * Recent transactions per category since `sinceDay`, newest first, keyed
 * "in:<category>" / "out:<category>" to keep directions separate.
 */
export function categoryRecentTxns(db, sinceDay, limit = 8) {
  const txns = activeNonTransferTxns(db).filter((t) => t.posted_at >= sinceDay);
  const by = new Map();
  for (let i = txns.length - 1; i >= 0; i--) {
    const t = txns[i];
    const key = (t.amount_cents > 0 ? 'in:' : 'out:') + categorizeTxn(t);
    const list = by.get(key) ?? [];
    if (list.length < limit) { list.push(t); by.set(key, list); }
  }
  return by;
}

/**
 * Spending per day since `sinceDay` as Map('YYYY-MM-DD' -> positive cents).
 * Transfers are already excluded; Investing moves aren't spending either.
 */
export function dailySpending(db, sinceDay) {
  const by = new Map();
  for (const t of activeNonTransferTxns(db)) {
    if (t.amount_cents >= 0 || t.posted_at < sinceDay) continue;
    if (categorizeTxn(t) === 'Investing') continue;
    by.set(t.posted_at, (by.get(t.posted_at) ?? 0) - t.amount_cents);
  }
  return by;
}

/**
 * Top spends per day since `sinceDay`: Map('YYYY-MM-DD' -> [{n: merchant,
 * c: positive cents}]) sorted largest first, capped at `limit` per day.
 */
export function dailyTopSpends(db, sinceDay, limit = 5) {
  const by = new Map();
  for (const t of activeNonTransferTxns(db)) {
    if (t.amount_cents >= 0 || t.posted_at < sinceDay) continue;
    if (categorizeTxn(t) === 'Investing') continue;
    const list = by.get(t.posted_at) ?? [];
    list.push({ n: merchantLabel(t.description), c: -t.amount_cents });
    by.set(t.posted_at, list);
  }
  for (const [day, list] of by) {
    by.set(day, list.sort((a, b) => b.c - a.c).slice(0, limit));
  }
  return by;
}

/** Total spent (positive cents) in one category, all time. */
export function categorySpent(db, category) {
  return activeNonTransferTxns(db)
    .filter((t) => t.amount_cents < 0 && categorizeTxn(t) === category)
    .reduce((s, t) => s - t.amount_cents, 0);
}

/**
 * Cash in/out since `sinceDay`, grouped by category instead of merchant.
 * Same shape as cashFlowBreakdown so the Sankey renders it unchanged:
 * { inflows: [{label, cents}], outflows: [{label, cents}], totalIn, totalOut }.
 */
export function categoryBreakdown(db, sinceDay) {
  const txns = activeNonTransferTxns(db).filter((t) => t.posted_at >= sinceDay);
  const group = (list) => {
    const m = new Map();
    for (const t of list) {
      const cat = categorizeTxn(t);
      m.set(cat, (m.get(cat) ?? 0) + Math.abs(t.amount_cents));
    }
    return [...m.entries()].map(([label, cents]) => ({ label, cents }))
      .sort((a, b) => b.cents - a.cents);
  };
  const inflows = group(txns.filter((t) => t.amount_cents > 0));
  const outflows = group(txns.filter((t) => t.amount_cents < 0));
  return {
    inflows, outflows,
    totalIn: inflows.reduce((s, r) => s + r.cents, 0),
    totalOut: outflows.reduce((s, r) => s + r.cents, 0),
  };
}
