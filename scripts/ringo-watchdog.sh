#!/usr/bin/env bash
# RINGO watchdog — restarts the API when it is ALIVE BUT NOT ANSWERING.
#
# pm2 already restarts a process that crashes. What it cannot see is a process that is
# still running but has stopped serving — a wedged DB pool, a blocked event loop. To pm2
# that looks healthy forever. This asks the API the question a user would: does /health
# answer? Run every minute from cron (scripts/recovery-setup.sh installs it).
#
# ── LOGS, DOES NOT ALERT ─────────────────────────────────────────────────────
# Nothing leaves the box. Every state change and every action goes to $LOG, with enough
# context (pm2 state + the last error lines) to work out afterwards what happened:
#   tail -f ~/ringo-logs/watchdog.log
# A healthy minute writes nothing, so the log is a list of incidents, not noise.
#
# ── WHEN IT RESTARTS, AND WHEN IT DELIBERATELY DOES NOT ──────────────────────
#   no answer / timeout        → the API itself is stuck → restart (after FAILS_BEFORE_RESTART)
#   503, but Postgres is up    → the API's own pool is wedged → restart
#   503, and Postgres is DOWN  → LOG ONLY. Restarting the API cannot fix a dead database;
#                                it would only add a crash loop on top of the real outage.
#   200 but Redis not 'ok'     → LOG ONLY. ioredis reconnects by itself; SSE degrades, the
#                                API keeps serving. /health returns 200 here, which is why
#                                this reads the body and does not trust the status code.
#
# A restart budget stops it fighting a problem a restart cannot fix: more than
# MAX_RESTARTS_PER_HOUR and it stops, and logs that a human is needed.
set -uo pipefail

APP="ringo-backend"
HEALTH_URL="${RINGO_HEALTH_URL:-http://127.0.0.1:3000/health}"   # direct, not via nginx
TIMEOUT_SEC=8
FAILS_BEFORE_RESTART=3          # 3 consecutive minutes — one slow request is not an outage
MAX_RESTARTS_PER_HOUR=3

LOG_DIR="${RINGO_LOG_DIR:-$HOME/ringo-logs}"
LOG="$LOG_DIR/watchdog.log"
STATE="$LOG_DIR/.watchdog-state"     # "<consecutive fails> <incident start epoch> <restart pending 0|1>"
RESTARTS="$LOG_DIR/.watchdog-restarts"
ENV_FILE="${RINGO_ENV_FILE:-/home/ubuntu/Ringo/backend/.env}"

mkdir -p "$LOG_DIR"
# cron runs with a bare PATH; pm2 is usually under the npm global prefix.
export PATH="$PATH:/usr/local/bin:/usr/bin:$HOME/.npm-global/bin"

now()  { date '+%Y-%m-%d %H:%M:%S %Z'; }
log()  { echo "[$(now)] $*" >> "$LOG"; }

# Keep the log bounded without needing logrotate: past 5 MB, keep the newest half.
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 5242880 ]; then
  tail -c 2621440 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

# Guarded, not `< "$STATE" 2>/dev/null`: an input redirect fails BEFORE the 2>/dev/null
# applies, so the very first run printed an error — which cron mails to the user.
[ -f "$STATE" ] && read -r fails since pending < "$STATE"
fails=${fails:-0}; since=${since:-0}; pending=${pending:-0}

# ── Ask ──────────────────────────────────────────────────────────────────────
body=$(curl -s --max-time "$TIMEOUT_SEC" -w $'\n%{http_code}' "$HEALTH_URL" 2>/dev/null)
code=$(printf '%s' "$body" | tail -n1)
body=$(printf '%s' "$body" | sed '$d')

problem=""
restartable=0
if [ -z "$code" ] || [ "$code" = "000" ]; then
  problem="no answer within ${TIMEOUT_SEC}s (process down or frozen)"
  restartable=1
