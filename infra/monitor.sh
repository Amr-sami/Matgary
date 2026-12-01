#!/usr/bin/env bash
# Production watchdog — runs every 5 min from a systemd timer (storo-monitor).
#
# Emails ALERT_TO when any of these show up since the previous run:
#   - https://thestoro.com/readyz is not 200 (app, Postgres or Redis down)
#   - nginx answered 5xx to a real visitor (e.g. the "upstream sent too big
#     header" 502 on sign-up that shipped once)
#   - nginx logged an upstream error (connect refused, too big header, timeout)
#   - a container is not running / not healthy
#
# Mail goes out through the same SMTP mailbox the app uses (apps/web/.env).
# One email per run at most, and an identical problem is re-sent at most once
# an hour, so a long outage does not flood the inbox.
set -uo pipefail

APP_DIR=/opt/storo
ENV_FILE=$APP_DIR/apps/web/.env
STATE_DIR=/var/lib/storo-monitor
SITE=${SITE:-https://thestoro.com}
mkdir -p "$STATE_DIR"

envget() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
SMTP_HOST=$(envget SMTP_HOST); SMTP_PORT=$(envget SMTP_PORT)
SMTP_USER=$(envget SMTP_USER); SMTP_PASS=$(envget SMTP_PASS)
ALERT_TO=${ALERT_TO:-$(envget ALERT_TO)}; ALERT_TO=${ALERT_TO:-$SMTP_USER}

problems=()

# 1. readiness through the public path (Cloudflare -> nginx -> app)
code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$SITE/readyz" || echo 000)
[ "$code" = "200" ] || problems+=("readyz returned $code")

# 2. containers
for c in matgary-app matgary-postgres matgary-redis matgary-cron matgary-backup; do
  st=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$c" 2>/dev/null || echo missing)
  case "$st" in running*unhealthy*|missing|exited*|restarting*|dead*) problems+=("container $c: $st");; esac
done

# 2b. capacity: disk, memory, CPU load (thresholds can be tuned via env)
disk=$(df --output=pcent / | tail -1 | tr -dc 0-9)
[ "$disk" -ge "${DISK_MAX:-80}" ] && problems+=("disk ${disk}% full")
mem=$(free | awk '/^Mem:/{printf "%d", ($2-$7)*100/$2}')
[ "$mem" -ge "${MEM_MAX:-90}" ] && problems+=("memory ${mem}% used")
cores=$(nproc); load=$(cut -d' ' -f2 /proc/loadavg)   # 5-min average
awk -v l="$load" -v c="$cores" 'BEGIN{exit !(l > c*1.5)}' && problems+=("CPU overloaded: load $load on $cores cores")

# 2c. nightly database backup must be < 26 h old
newest=$(ls -t "$APP_DIR"/backups/*.sql.gz 2>/dev/null | head -1)
if [ -z "$newest" ]; then problems+=("no database backup found")
elif [ $(( $(date +%s) - $(stat -c %Y "$newest") )) -gt 93600 ]; then problems+=("last database backup is older than 26h: $(basename "$newest")"); fi

# 2c'. off-site copy to Cloudflare R2 must have succeeded in the last 26 h
if [ -f /etc/storo/r2.env ]; then
  ok=$(cat /var/lib/storo-offsite/last-success 2>/dev/null || echo 0)
  [ $(( $(date +%s) - ok )) -gt 93600 ] && problems+=("off-site backup to R2 has not succeeded in 26h (journalctl -u storo-offsite)")
fi

# 2d. HTTPS certificate must have > 14 days left (certbot renews at 30)
end=$(echo | openssl s_client -connect 127.0.0.1:443 -servername thestoro.com 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$end" ] && [ $(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 )) -lt 14 ]; then problems+=("HTTPS certificate expires $end"); fi

# 3. new nginx 5xx + upstream errors since last run (byte offsets survive rotation)
scan() { # file statefile -> prints new lines
  local f=$1 sf=$2 size last
  [ -f "$f" ] || return 0
  size=$(stat -c %s "$f"); last=$(cat "$sf" 2>/dev/null || echo 0)
  [ "$size" -lt "$last" ] && last=0          # rotated
  echo "$size" > "$sf"
  tail -c +$((last + 1)) "$f" | head -c 2000000
}
new5xx=$(scan /var/log/nginx/access.log "$STATE_DIR/access.off" | awk '$9 ~ /^5/' | grep -v ' "curl/' )
newerr=$(scan /var/log/nginx/error.log "$STATE_DIR/error.off" | grep -E '\[(error|crit|alert|emerg)\]')
[ -n "$new5xx" ] && problems+=("nginx 5xx to visitors: $(echo "$new5xx" | wc -l)")
[ -n "$newerr" ] && problems+=("nginx upstream errors: $(echo "$newerr" | wc -l)")

[ ${#problems[@]} -eq 0 ] && { rm -f "$STATE_DIR/last-alert"; exit 0; }

# de-duplicate: same problem set -> at most once an hour
sig=$(printf '%s\n' "${problems[@]}" | sed 's/[0-9]\+//g' | sha1sum | cut -c1-12)
if [ -f "$STATE_DIR/last-alert" ]; then
  read -r psig pts < "$STATE_DIR/last-alert"
  [ "$psig" = "$sig" ] && [ $(( $(date +%s) - pts )) -lt 3600 ] && exit 0
fi
echo "$sig $(date +%s)" > "$STATE_DIR/last-alert"

body=$(mktemp)
{
  echo "From: Storo Monitor <$SMTP_USER>"
  echo "To: $ALERT_TO"
  echo "Subject: [Storo ALERT] $(hostname): ${problems[0]}"
  echo "Content-Type: text/plain; charset=utf-8"
  echo
  echo "Time (UTC): $(date -u '+%F %T')"
  printf -- '- %s\n' "${problems[@]}"
  echo
  [ -n "$new5xx" ] && { echo "== nginx 5xx (last 20) =="; echo "$new5xx" | tail -20 | cut -c1-300; echo; }
  [ -n "$newerr" ] && { echo "== nginx errors (last 20) =="; echo "$newerr" | tail -20 | cut -c1-400; echo; }
  echo "== app log (last 30 lines) =="
  docker logs --tail 30 matgary-app 2>&1 | cut -c1-300
} > "$body"

curl -s --ssl-reqd --url "smtps://$SMTP_HOST:${SMTP_PORT:-465}" \
  --user "$SMTP_USER:$SMTP_PASS" --mail-from "$SMTP_USER" --mail-rcpt "$ALERT_TO" \
  --upload-file "$body" || echo "monitor: alert email failed" >&2
logger -t storo-monitor "ALERT: ${problems[*]}"
rm -f "$body"
