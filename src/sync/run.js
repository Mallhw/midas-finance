// SimpleFIN sync: one code path for the dashboard button, the CLI, and launchd.
//   node src/sync/run.js --trigger=manual|scheduled
// First-time setup (after signing up at https://beta-bridge.simplefin.org):
//   node src/sync/run.js --claim=<setup-token>     # stores access URL in Keychain
import { parseArgs } from 'node:util';
import {
  db, transaction, upsertInstitution, upsertAccount, setBalance,
  startSyncRun, finishSyncRun,
} from '../db.js';
import { getSimplefinAccessUrl, storeSimplefinAccessUrl } from '../lib/secrets.js';
import { claimSetupToken, fetchAccounts } from './simplefin.js';
import { txnHash } from '../lib/dedup.js';

const OVERLAP_DAYS = 14;
const FIRST_SYNC_DAYS = 89; // bridge caps ranges at 90 days; stay under it

// Name-first account typing; balance sign only as a creation-time fallback.
// 'checking' is the fallback guess, so it's the only type ever auto-upgraded
// on later syncs — anything else (including manually set types) is kept.
const TYPE_PATTERNS = [
  ['credit', /credit|card\b|savor|quicksilver|venture|freedom|sapphire|slate|discover it|blue cash|everyday|platinum|amex/],
  ['investment', /\bira\b|roth|401k|403b|brokerage|invest|529/],
  ['savings', /savings|money market|\bcd\b|certificate/],
];
function nameType(name) {
  const n = name.toLowerCase();
  for (const [type, re] of TYPE_PATTERNS) if (re.test(n)) return type;
  return null;
}

let syncInFlight = false;

