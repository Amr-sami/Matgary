#!/usr/bin/env sh
# matgary nightly backup
#
# Streams a pg_dump of the running postgres container to a timestamped file
# under $BACKUP_DIR (default ./backups), then prunes old dumps based on the
# retention policy below. Designed to run inside the matgary-backup sidecar
# (see docker-compose.yml) but works standalone too — just point the env vars
# at your postgres.
#
# Retention:
#   - keep the last 14 daily dumps
#   - keep the last 8 weekly dumps (any dump created on Sunday)
#
# Off-site shipping: if $BACKUP_REMOTE_HOOK is set, it's executed with the
# dump path as $1 after the local write succeeds. Wire rclone, aws s3 cp,
# rsync, or anything else there. Stays out of this script so the script
# stays simple and the secrets stay in the host.
#
# Uploads (product / team photos, receipt logos) are NOT in the dump. They
# live in the matgary_uploads named volume, which docker-compose.prod.yml
# mounts into this sidecar read-only at /uploads. The volume already survives
# rebuilds on its own; this script deliberately does not tar it nightly —
# binary blobs would crowd the 14-daily / 8-weekly window on a shared VPS.
# To snapshot it next to a dump, run from the sidecar:
#   tar -C /uploads -czf "$BACKUP_DIR/uploads-$(date -u +%Y-%m-%dT%H-%M-%SZ).tar.gz" .
# or do the same inside $BACKUP_REMOTE_HOOK so it ships off-site with the dump.

# Encryption at rest (audit H-16): the dump holds every store's data, password
# hashes and 2FA seeds. Set BACKUP_AGE_RECIPIENT to an age public key
# ("age1…", private key kept OFF this host) and the dump is written as
# <name>.sql.gz.age — never as plaintext on disk. BACKUP_REQUIRE_ENCRYPTION=1
# makes the script refuse to write a plaintext dump at all (fail closed);
# leave it 0 only until the key is provisioned. Restore with
# BACKUP_AGE_IDENTITY=<key file> infra/restore.sh <dump>.sql.gz.age.

set -eu
# L-B4: a failing pg_dump inside a pipeline must fail the backup. pipefail
# where the shell has it (bash, busybox ash, dash >= 0.5.11); every stage's
# exit status is ALSO recorded below, so a shell without it still fails loud.
# shellcheck disable=SC3040
(set -o pipefail) 2>/dev/null && set -o pipefail
# Dumps are readable by the backup user only (was the default umask).
umask 077

PGHOST="${PGHOST:-postgres}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-matgary}"
PGDATABASE="${PGDATABASE:-matgary}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
DAILY_KEEP="${DAILY_KEEP:-14}"
WEEKLY_KEEP="${WEEKLY_KEEP:-8}"

mkdir -p "$BACKUP_DIR"

stamp="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
weekday="$(date -u +%u)"   # 1..7, Mon..Sun
prefix="daily"
[ "$weekday" = "7" ] && prefix="weekly"

target="$BACKUP_DIR/${prefix}-${stamp}.sql.gz"
encrypt=""
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  if ! command -v age >/dev/null 2>&1; then
    echo "[backup] FAIL: BACKUP_AGE_RECIPIENT is set but the 'age' binary is missing — refusing to write plaintext"
    exit 1
  fi
  encrypt="age"
  target="${target}.age"
elif [ "${BACKUP_REQUIRE_ENCRYPTION:-0}" = "1" ]; then
  echo "[backup] FAIL: BACKUP_REQUIRE_ENCRYPTION=1 but BACKUP_AGE_RECIPIENT is not set — refusing to write a plaintext dump"
  exit 1
else
  echo "[backup] WARN: writing an UNENCRYPTED dump (set BACKUP_AGE_RECIPIENT and BACKUP_REQUIRE_ENCRYPTION=1 to encrypt)"
