#!/usr/bin/env bash
# Runnable check for scripts/ringo-watchdog.sh:   bash scripts/ringo-watchdog.test.sh
#
# The watchdog restarts production unattended, so every branch of its decision is
# asserted here against a fake /health server and a fake pm2 — nothing real is touched.
# Needs python3 (for the fake server) and curl. Safe to run anywhere, including the EC2 box.
#
# What it proves:
#   healthy        → writes nothing, calls nothing, no stderr on a first run
#   down / frozen  → restarts only on the 3rd consecutive failure, after capturing evidence
#   recovered      → logs "RECOVERED by restart"
#   Redis degraded → warns once, NEVER restarts
#   503 + DB down  → logs a database outage, NEVER restarts the API
#   503 + DB up    → wedged pool → restarts
#   budget         → at most 3 restarts/hour, then STOP — even when pm2 restart itself fails
#   concurrency    → two copies at once (a duplicated crontab line) act ONCE, not twice
#                    — runs only where flock exists, i.e. on the Linux box
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WD="$HERE/ringo-watchdog.sh"
T="$(mktemp -d)"
PORT=39123
PY="$(command -v python3 || command -v python)"
[ -n "$PY" ] || { echo "python3 is required for the fake /health server"; exit 2; }

mkdir -p "$T/bin" "$T/logs"
cat > "$T/health.py" <<'PY'
import http.server, sys, time
MODE = sys.argv[2]
BODIES = {
  'ok':    (200, '{"status":"ok","db":"ok","redis":"ok","ts":1}'),
  'redis': (200, '{"status":"ok","db":"ok","redis":"reconnecting","ts":1}'),
  '503':   (503, '{"status":"degraded","error":"timeout exceeded when trying to connect"}'),
  # Answers slowly, so two watchdogs started together genuinely overlap.
  'slow503': (503, '{"status":"degraded","error":"slow"}'),
}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        m = open(MODE).read().strip()
        if m == 'slow503': time.sleep(3)
        c, b = BODIES[m]
        self.send_response(c); self.send_header('Content-Type', 'application/json'); self.end_headers()
        self.wfile.write(b.encode())
# Threading, so concurrent watchdogs are not serialised by the fake server itself.
http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
PY
fake_pm2() {   # $1 = exit code for `pm2 restart`, $2 = exit code for `pm2 start` (default 0)
  printf '#!/usr/bin/env bash\necho "pm2 $*" >> "$PM2_CALLS"\n[ "$1" = restart ] && exit %s\n[ "$1" = start ] && exit %s\nexit 0\n' \
    "$1" "${2:-0}" > "$T/bin/pm2"
  chmod +x "$T/bin/pm2"
}
fake_pm2 0
echo ok > "$T/mode"
"$PY" "$T/health.py" "$PORT" "$T/mode" & SRV=$!
# Never leave the fake server running, whatever happens below.
trap 'kill "$SRV" 2>/dev/null; rm -rf "$T"' EXIT
sleep 1

: > "$T/ecosystem.config.js"   # the fallback only needs it to exist
export PM2_CALLS="$T/pm2calls" RINGO_LOG_DIR="$T/logs" RINGO_ENV_FILE="$T/none.env" \
       RINGO_ECOSYSTEM="$T/ecosystem.config.js"
LOG="$T/logs/watchdog.log"
UP="http://127.0.0.1:$PORT/health"
DOWN="http://127.0.0.1:39999/health"
run()   { PATH="$T/bin:$PATH" RINGO_HEALTH_URL="$1" bash "$WD"; }
reset() { rm -rf "$T/logs"; mkdir -p "$T/logs"; : > "$LOG"; : > "$PM2_CALLS"; }
pass=0; fail=0
ok() { if eval "$2"; then pass=$((pass+1)); echo "  ok    $1"; else fail=$((fail+1)); echo "  FAIL  $1"; fi; }

echo "healthy"; reset; echo ok > "$T/mode"
err=$(run "$UP" 2>&1); run "$UP"
ok "no stderr on the very first run"    '[ -z "$err" ]'
ok "writes nothing"                     '[ ! -s "$LOG" ]'
ok "calls nothing"                      '[ ! -s "$PM2_CALLS" ]'

