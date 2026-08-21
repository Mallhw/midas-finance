# Midas

A self-hosted, Monarch-Money-style personal finance dashboard: net worth headline, per-account balances, transactions with rule-based categorization, cash-flow sankey, spending charts, and optional investment- and college-cost tracking.

**Local-only by design.** The server binds `127.0.0.1`, data lives in a SQLite file on your machine, bank credentials never touch the app (read-only SimpleFIN token in the macOS Keychain), and nothing is sent to any cloud. Built for macOS; the web app itself is plain Node + SQLite.

![Dashboard](docs/dashboard.png)

<details>
<summary>More screenshots — Charts, Investments, College</summary>

![Charts](docs/charts.png)
![Investments](docs/investments.png)
![College](docs/college.png)

</details>

*All screenshots show fabricated demo data.*

## Requirements

- Node ≥ 22.5 (uses the built-in `node:sqlite` — no native build steps)
- macOS for the optional extras (Keychain secret storage, launchd scheduling, encrypted backups); the dashboard and CSV import run anywhere Node does

## Quick start

```sh
npm install
npm run migrate                # creates data/finance.db
npm run dev                    # http://127.0.0.1:4321
```

Try it with the included sample data before connecting anything real (everything in `samples/` is fabricated, illustrative data):

```sh
npm run import -- --file=samples/sample-checking.csv --account="Sample Checking" --institution=SampleBank --balance=1234.56
```

## Getting data in

**CSV import (free, works with every bank):** download a CSV from your bank's site, then:

```sh
npm run import -- --file=export.csv --account="Chase Checking" --institution=Chase --balance=1234.56
```

- `--format=generic|chase-checking|chase-card|bofa` picks a column mapping; `--map="date=Posting Date,desc=Description,amount=Amount"` overrides ad hoc (add your banks to `FORMATS` in `src/sync/importCsv.js`).
- `--sign-flip` if the bank exports purchases as positive numbers.
- `--balance` sets the current balance (CSVs carry transactions, not balances) and records a daily snapshot.
- `--type=credit` for credit cards — store card balances **negative** so the total is honest net cash.
- Idempotent: importing the same file twice inserts nothing (`txn_hash` dedup with an occurrence counter, so two identical same-day purchases both survive).

**SimpleFIN sync (automatic, ~$15/yr):**

1. Sign up at https://beta-bridge.simplefin.org and connect your banks there.
2. Create a new app connection → copy the **setup token**.
3. `npm run sync -- --claim=<setup-token>` — exchanges it for a permanent access URL and stores it in the macOS Keychain (service `midas-simplefin`). The token is read-only; nobody can move money with it. To keep the token out of shell history and the process list, use `echo '<setup-token>' | npm run sync -- --claim=-` (reads it from stdin). A `claim failed: HTTP 403` means the token was already claimed — treat that as a compromise signal and revoke it on the bridge site.
4. `npm run sync` any time, or the **Sync now** button on the dashboard.

## Optional tabs: Investments and College

Both are driven by gitignored config files in `data/`, so your real figures never enter the repo. Each tab stays hidden until its file exists (restart the server after creating one).

- **Investments** — copy `samples/investments.sample.json` to `data/investments.json` and enter your positions (SimpleFIN carries account balances, not positions, so holdings are hand-maintained; update on trades). You get live-ish quotes (Yahoo, delayed), unrealized gains vs cost basis, and an earnings-over-time chart that nets out contributions so deposits never read as market gains.
- **College** — copy `samples/college.sample.json` to `data/college.json` and enter your aid letter's figures. You get per-quarter billed cost vs college-fund coverage, a 4-year net cost projection, and the remaining tuition estimate folded into net worth as a liability.

## Categorization

Rules live in `src/lib/categorize.js` as ordered `[category, regex]` pairs, evaluated at render time — editing a rule re-categorizes history instantly, nothing is stored. Add your local merchants to the pattern for the category they belong to. Per-transaction dropdown overrides (stored in the DB) win over rules.

## Always-on server (launchd, macOS)

The `launchd/` plists are templates — launchd doesn't expand variables, so render the absolute paths first. From the repo root:

```sh
sed "s|__MIDAS_DIR__|$PWD|g; s|__NODE__|$(command -v node)|g" \
  launchd/com.midas.web.plist > ~/Library/LaunchAgents/com.midas.web.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.midas.web.plist
# stop it: launchctl bootout gui/$(id -u)/com.midas.web
```

The dashboard is then permanently at http://127.0.0.1:4321 — survives reboots, restarts on crash. (While it's running, `npm run dev` fails with EADDRINUSE — the app is already up.)

**Scheduled sync (twice daily):**

```sh
sed "s|__MIDAS_DIR__|$PWD|g; s|__NODE__|$(command -v node)|g" \
  launchd/com.midas.sync.plist > ~/Library/LaunchAgents/com.midas.sync.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.midas.sync.plist
# test it: launchctl kickstart gui/$(id -u)/com.midas.sync && tail data/sync.log
```

## Encrypted backups

Daily encrypted copy of `data/finance.db` into iCloud Drive (`Backups/midas/` by default; set `MIDAS_BACKUP_DIR` to change), AES-256, passphrase in the Keychain (service `midas-backup`). Keep the passphrase in a password manager too — a key that only lives on this laptop dies with it.

```sh
security add-generic-password -a "$USER" -s midas-backup -w "$(openssl rand -base64 24)"
security find-generic-password -s midas-backup -w    # save this somewhere off-device
chmod +x scripts/backup.sh
sed "s|__MIDAS_DIR__|$PWD|g" \
  launchd/com.midas.backup.plist > ~/Library/LaunchAgents/com.midas.backup.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.midas.backup.plist
# test: launchctl kickstart gui/$(id -u)/com.midas.backup && tail data/backup.log
# restore: openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in finance-YYYYMMDD.db.enc -out finance.db
```

## Security notes

- `data/` (the database and your config) is gitignored and owner-only (`0700` dir, `0600` files; migrate and launchd enforce it) — never commit it, never cloud-sync it unencrypted.
- The SimpleFIN access URL lives in the Keychain, not on disk. The Keychain always wins; `SIMPLEFIN_ACCESS_URL` as a process env var is a debugging escape hatch only, and there is deliberately no `.env` file support.
- Claim and access URLs are validated against the known bridge hosts (https only, no redirects); bridge responses are size- and magnitude-capped before ingest.
- Server binds 127.0.0.1 only with Host/Origin allowlists and a `default-src 'self'` CSP; keep it that way. FileVault is the at-rest defense.
- Transaction descriptions are untrusted text; views escape everything by default (`src/views/layout.js`).
- Known accepted limits: localhost is not a security boundary against malware running as *your own user* — nothing app-level can defend the SQLite file or Keychain from a fully compromised account. Bridge-side, enable TOTP on your SimpleFIN account and prefer banks that connect via OAuth.

## Restore from scratch

Clone → `npm install` → `npm run migrate` → re-claim a SimpleFIN token (the old one can be revoked on their site) → re-render and re-install the LaunchAgents. Transaction history rebuilds from SimpleFIN (~90 days) plus CSV backfills; keep an encrypted backup of `data/finance.db` if you care about deeper history.

## License

MIT — see [LICENSE](LICENSE).
