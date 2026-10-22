# Recovery — what brings RINGO back, and how to prove it

Set up once on the EC2 box:

```bash
sudo bash /home/ubuntu/Ringo/scripts/recovery-setup.sh
```

**Nothing alerts anyone.** Every incident and every action is written to a local log:

```bash
tail -f ~/ringo-logs/watchdog.log
```

A healthy minute writes nothing, so this file is a list of incidents — not noise.

## The four layers

| Failure | Caught by | What happens |
|---|---|---|
| Process **crashes** | pm2 | restarted in seconds; a crash *loop* backs off up to 15 s |
| **Memory leak** | pm2 `max_memory_restart` | restarted at 512 MB, before the box runs out of RAM |
| Alive but **frozen** | watchdog (cron, 1 min) | 3 failed checks in a row → restart, error log captured first |
| Server **reboots** | `pm2 startup` | all three processes come back on their own |
| Logs **fill the disk** | pm2-logrotate | 10 MB / daily, 14 kept, gzipped |

What the watchdog deliberately does **not** restart for:
- **Postgres down** → logged as a database outage. Restarting the API cannot fix a dead database; it would only add a crash loop on top of the real outage.
- **Redis down** → logged once. The API keeps serving and reconnects by itself; only live updates are delayed.
- **More than 3 restarts in an hour** → it stops and logs `STOP`, because a restart is clearly not the fix and looping hides the real error.

## Prove each layer — break it on purpose

Each of these causes a short outage. Do them now, while it is still in testing.
Keep `tail -f ~/ringo-logs/watchdog.log` open in a second terminal.

### 1. Crash → pm2
```bash
pm2 status                                  # note ringo-backend's restart count
kill -9 $(pm2 pid ringo-backend)
sleep 5 && pm2 status                       # online again, restart count +1
```
The watchdog usually logs **nothing** here — pm2 fixed it before the next check. That is correct.

### 2. Frozen → watchdog  *(the important one)*
```bash
kill -STOP $(pm2 pid ringo-backend)         # freeze it: still "online" to pm2
pm2 status                                  # pm2 says online — it cannot see this
```
Within ~4 minutes the log shows:
```
FAIL  check 1/3 — no answer within 8s (process down or frozen)
FAIL  check 2/3 — …
FAIL  check 3/3 — …
ACT   restarting ringo-backend (restart 1/3 this hour). State before restart:
ACT   restart issued — next check will confirm
OK    RECOVERED by restart — incident lasted ~3 min
```
**`RECOVERED by restart` is the line that proves it works.**

### 3. Reboot → pm2 startup
```bash
sudo reboot
# wait ~2 minutes, reconnect
pm2 status                                  # all three online, without you touching them
```

### 4. Redis down → logged, not restarted
```bash
sudo systemctl stop redis-server
# within a minute: "WARN  Redis not ok … Not restarting."  — and the site still loads
sudo systemctl start redis-server
# next check: "OK    Redis recovered"
```

### 5. Postgres down → logged, not restarted  *(only if Postgres runs on this box)*
```bash
systemctl is-active postgresql              # "inactive"/not found = you use RDS; skip this test
sudo systemctl stop postgresql
# "FAIL … database outage, not restarting the API" — and NO ACT line
sudo systemctl start postgresql
# "OK    recovered on its own …"
```
Needs `pg_isready` (`sudo apt install postgresql-client`). Without it, the watchdog cannot tell
a dead database from a wedged pool and treats a 503 as restartable.

### 6. Restart budget
Repeat test 2 four times within an hour. After the third restart, the next incident logs
`STOP … Leaving it for a human.` plus the last 30 error lines, and does not restart.

## Checking the watchdog itself

```bash
bash /home/ubuntu/Ringo/scripts/ringo-watchdog.test.sh   # 20 checks, fake server + fake pm2
crontab -l | grep watchdog                               # installed?
pm2 describe ringo-backend | grep -i memory              # "max memory restart: 512M"?
pm2 conf pm2-logrotate                                   # rotation settings
```

## Turning it off

```bash
crontab -e            # delete the ringo-watchdog.sh line
```
