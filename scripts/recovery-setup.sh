#!/usr/bin/env bash
# RINGO — one-time recovery setup on the EC2 box.
#
#   sudo bash /home/ubuntu/Ringo/scripts/recovery-setup.sh
#
# Run it as the SAME user that owns the pm2 processes — the one whose `pm2 list` shows
# ringo-backend. aws-deploy.sh runs under sudo, so on this box that is normally root.
# Re-runnable: every step checks before it acts.
#
# What it sets up — each layer covers a failure the one before cannot see:
#   1. pm2 from ecosystem.config.js   crash → restart, with backoff; memory leak → restart
#   2. pm2 startup                    server reboot → all three processes come back
#   3. pm2-logrotate                  logs cannot fill the disk and take everything down
#   4. watchdog (cron, every minute)  alive-but-frozen → restart; DB/Redis down → logged
#
# NOTHING IS SENT ANYWHERE. No alarms, no chat, no email. Everything goes to
#   ~/ringo-logs/watchdog.log      what the watchdog saw and did
#   pm2 logs                       the processes' own output (now rotated)
set -euo pipefail

RINGO=/home/ubuntu/Ringo
ECOSYSTEM="$RINGO/ecosystem.config.js"
WATCHDOG="$RINGO/scripts/ringo-watchdog.sh"
LOG_DIR="$HOME/ringo-logs"
ME="$(whoami)"

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
note() { printf '   %s\n' "$*"; }

command -v pm2 >/dev/null || { echo "pm2 is not on PATH for $ME — run this as the user that owns pm2"; exit 1; }
[ -f "$ECOSYSTEM" ] || { echo "missing $ECOSYSTEM — deploy the latest code first"; exit 1; }

# ── Guard: is this the user that actually owns RINGO's processes? ───────────────
# pm2 keeps a separate process list PER USER. Setting this up as the wrong user would
# start a second copy of RINGO fighting the first for port 3000.
if ! pm2 jlist 2>/dev/null | grep -q '"name":"ringo-backend"'; then
  echo "ringo-backend is not in $ME's pm2 list."
  echo "Check which user runs it:  sudo pm2 list   vs   pm2 list"
  echo "and re-run this script as that user. Nothing was changed."
  exit 1
fi

# ── 1. Processes from the ecosystem file ──────────────────────────────────────
say "1/4  Restart all three processes from ecosystem.config.js"
note "Production was started without this file (it was named ringo-api, prod runs"
note "ringo-backend), so the memory cap and crash backoff were never applied."
note "This deletes and re-creates them: RINGO is DOWN for ~5–10 seconds."
note "Answer N on a RE-RUN: it skips only this step and still does 2–4, so finishing a"
note "half-done setup never costs another outage."
read -r -p "   Recreate the processes now? [y/N] " yn
if [[ "$yn" =~ ^[Yy]$ ]]; then
  for app in ringo-backend ringo-outbox ringo-csv-worker; do
    pm2 delete "$app" >/dev/null 2>&1 || true
  done
  pm2 start "$ECOSYSTEM"
  pm2 save
  note "done — 'pm2 describe ringo-backend' should now show max memory restart: 512M"
else
  note "skipped — processes left as they are"
fi

# ── 2. Survive a reboot ───────────────────────────────────────────────────────
say "2/4  Start pm2 on boot"
if [ "$ME" = "root" ]; then
  pm2 startup systemd -u root --hp /root >/dev/null
  pm2 save
  note "done — systemd unit pm2-root will restore the saved process list on boot"
else
  note "Not root, so pm2 cannot install the boot unit itself. Run the line it prints:"
  pm2 startup systemd | grep -E '^sudo ' || pm2 startup systemd
fi

# ── 3. Log rotation ───────────────────────────────────────────────────────────
say "3/4  Rotate pm2 logs"
if pm2 jlist 2>/dev/null | grep -q '"name":"pm2-logrotate"'; then
  note "pm2-logrotate already installed"
else
  pm2 install pm2-logrotate
fi
pm2 set pm2-logrotate:max_size 10M      >/dev/null   # rotate a file past 10 MB
pm2 set pm2-logrotate:retain 14         >/dev/null   # keep 14 rotated files per log
pm2 set pm2-logrotate:compress true     >/dev/null
pm2 set pm2-logrotate:rotateInterval '0 0 * * *' >/dev/null   # and daily regardless
note "done — 10 MB / daily, 14 kept, gzipped"

# ── 4. Watchdog ───────────────────────────────────────────────────────────────
say "4/4  Watchdog every minute"
# NO chmod. This used to `chmod +x` the watchdog so cron could run it directly — and git
# records a permission change as a local modification, so the next deploy's `git pull`
# refused to overwrite the file and aborted the whole deploy under `set -e`. Running it
# through `/bin/bash` needs no executable bit at all, so the checkout stays clean.
mkdir -p "$LOG_DIR"
command -v crontab >/dev/null || { echo "   crontab not found — install it: apt install -y cron"; exit 1; }
LINE="* * * * * /bin/bash $WATCHDOG >/dev/null 2>&1"
if crontab -l 2>/dev/null | grep -qF "$WATCHDOG"; then
  note "already in $ME's crontab"
else
  # `|| true` is load-bearing. Under `set -e` a ( … ) subshell inherits errexit, and
  # `crontab -l` exits 1 when the user has NO crontab yet — so the subshell aborted
  # before the echo, piped EMPTY input into `crontab -` (installing an empty crontab),
  # and pipefail ended the script with no message. That happened on first install.
  { crontab -l 2>/dev/null || true; echo "$LINE"; } | crontab -
  crontab -l | grep -qF "$WATCHDOG" || { echo "   ERROR: watchdog line did not land in crontab"; exit 1; }
  note "added to $ME's crontab"
fi
systemctl is-active --quiet cron 2>/dev/null \
  || note "WARNING: the cron service is not active — the watchdog will never run (systemctl enable --now cron)"

# Prove it runs as cron will run it, before walking away.
/bin/bash "$WATCHDOG"
if [ -s "$LOG_DIR/watchdog.log" ]; then
  note "first check logged something — read it:"
  tail -5 "$LOG_DIR/watchdog.log" | sed 's/^/     /'
else
  note "first check: healthy (a healthy check writes nothing — that is correct)"
fi

say "Done"
cat <<EOF
   Where to look:
     tail -f $LOG_DIR/watchdog.log     incidents and every action taken
     pm2 status                        all three online, restart counts
     pm2 logs ringo-backend --err      the API's own errors

   To prove each layer works, see the test steps in scripts/RECOVERY.md.
EOF