echo "down / frozen"; reset
run "$DOWN"; ok "1 failure: no restart"  '! grep -q "pm2 restart" "$PM2_CALLS"'
run "$DOWN"; ok "2 failures: no restart" '! grep -q "pm2 restart" "$PM2_CALLS"'
run "$DOWN"; ok "3 failures: restarts"   'grep -q "pm2 restart ringo-backend" "$PM2_CALLS"'
ok "captures error log first"            'grep -q "pm2 logs ringo-backend --err" "$PM2_CALLS"'
ok "records the process state"           'grep -q "process:" "$LOG"'
ok "keeps pm2's status table out of the log" '! grep -q "┌────" "$LOG"'
run "$UP";   ok "logs RECOVERED by restart" 'grep -q "RECOVERED by restart" "$LOG"'
ok "duration has seconds, not floored minutes" 'grep -qE "RECOVERED by restart — [0-9]+m[0-9]{2}s" "$LOG"'

echo "Redis degraded"; reset; echo redis > "$T/mode"
for _ in 1 2 3 4; do run "$UP"; done
ok "warns exactly once"                  '[ "$(grep -c "Redis not ok" "$LOG")" -eq 1 ]'
ok "never restarts for Redis"            '! grep -q "pm2 restart" "$PM2_CALLS"'
echo ok > "$T/mode"; run "$UP"
ok "logs Redis recovered"                'grep -q "Redis recovered" "$LOG"'

echo "503 with the database DOWN"; reset; echo 503 > "$T/mode"
printf '#!/usr/bin/env bash\nexit 1\n' > "$T/bin/pg_isready"; chmod +x "$T/bin/pg_isready"
for _ in 1 2 3 4; do run "$UP"; done
ok "reports a database outage"           'grep -q "database outage" "$LOG"'
ok "does NOT restart the API"            '! grep -q "pm2 restart" "$PM2_CALLS"'

echo "503 with the database UP"; reset
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/pg_isready"
for _ in 1 2 3; do run "$UP"; done
ok "reports a wedged pool"               'grep -q "pool likely wedged" "$LOG"'
ok "restarts the API"                    'grep -q "pm2 restart ringo-backend" "$PM2_CALLS"'
rm -f "$T/bin/pg_isready"; echo ok > "$T/mode"

echo "restart budget"; reset
for _ in $(seq 1 15); do run "$DOWN"; done
ok "at most 3 restarts an hour"          '[ "$(grep -c "pm2 restart" "$PM2_CALLS")" -eq 3 ]'
ok "then STOPs for a human"              'grep -q "STOP" "$LOG"'

echo "process MISSING from pm2's list (the 2026-10-23 outage)"; reset; fake_pm2 1 0
# restart fails ("not found") but start works — exactly an empty pm2 list after `pm2 update`.
for _ in 1 2 3; do run "$DOWN"; done
ok "tries restart first"                 'grep -q "pm2 restart ringo-backend" "$PM2_CALLS"'
ok "falls back to starting from ecosystem" 'grep -q "pm2 start .*ecosystem.config.js --only ringo-backend" "$PM2_CALLS"'
ok "saves the list so a reboot keeps it" 'grep -q "^pm2 save" "$PM2_CALLS"'
ok "says why in the log"                 'grep -q "was not in pm2.s list" "$LOG"'
ok "is not logged as a failure"          '! grep -q "ERR " "$LOG"'
fake_pm2 0

echo "budget when pm2 itself is broken (restart AND start fail)"; reset; fake_pm2 1 1
for _ in $(seq 1 15); do run "$DOWN"; done
ok "logs the pm2 failure"                'grep -q "ERR   pm2 restart failed" "$LOG"'
ok "failed attempts still count"         '[ "$(grep -c "pm2 restart" "$PM2_CALLS")" -eq 3 ]'
ok "still reaches STOP"                  'grep -q "STOP" "$LOG"'
fake_pm2 0

echo "concurrency (duplicated crontab line)"
if command -v flock >/dev/null 2>&1; then
  reset; fake_pm2 0; echo slow503 > "$T/mode"
  printf '#!/usr/bin/env bash
exit 0
' > "$T/bin/pg_isready"; chmod +x "$T/bin/pg_isready"
  # Two failures already on the books: the NEXT failed check is the one that restarts.
  echo "2 $(date +%s) 0" > "$T/logs/.watchdog-state"
  run "$UP" & a=$!; run "$UP" & b=$!; wait "$a" "$b"
  ok "two copies at once restart ONCE"   '[ "$(grep -c "pm2 restart" "$PM2_CALLS")" -eq 1 ]'
  ok "the failure is counted once"       '[ "$(grep -c "FAIL  check 3/3" "$LOG")" -eq 1 ]'
  rm -f "$T/bin/pg_isready"; echo ok > "$T/mode"
else
  echo "  skip  flock not available here (runs on the Linux box)"
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
