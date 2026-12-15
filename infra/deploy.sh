#!/usr/bin/env bash
# Ship the committed code (HEAD) to the VPS and restart the stack.
#
#   STORO_HOST=1.2.3.4 infra/deploy.sh
#
# APP_TAG is also written to the server's .env, so a manual
# `docker compose up -d app` starts THIS build, not the stale `latest` image
# (that rolled production back once, 2026-12-01).
#
# Only committed files go up (git archive), so a half-finished local edit
# never reaches production. The server keeps its own apps/web/.env, which is
# not in git and is never overwritten here.
set -euo pipefail

HOST="${STORO_HOST:?set STORO_HOST to the VPS IP}"
KEY="${STORO_KEY:-$HOME/.ssh/storo_vps_ed25519}"
SSH=(ssh -i "$KEY" -o StrictHostKeyChecking=accept-new "deploy@$HOST")
COMPOSE="docker compose -f docker-compose.prod.yml"
# STORO_REF=$(git stash create) ships tracked uncommitted edits as a one-off.
REF="${STORO_REF:-HEAD}"
SHA="$(git rev-parse --short "$REF")"

# Remember where nginx's error log ends, so the checks below only look at
# errors this deploy caused.
ERR_OFF=$("${SSH[@]}" "sudo stat -c %s /var/log/nginx/error.log 2>/dev/null || echo 0")

echo "==> uploading $SHA"
git archive --format=tar "$REF" | "${SSH[@]}" "mkdir -p /opt/storo && tar -x -C /opt/storo && echo $SHA > /opt/storo/REVISION"

# L-B1: migrations take ACCESS EXCLUSIVE locks. migrate.ts sets lock_timeout
# and retries, so it never queues live traffic behind it for long; for a
# batch that locks many hot tables (e.g. 0081-0085) set STORO_MIGRATE_DRAINED=1
# to stop the app and cron first (a short maintenance window; the old
# container is replaced right after anyway). MIGRATION_LOCK_TIMEOUT_MS /
# MIGRATION_LOCK_RETRIES are passed through when set.
DRAIN=""
if [ "${STORO_MIGRATE_DRAINED:-0}" = "1" ]; then
  DRAIN="$COMPOSE stop app cron && "
fi
MIG_ENV=""
for v in MIGRATION_LOCK_TIMEOUT_MS MIGRATION_LOCK_RETRIES MIGRATION_STATEMENT_TIMEOUT_MS; do
  if [ -n "${!v:-}" ]; then
    [[ "${!v}" =~ ^[0-9]+$ ]] || { echo "$v must be a number"; exit 1; }
    MIG_ENV="$MIG_ENV -e $v=${!v}"
  fi
done

echo "==> building and migrating${DRAIN:+ (app drained)}"
"${SSH[@]}" "cd /opt/storo && export APP_TAG=$SHA GIT_SHA=$SHA && \
  $COMPOSE build app migrate && \
  $COMPOSE up -d postgres redis && \
  ${DRAIN}$COMPOSE run --rm$MIG_ENV migrate && \
  sed -i '/^APP_TAG=/d' .env && echo APP_TAG=$SHA >> .env"

# Zero downtime: a standby container of the NEW build answers on 3001 (the
# nginx upstream's backup, infra/nginx/storo.conf) while the main container
# is recreated, so requests during the swap go to the standby instead of
# failing. Skipped when the app was drained for the migration.
STANDBY=matgary-app-standby
if [ -z "$DRAIN" ]; then
  echo "==> starting standby on :3001"
  "${SSH[@]}" "cd /opt/storo && export APP_TAG=$SHA GIT_SHA=$SHA && \
    docker rm -f $STANDBY >/dev/null 2>&1 || true; \
    $COMPOSE run -d --rm --no-deps --name $STANDBY -p 127.0.0.1:3001:3000 app >/dev/null"
  STANDBY_UP=0
  for i in $(seq 1 45); do
    if "${SSH[@]}" "curl -fsS http://127.0.0.1:3001/readyz >/dev/null"; then STANDBY_UP=1; break; fi
    sleep 2
  done
  if [ "$STANDBY_UP" -ne 1 ]; then
    echo "standby did not become ready; continuing with a plain restart"
    "${SSH[@]}" "docker rm -f $STANDBY >/dev/null 2>&1 || true"
  fi
fi

"${SSH[@]}" "cd /opt/storo && export APP_TAG=$SHA GIT_SHA=$SHA && \
  $COMPOSE up -d app cron backup"

echo "==> waiting for /readyz"
for i in $(seq 1 30); do
  if "${SSH[@]}" "curl -fsS http://127.0.0.1:3000/readyz >/dev/null"; then
    echo "app ready: $SHA"
    # The main container answers again. nginx keeps routing to the standby
    # for up to fail_timeout (30 s, infra/nginx/storo.conf) after a failed
    # try on :3000, so keep it alive past that, then remove it.
    [ -n "$DRAIN" ] || sleep 35
    "${SSH[@]}" "docker stop -t 20 $STANDBY >/dev/null 2>&1 || true; docker image prune -f >/dev/null"
    SMOKE_OK=0
    "$(dirname "$0")/smoke.sh" || SMOKE_OK=1
    # Upstream errors nginx logged while the smoke test ran = broken proxying
    # even if every status looked fine (e.g. "upstream sent too big header").
    # Ignored: live SSE streams (/api/notifications/stream) cut when the old
    # container stops — expected on every restart while someone is online.
    NEW_ERR=$("${SSH[@]}" "sudo tail -c +$((ERR_OFF + 1)) /var/log/nginx/error.log | grep -E 'upstream|\\[(crit|alert|emerg)\\]' | grep -v 'Connection refused' | grep -v 'Connection reset by peer) while reading response header from upstream' | grep -v 'prematurely closed connection.*/api/notifications/stream' || true")
    if [ -n "$NEW_ERR" ]; then echo "nginx errors during deploy:"; echo "$NEW_ERR" | tail -10; SMOKE_OK=1; fi
    if [ "$SMOKE_OK" -ne 0 ]; then echo "DEPLOY FAILED SMOKE TEST: $SHA"; exit 1; fi
    echo "live: $SHA"
    exit 0
  fi
  sleep 4
done
echo "app did not become ready — check: ssh deploy@$HOST 'cd /opt/storo && $COMPOSE logs --tail=100 app'"
exit 1
