#!/bin/bash
# Encrypted daily backup of data/finance.db.
#
# One-time setup (store the passphrase in a password manager too — a backup
# whose only key lives on the same laptop dies with the laptop):
#   security add-generic-password -a "$USER" -s midas-backup -w "$(openssl rand -base64 24)"
#   security find-generic-password -s midas-backup -w   # print it to save elsewhere
#
# Restore:
#   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in finance-YYYYMMDD.db.enc -out finance.db
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ICLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs"
DEST="${MIDAS_BACKUP_DIR:-$ICLOUD/Backups/midas}"
KEEP=14

mkdir -p "$DEST"
MIDAS_BACKUP_PASS="$(security find-generic-password -s midas-backup -w)"
export MIDAS_BACKUP_PASS

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
# .backup gives a consistent copy even mid-write (WAL-safe)
/usr/bin/sqlite3 "$ROOT/data/finance.db" ".backup '$TMP'"
OUT="$DEST/finance-$(date +%Y%m%d).db.enc"
/usr/bin/openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
  -pass env:MIDAS_BACKUP_PASS -in "$TMP" -out "$OUT"

# rotate: keep the newest $KEEP
ls -t "$DEST"/finance-*.db.enc 2>/dev/null | tail -n +$((KEEP + 1)) | while IFS= read -r f; do rm -f "$f"; done
echo "backup ok: $OUT"
