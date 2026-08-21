// Applies numbered migrations tracked via PRAGMA user_version.
// Usage: npm run migrate
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const MIGRATIONS = [
  { version: 1, file: 'schema.sql' },
  { version: 2, file: '002-net-worth-flag.sql' },
];

mkdirSync(join(root, 'data'), { recursive: true, mode: 0o700 });
chmodSync(join(root, 'data'), 0o700);
const db = new DatabaseSync(join(root, 'data', 'finance.db'));
chmodSync(join(root, 'data', 'finance.db'), 0o600);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

const current = db.prepare('PRAGMA user_version').get().user_version;
let applied = 0;
for (const m of MIGRATIONS) {
  if (m.version <= current) continue;
  const sql = readFileSync(join(root, 'db', m.file), 'utf8');
  db.exec('BEGIN');
  try {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${m.version}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(`migration ${m.version} (${m.file}) failed:`, err.message);
    process.exit(1);
  }
  console.log(`applied migration ${m.version} (${m.file})`);
  applied++;
}
if (applied === 0) console.log(`up to date (user_version ${current})`);
db.close();
