import { createHash } from 'node:crypto';

// For the dedup hash: lowercase + collapse whitespace ONLY. Trailing reference
// numbers deliberately stay in — they're what distinguishes two distinct
// same-day same-amount transactions (two Zelle payments) from a re-import of
// the same one. If a bank rewrites the ref between exports, the cost is a
// visible duplicate you can delete — recoverable, unlike a silent drop.
const normalizeForHash = (desc) => desc.toLowerCase().replace(/\s+/g, ' ').trim();

export function txnHash(accountId, postedAt, amountCents, description, n) {
  return createHash('sha256')
    .update([accountId, postedAt, amountCents, normalizeForHash(description), n].join('|'))
    .digest('hex');
}

/**
 * Assign each row a hash, numbering identical rows within the batch 0..k-1 so
 * two legitimately identical transactions (same coffee twice in a day) both
 * survive, while re-importing the same file is a no-op.
 * Rows: [{accountId, postedAt, amountCents, description, ...}]
 */
export function withHashes(rows) {
  const seen = new Map();
  return rows.map((r) => {
    const key = [r.accountId, r.postedAt, r.amountCents, normalizeForHash(r.description)].join('|');
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return { ...r, txnHash: txnHash(r.accountId, r.postedAt, r.amountCents, r.description, n) };
  });
}