fi
tmp="$target.partial"
st="$(mktemp -d "${TMPDIR:-/tmp}/backup-status.XXXXXX")"
cleanup() { rm -rf -- "$st"; rm -f -- "$tmp"; }
trap cleanup EXIT INT TERM

fail() {
  echo "[backup] FAIL: $*"
  exit 1
}

echo "[backup] dumping ${PGDATABASE} to ${target}"

# --no-owner / --no-privileges keep the dump portable across roles. After a
# restore, re-run the role grants (infra/init-postgres-prod.sh) and then the
# migrate service: it re-applies the least-privilege policy for matgary_app
# (lib/db/role-config.ts) on top of the blanket grants.
dump() {
  PGPASSWORD="${PGPASSWORD:-}" pg_dump \
    -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" \
    --no-owner --no-privileges --clean --if-exists
}
if [ "$encrypt" = "age" ]; then
  { dump; echo $? > "$st/dump"; } \
    | { gzip -9; echo $? > "$st/gzip"; } \
    | { age -r "$BACKUP_AGE_RECIPIENT"; echo $? > "$st/age"; } > "$tmp" || true
else
  { dump; echo $? > "$st/dump"; } \
    | { gzip -9; echo $? > "$st/gzip"; } > "$tmp" || true
fi

# Every stage must have run AND exited 0 — a missing status file means the
# stage was killed.
for stage in dump gzip ${encrypt:+age}; do
  code="$(cat "$st/$stage" 2>/dev/null || echo missing)"
  [ "$code" = "0" ] || fail "$stage exited with status $code — dump discarded"
done

# Verify the archive before it replaces anything.
if [ "$encrypt" = "age" ]; then
  head -c 21 "$tmp" | grep -q '^age-encryption.org/v1' || fail "encrypted dump has no age header"
  # Optional full check when an identity is available on this host (normally
  # the private key is kept OFF the server; restore drills cover that case).
  if [ -n "${BACKUP_AGE_VERIFY_IDENTITY:-}" ]; then
    age -d -i "$BACKUP_AGE_VERIFY_IDENTITY" "$tmp" | gzip -dc | tail -c 4096 \
      | grep -q 'PostgreSQL database dump complete' || fail "decrypt test did not find the end-of-dump marker"
  fi
else
  gzip -t "$tmp" 2>/dev/null || fail "gzip integrity test failed — dump truncated"
  gzip -dc "$tmp" | tail -c 4096 | grep -q 'PostgreSQL database dump complete' \
    || fail "end-of-dump marker missing — dump truncated"
fi

# Atomically rename so a partial file is never picked up by retention or
# remote sync. Also fail loud if the dump produced 0 bytes.
size="$(wc -c < "$tmp" | tr -d ' ')"
if [ "$size" -lt 1024 ]; then
  echo "[backup] FAIL: dump is ${size} bytes (sanity threshold 1024)"
  exit 1
fi
mv "$tmp" "$target"
echo "[backup] wrote ${size} bytes"

# Optional off-site shipping. Errors here don't fail the local backup.
if [ -n "${BACKUP_REMOTE_HOOK:-}" ]; then
  echo "[backup] shipping to remote via hook"
  if ! "$BACKUP_REMOTE_HOOK" "$target"; then
    echo "[backup] WARN: remote hook exited non-zero — local copy is fine"
  fi
fi

# Retention. Two independent rotations: daily-* and weekly-*.
prune() {
  glob="$1"
  keep="$2"
  # ls -1t newest-first; tail+N drops everything past the keep limit.
  files="$(ls -1t "$BACKUP_DIR"/$glob 2>/dev/null || true)"
  [ -z "$files" ] && return 0
  echo "$files" | awk -v k="$keep" 'NR>k { print }' | while IFS= read -r f; do
    [ -n "$f" ] && rm -f -- "$f" && echo "[backup] pruned $(basename "$f")"
  done
}

prune "daily-*.sql.gz*" "$DAILY_KEEP"
prune "weekly-*.sql.gz*" "$WEEKLY_KEEP"

echo "[backup] done"
