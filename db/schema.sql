-- All money is INTEGER cents (never REAL). All timestamps ISO-8601 UTC.
-- Sign conventions: transactions negative = money out; credit-card account
-- balances stored negative so SUM(balance_cents) is honest net cash.

CREATE TABLE institutions (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  provider     TEXT NOT NULL DEFAULT 'manual',   -- 'simplefin' | 'csv' | 'manual'
  provider_ref TEXT,                             -- provider's org id, if any
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (name)
);

CREATE TABLE accounts (
  id             INTEGER PRIMARY KEY,
  institution_id INTEGER NOT NULL REFERENCES institutions(id),
  external_id    TEXT,                           -- provider account id
  name           TEXT NOT NULL,                  -- "Chase Checking"
  type           TEXT NOT NULL DEFAULT 'checking', -- checking|savings|credit|investment|cash
  currency       TEXT NOT NULL DEFAULT 'USD',
  balance_cents  INTEGER NOT NULL DEFAULT 0,
  balance_as_of  TEXT,
  is_active      INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (institution_id, external_id),
  UNIQUE (institution_id, name)
);

-- One row per account per day; upsert overwrites. This is the future
-- net-worth time series.
CREATE TABLE account_snapshots (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id),
  balance_cents INTEGER NOT NULL,
  snapshot_date TEXT NOT NULL,                   -- 'YYYY-MM-DD'
  source        TEXT NOT NULL DEFAULT 'sync',    -- 'sync' | 'manual' | 'import'
  UNIQUE (account_id, snapshot_date)
);

CREATE TABLE transactions (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id),
  external_id   TEXT,                            -- provider txn id (SimpleFIN gives one)
  txn_hash      TEXT NOT NULL,                   -- dedup fallback for CSV rows
  posted_at     TEXT NOT NULL,                   -- 'YYYY-MM-DD'
  amount_cents  INTEGER NOT NULL,                -- negative = outflow
  description   TEXT NOT NULL,                   -- raw payee/memo from provider
  display_name  TEXT,                            -- user-editable clean name (later)
  category      TEXT,                            -- phase 2
  pending       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX ux_txn_external ON transactions(account_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX ux_txn_hash     ON transactions(account_id, txn_hash);
CREATE INDEX ix_txn_posted          ON transactions(posted_at DESC);

CREATE TABLE sync_runs (
  id            INTEGER PRIMARY KEY,
  started_at    TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at   TEXT,
  trigger_type  TEXT NOT NULL,                   -- 'manual' | 'scheduled' | 'import'
  provider      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'running', -- running|ok|error
  accounts_seen INTEGER,
  txns_inserted INTEGER,
  txns_updated  INTEGER,
  error         TEXT
);