export async function doSync(triggerType) {
  const accessUrl = getSimplefinAccessUrl();
  if (!accessUrl) {
    return { ok: false, message: 'SimpleFIN not configured. Run: node src/sync/run.js --claim=<setup-token>' };
  }
  if (syncInFlight) return { ok: false, message: 'a sync is already running' };
  syncInFlight = true;

  const runId = startSyncRun(triggerType, 'simplefin');
  try {
    const lastOk = db.prepare(
      `SELECT started_at FROM sync_runs
       WHERE provider = 'simplefin' AND status = 'ok'
       ORDER BY id DESC LIMIT 1`
    ).get();
    const start = lastOk
      ? new Date(new Date(`${lastOk.started_at}Z`).getTime() - OVERLAP_DAYS * 86400_000)
      : new Date(Date.now() - FIRST_SYNC_DAYS * 86400_000);

    const remote = await fetchAccounts(accessUrl, start);

    const startDay = start.toISOString().slice(0, 10);
    const stats = transaction(() => {
      let inserted = 0, updated = 0, removed = 0, adopted = 0;
      for (const acct of remote) {
        const inst = upsertInstitution({ name: acct.org, provider: 'simplefin' });
        const account = upsertAccount({
          institutionId: inst.id,
          externalId: acct.accountId,
          name: acct.name,
          type: nameType(acct.name) ?? (acct.balanceCents < 0 ? 'credit' : 'checking'),
        });
        // upgrade a fallback 'checking' guess once the name says otherwise
        // (e.g. a credit card first seen with a zero balance)
        const better = nameType(acct.name);
        if (account.type === 'checking' && better && better !== 'checking') {
          db.prepare('UPDATE accounts SET type = ? WHERE id = ?').run(better, account.id);
        }
        setBalance(account.id, acct.balanceCents, acct.balanceAsOf, 'sync');

        const existing = db.prepare(
          'SELECT id FROM transactions WHERE account_id = ? AND external_id = ?'
        );
        const insert = db.prepare(
          `INSERT INTO transactions
             (account_id, external_id, txn_hash, posted_at, amount_cents, description, pending)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        );
        const update = db.prepare(
          `UPDATE transactions SET posted_at = ?, amount_cents = ?, description = ?, pending = ?
           WHERE account_id = ? AND external_id = ?
             AND (posted_at != ? OR amount_cents != ? OR description != ? OR pending != ?)`
        );
        // a new provider txn may already exist as a CSV-imported row (no
        // external_id): adopt the closest same-amount row within ±3 days
        // instead of inserting a duplicate. Cautious on purpose — exact
        // amount, small window, one adoption per provider txn.
        const adoptCandidate = db.prepare(
          `SELECT id FROM transactions
           WHERE account_id = ? AND external_id IS NULL AND amount_cents = ?
             AND posted_at BETWEEN date(?, '-3 days') AND date(?, '+3 days')
           ORDER BY abs(julianday(posted_at) - julianday(?)), id LIMIT 1`
        );
        const adopt = db.prepare(
          `UPDATE transactions
           SET external_id = ?, txn_hash = ?, posted_at = ?, description = ?, pending = ?
           WHERE id = ?`
        );
        for (const t of acct.transactions) {
          if (existing.get(account.id, t.externalId)) {
            updated += update.run(
              t.postedAt, t.amountCents, t.description, t.pending,
              account.id, t.externalId,
              t.postedAt, t.amountCents, t.description, t.pending,
            ).changes;
            continue;
          }
          const hash = txnHash(account.id, t.postedAt, t.amountCents, t.description, t.externalId);
          const csvRow = adoptCandidate.get(account.id, t.amountCents, t.postedAt, t.postedAt, t.postedAt);
          if (csvRow) {
            // provider becomes authoritative for the adopted row
            adopt.run(t.externalId, hash, t.postedAt, t.description, t.pending, csvRow.id);
            adopted++;
          } else {
            // external_id doubles as the hash uniquifier so identical
            // provider rows never collide on ux_txn_hash
            insert.run(
              account.id, t.externalId, hash,
              t.postedAt, t.amountCents, t.description, t.pending,
            );
            inserted++;
          }
        }

        // reconcile pendings: a pending row in the synced window that no
        // longer appears in the feed was voided or re-posted under a new id
        const feedIds = acct.transactions.map((t) => t.externalId);
        const notIn = feedIds.length ? `AND external_id NOT IN (${feedIds.map(() => '?').join(',')})` : '';
        removed += db.prepare(
          `DELETE FROM transactions
           WHERE account_id = ? AND pending = 1 AND external_id IS NOT NULL
             AND posted_at >= ? ${notIn}`
        ).run(account.id, startDay, ...feedIds).changes;
      }
      return { accountsSeen: remote.length, inserted, updated, removed, adopted };
    });

    finishSyncRun(runId, { status: 'ok', ...stats });
    return { ok: true, message: `synced ${stats.accountsSeen} accounts: ${stats.inserted} new, ${stats.updated} updated, ${stats.removed} stale pending removed${stats.adopted ? `, ${stats.adopted} CSV rows adopted` : ''}`, ...stats };
  } catch (err) {
    // never log the access URL; err.message from fetch won't contain it
    finishSyncRun(runId, { status: 'error', error: err.message.slice(0, 500) });
    return { ok: false, message: `sync failed: ${err.message.slice(0, 500)}` };
  } finally {
    syncInFlight = false;
  }
}

const isCli = import.meta.url === `file://${process.argv[1]}`;
if (isCli) {
  const { values: args } = parseArgs({
    options: {
      trigger: { type: 'string', default: 'manual' },
      claim:   { type: 'string' },
    },
  });
  if (args.claim) {
    // --claim=- reads the token from stdin, keeping it out of argv/ps/history
    const token = args.claim === '-'
      ? (await import('node:fs')).readFileSync(0, 'utf8').trim()
      : args.claim;
    const accessUrl = await claimSetupToken(token);
    storeSimplefinAccessUrl(accessUrl);
    console.log('access URL stored in Keychain (service: midas-simplefin)');
  }
  const result = await doSync(args.trigger);
  console.log(result.message);
  process.exit(result.ok ? 0 : 1);
}
