#!/usr/bin/env bash
# Post-deploy smoke test, run from your machine through the real public path
# (Cloudflare -> nginx -> app), so it catches proxy problems that a check
# against 127.0.0.1:3000 cannot — like the 502 nginx returned on sign-up when
# the app's response headers outgrew nginx's default buffer.
#
#   infra/smoke.sh                      # https://thestoro.com
#   SITE=https://staging.x infra/smoke.sh
#
# Exits non-zero on the first page that is 5xx or not the expected status.
set -uo pipefail
SITE=${SITE:-https://thestoro.com}
fail=0

check() { # path expected-status-regex
  local code
  code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$SITE$1")
  if [[ "$code" =~ ^($2)$ ]]; then
    printf '  ok   %-34s %s\n' "$1" "$code"
  else
    printf '  FAIL %-34s %s (want %s)\n' "$1" "$code" "$2"; fail=1
  fi
}

echo "==> smoke test $SITE"
check /readyz               200
check /                     "30[0-9]"
check /ar/welcome           200
check /en/welcome           200
check /ar/signup            200
check "/ar/signup?plan=m6"  200
check /ar/login             200
check "/ar/login?plan=m12"  200
check /ar/forgot-password   200
check /billing              "30[0-9]"   # anonymous -> login
check /admin/login          200
check /api/plans            200
check /pay/does-not-exist   "200|404"

# The page HTML must reference its JS/CSS bundle and that bundle must load.
asset=$(curl -s -m 20 "$SITE/ar/welcome" | grep -oE '/_next/static/[^"]+\.js' | head -1)
if [ -n "$asset" ]; then check "$asset" 200; else echo "  FAIL no /_next/static asset in page"; fail=1; fi

# Sign-in must redirect back to the public site. Without AUTH_URL, Auth.js
# builds its redirect from the container (https://0.0.0.0:3000/...) and every
# web login dies with "Failed to fetch" (shipped once, 2026-12-01).
jar=$(mktemp)
csrf=$(curl -s -m 15 -c "$jar" -b "$jar" "$SITE/api/auth/csrf" | sed -n 's/.*"csrfToken":"\([^"]*\)".*/\1/p')
authloc=$(curl -s -m 15 -o /dev/null -D - -c "$jar" -b "$jar" -X POST \
  -H "content-type: application/x-www-form-urlencoded" -H "origin: $SITE" \
  --data-urlencode "csrfToken=$csrf" --data-urlencode "email=smoke-test@example.com" \
  --data-urlencode "password=not-a-real-password" "$SITE/api/auth/callback/credentials" \
  | tr -d '\r' | awk -F': ' 'tolower($1)=="location"{print $2}')
rm -f "$jar"
if [[ "$authloc" == "$SITE"/* ]]; then echo "  ok   sign-in redirect stays on $SITE"
else echo "  FAIL sign-in redirects to: ${authloc:-<none>}"; fail=1; fi

# HTTP must upgrade to HTTPS.
loc=$(curl -sI -m 15 "${SITE/https:/http:}/ar/login" | tr -d '\r' | awk -F': ' 'tolower($1)=="location"{print $2}')
[[ "$loc" == https://* ]] && echo "  ok   http -> https" || { echo "  FAIL http does not redirect to https ($loc)"; fail=1; }

exit $fail