elif [ "$code" = "503" ]; then
  # Is it the database, or the API's own pool? Only the latter is ours to fix.
  pghost=$(grep -E '^PGHOST=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"' \r" | cut -d'#' -f1)
  pgport=$(grep -E '^PGPORT=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"' \r" | cut -d'#' -f1)
  if command -v pg_isready >/dev/null 2>&1 \
     && ! pg_isready -q -h "${pghost:-localhost}" -p "${pgport:-5432}" -t 5; then
    problem="503 and Postgres at ${pghost:-localhost} is NOT accepting connections — database outage, not restarting the API"
  else
    problem="503 degraded while Postgres is up — API pool likely wedged: $body"
    restartable=1
  fi
elif [ "$code" != "200" ]; then
  problem="unexpected HTTP $code: $body"
  restartable=1
elif ! printf '%s' "$body" | grep -q '"status":"ok"'; then
  problem="200 but status not ok: $body"
  restartable=1
fi

# Redis is reported separately: it is never a reason to restart.
if [ "$code" = "200" ] && ! printf '%s' "$body" | grep -q '"redis":"ok"'; then
  if [ ! -f "$LOG_DIR/.redis-warned" ]; then
    log "WARN  Redis not ok ($body) — API still serving; live updates (SSE) may be delayed. Not restarting."
    touch "$LOG_DIR/.redis-warned"
  fi
elif [ "$code" = "200" ] && [ -f "$LOG_DIR/.redis-warned" ]; then
  log "OK    Redis recovered"
  rm -f "$LOG_DIR/.redis-warned"
fi

# ── Healthy ──────────────────────────────────────────────────────────────────
if [ -z "$problem" ]; then
  mins=$(( ( $(date +%s) - since ) / 60 ))
  if [ "$pending" -eq 1 ]; then
    # The line you look for after a test: proof the restart actually fixed it.
    log "OK    RECOVERED by restart — incident lasted ~${mins} min"
  elif [ "$fails" -gt 0 ]; then
    log "OK    recovered on its own after $fails failed check(s), ~${mins} min"
  fi
  echo "0 0 0" > "$STATE"
  exit 0
fi

# ── Unhealthy ────────────────────────────────────────────────────────────────
# A failure right after our own restart is the SAME incident — keep its start time.
[ "$fails" -eq 0 ] && [ "$pending" -eq 0 ] && since=$(date +%s)
fails=$((fails + 1))
echo "$fails $since $pending" > "$STATE"
log "FAIL  check $fails/$FAILS_BEFORE_RESTART — $problem"

[ "$restartable" -eq 1 ] || exit 0
[ "$fails" -ge "$FAILS_BEFORE_RESTART" ] || exit 0

# Restart budget: drop entries older than an hour, then count.
cutoff=$(( $(date +%s) - 3600 ))
touch "$RESTARTS"
awk -v c="$cutoff" '$1 >= c' "$RESTARTS" > "$RESTARTS.tmp" && mv "$RESTARTS.tmp" "$RESTARTS"
recent=$(wc -l < "$RESTARTS" | tr -d ' ')
if [ "$recent" -ge "$MAX_RESTARTS_PER_HOUR" ]; then
  log "STOP  $recent restarts in the last hour and still failing — a restart is not fixing this. Leaving it for a human. Last error lines:"
  pm2 logs "$APP" --err --lines 30 --nostream >> "$LOG" 2>&1
  exit 0
fi

# Capture the evidence BEFORE the restart wipes the process state.
log "ACT   restarting $APP (restart $((recent + 1))/$MAX_RESTARTS_PER_HOUR this hour). State before restart:"
pm2 describe "$APP" 2>/dev/null | grep -E 'status|restarts|uptime|memory|heap' >> "$LOG" 2>&1
pm2 logs "$APP" --err --lines 20 --nostream >> "$LOG" 2>&1

# Counted as an ATTEMPT, before running it. Counting only successes meant a pm2 that
# could not restart at all (wrong user, not on PATH) never used up the budget — so it
# never reached STOP and retried every few minutes forever.
date +%s >> "$RESTARTS"
if pm2 restart "$APP" --update-env >> "$LOG" 2>&1; then
  log "ACT   restart issued — next check will confirm"
else
  log "ERR   pm2 restart failed — is pm2 running as this user? (crontab user: $(whoami))"
fi
# fails back to 0 so it gets a full FAILS_BEFORE_RESTART window to come up; pending=1
# so the next healthy check logs "RECOVERED by restart" instead of saying nothing.
echo "0 $since 1" > "$STATE"
