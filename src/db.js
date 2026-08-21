import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const DB_PATH = join(root, 'data', 'finance.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

/** Run fn inside a transaction; rolls back on throw. */
export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function upsertInstitution({ name, provider, providerRef = null }) {
  db.prepare(
    `INSERT INTO institutions (name, provider, provider_ref) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET provider = excluded.provider`
  ).run(name, provider, providerRef);
  return db.prepare('SELECT * FROM institutions WHERE name = ?').get(name);
}

export function upsertAccount({ institutionId, externalId = null, name, type = 'checking' }) {
  if (externalId != null) {
    const byExt = db.prepare('SELECT * FROM accounts WHERE institution_id = ? AND external_id = ?').get(institutionId, externalId);
    if (byExt) return byExt;
    // adopt a CSV-backfilled account of the same name instead of colliding
    // with UNIQUE(institution_id, name)
    const byName = db.prepare('SELECT * FROM accounts WHERE institution_id = ? AND name = ? AND external_id IS NULL').get(institutionId, name);
    if (byName) {
      db.prepare('UPDATE accounts SET external_id = ? WHERE id = ?').run(externalId, byName.id);
      return db.prepare('SELECT * FROM accounts WHERE id = ?').get(byName.id);
    }
  } else {
    const existing = db.prepare('SELECT * FROM accounts WHERE institution_id = ? AND name = ?').get(institutionId, name);
    if (existing) return existing;
  }
  db.prepare(
    'INSERT INTO accounts (institution_id, external_id, name, type) VALUES (?, ?, ?, ?)'
  ).run(institutionId, externalId, name, type);
  return db.prepare('SELECT * FROM accounts WHERE institution_id = ? AND name = ?').get(institutionId, name);
}

export function setBalance(accountId, balanceCents, asOf, source) {
  db.prepare('UPDATE accounts SET balance_cents = ?, balance_as_of = ? WHERE id = ?')
    .run(balanceCents, asOf, accountId);
  db.prepare(
    `INSERT INTO account_snapshots (account_id, balance_cents, snapshot_date, source)
     VALUES (?, ?, date(?), ?)
     ON CONFLICT(account_id, snapshot_date) DO UPDATE SET
       balance_cents = excluded.balance_cents, source = excluded.source`
  ).run(accountId, balanceCents, asOf, source);
}

export function startSyncRun(triggerType, provider) {
  const { lastInsertRowid } = db.prepare(
    'INSERT INTO sync_runs (trigger_type, provider) VALUES (?, ?)'
  ).run(triggerType, provider);
  return lastInsertRowid;
}

export function finishSyncRun(id, { status, accountsSeen = null, inserted = null, updated = null, error = null }) {
  db.prepare(
    `UPDATE sync_runs SET finished_at = datetime('now'), status = ?,
       accounts_seen = ?, txns_inserted = ?, txns_updated = ?, error = ?
     WHERE id = ?`
  ).run(status, accountsSeen, inserted, updated, error, id);
}
