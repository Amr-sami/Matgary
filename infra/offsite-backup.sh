#!/usr/bin/env bash
# Off-site copy of Storo backups to Cloudflare R2 (bucket: storo-backups).
# Runs on the VPS host every night at 03:15 UTC from the storo-offsite timer,
# 45 min after the backup container writes its pg_dump (02:30).
#
# What goes up:
#   db/<name>.sql.gz            every local dump not yet uploaded
#   uploads/uploads-<date>.tgz  product / team photos + receipt logos
#                               (Sundays, and on the first run)
#
# Credentials: /etc/storo/r2.env (root-only). The R2 token can only read and
# write objects in this one bucket and only from this server's IP.
# Old objects are removed by the bucket's lifecycle rule in Cloudflare, not here.
# Uses curl's built-in S3 signing (--aws-sigv4), so nothing extra is installed.
# -4: the R2 token is locked to this server's IPv4 address; over IPv6 R2 says 403.
set -euo pipefail

. /etc/storo/r2.env
APP_DIR=/opt/storo
STATE=/var/lib/storo-offsite
mkdir -p "$STATE"
touch "$STATE/uploaded.txt"

put() { # local-file remote-key
  curl -4 -sS --fail --retry 3 --retry-delay 5 \
    --aws-sigv4 "aws:amz:auto:s3" --user "$R2_ACCESS_KEY_ID:$R2_SECRET_ACCESS_KEY" \
    -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
    -T "$1" "$R2_ENDPOINT/$R2_BUCKET/$2" -o /dev/null
  # confirm it is really there with the same size
  local remote
  remote=$(curl -4 -sS --fail -I --aws-sigv4 "aws:amz:auto:s3" --user "$R2_ACCESS_KEY_ID:$R2_SECRET_ACCESS_KEY" \
    -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
    "$R2_ENDPOINT/$R2_BUCKET/$2" | tr -d '\r' | awk -F': ' 'tolower($1)=="content-length"{print $2}')
  [ "$remote" = "$(stat -c %s "$1")" ] || { echo "size mismatch for $2 (remote=$remote)"; return 1; }
  echo "uploaded $2 ($(numfmt --to=iec "$remote"))"
}

n=0
# *.sql.gz.age: dumps encrypted by backup.sh (BACKUP_AGE_RECIPIENT) — R2 then
# only ever holds ciphertext. Plain *.sql.gz are shipped until that is set.
for f in $(ls -tr "$APP_DIR"/backups/*.sql.gz "$APP_DIR"/backups/*.sql.gz.age 2>/dev/null); do
  name=$(basename "$f")
  grep -qxF "$name" "$STATE/uploaded.txt" && continue
  put "$f" "db/$name"
  echo "$name" >> "$STATE/uploaded.txt"
  n=$((n + 1))
done

if [ "$(date -u +%u)" = 7 ] || [ ! -f "$STATE/uploads-done" ] || [ "${FORCE_UPLOADS:-0}" = 1 ]; then
  vol=$(docker volume inspect -f '{{.Mountpoint}}' storo_matgary_uploads 2>/dev/null || true)
  if [ -n "$vol" ] && [ -d "$vol" ]; then
    tgz=$(mktemp --suffix=.tgz)
    tar -czf "$tgz" -C "$vol" .
    put "$tgz" "uploads/uploads-$(date -u +%F).tgz"
    rm -f "$tgz"
    date -u +%F > "$STATE/uploads-done"
  fi
fi

# Heartbeat read by storo-monitor: alerts if this goes stale.
date -u +%s > "$STATE/last-success"
logger -t storo-offsite "ok: $n new database dump(s) shipped"
echo "done: $n new dump(s)"
