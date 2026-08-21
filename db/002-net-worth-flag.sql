-- Accounts excluded from the net worth headline and chart while staying
-- visible and synced (e.g. a parent-owned 529). 1 = counted (default).
ALTER TABLE accounts ADD COLUMN in_net_worth INTEGER NOT NULL DEFAULT 1;
