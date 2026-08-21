// CSV import: the free path that works with every bank.
//
//   node src/sync/importCsv.js --file=chase.csv --account="Chase Checking" \
//     [--institution=Chase] [--type=checking] [--format=generic] \
//     [--map="date=Posting Date,desc=Description,amount=Amount"] \
//     [--sign-flip] [--balance=1234.56]
//
// Idempotent: re-importing the same file inserts nothing (txn_hash dedup).
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import {
  db, transaction, upsertInstitution, upsertAccount, setBalance,
  startSyncRun, finishSyncRun,
} from '../db.js';
import { withHashes } from '../lib/dedup.js';
import { decimalToCents } from './simplefin.js';

// Column mappings per bank export format. Add your banks here as you meet
// their CSVs; --map overrides ad hoc.
const FORMATS = {
  generic:          { date: 'Date',         desc: 'Description', amount: 'Amount' },
  'chase-checking': { date: 'Posting Date', desc: 'Description', amount: 'Amount' },
  'chase-card':     { date: 'Post Date',    desc: 'Description', amount: 'Amount' },
  bofa:             { date: 'Date',         desc: 'Description', amount: 'Amount' },
};

const { values: args } = parseArgs({
  options: {
    file:        { type: 'string' },
    account:     { type: 'string' },
    institution: { type: 'string' },
    type:        { type: 'string', default: 'checking' },
    format:      { type: 'string', default: 'generic' },
    map:         { type: 'string' },
    balance:     { type: 'string' },
    'sign-flip': { type: 'boolean', default: false },
  },
});

/** Minimal RFC-4180 parser: quoted fields, embedded commas/quotes/newlines. */
export function parseCsv(text) {
  const rows = [];
  let field = '', row = [], inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"' && field === '') inQuotes = true; // " only opens at field start; mid-field " is literal
    else if (c === '"') field += c;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (inQuotes) throw new Error('unterminated quoted field in CSV');
  if (field !== '' || row.length) { row.push(field); if (row.some((f) => f !== '')) rows.push(row); }
  return rows;
}

/** 'MM/DD/YYYY', 'M/D/YY', or 'YYYY-MM-DD...' -> 'YYYY-MM-DD' */
function parseDate(s) {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  throw new Error(`unparseable date: ${s}`);
}

/** '$1,234.56', '(45.00)' (negative), '-45.00' -> signed cents */
function parseAmount(s) {
  let t = s.trim().replace(/[$,\s]/g, '');
  let sign = 1;
  if (t.startsWith('(') && t.endsWith(')')) { sign = -1; t = t.slice(1, -1); }
  return sign * decimalToCents(t);
}

function main() {
  if (!args.file || !args.account) {
    console.error('required: --file=... --account="..."');
    process.exit(1);
  }
  const mapping = { ...(FORMATS[args.format] ?? FORMATS.generic) };
  if (args.map) {
    for (const pair of args.map.split(',')) {
      const [k, v] = pair.split('=').map((x) => x.trim());
      mapping[k] = v;
    }
  }

  const table = parseCsv(readFileSync(args.file, 'utf8'));
  const header = table[0].map((h) => h.trim());
  const col = {};
  for (const key of ['date', 'desc', 'amount']) {
    col[key] = header.indexOf(mapping[key]);
    if (col[key] === -1) {
      console.error(`column "${mapping[key]}" not found. Header: ${header.join(', ')}`);
      console.error('use --format or --map to point at the right columns.');
      process.exit(1);
    }
  }

  const runId = startSyncRun('import', 'csv');
  try {
    const summary = transaction(() => {
      const inst = upsertInstitution({ name: args.institution ?? args.account, provider: 'csv' });
      const account = upsertAccount({ institutionId: inst.id, name: args.account, type: args.type });

      for (const r of table.slice(1)) {
        if (r.length !== header.length) {
          throw new Error(`malformed CSV row (${r.length} fields, header has ${header.length}): ${JSON.stringify(r)}`);
        }
      }
      const rows = table.slice(1).map((r) => ({
        accountId: account.id,
        postedAt: parseDate(r[col.date]),
        amountCents: (args['sign-flip'] ? -1 : 1) * parseAmount(r[col.amount]),
        description: r[col.desc].trim(),
      }));

      const insert = db.prepare(
        `INSERT INTO transactions (account_id, txn_hash, posted_at, amount_cents, description)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_id, txn_hash) DO NOTHING`
      );
      let inserted = 0;
      for (const r of withHashes(rows)) {
        inserted += insert.run(r.accountId, r.txnHash, r.postedAt, r.amountCents, r.description).changes;
      }

      if (args.balance !== undefined) {
        const cents = parseAmount(args.balance);
        setBalance(account.id, cents, new Date().toISOString(), 'import');
      }
      return { account: account.name, rows: rows.length, inserted };
    });
    finishSyncRun(runId, { status: 'ok', accountsSeen: 1, inserted: summary.inserted, updated: 0 });
    console.log(`${summary.account}: ${summary.rows} rows in file, ${summary.inserted} new, ${summary.rows - summary.inserted} already present`);
  } catch (err) {
    finishSyncRun(runId, { status: 'error', error: err.message });
    throw err;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
