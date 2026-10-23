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
| **Missing** from pm2's list | watchdog | restart is impossible, so it starts it from `ecosystem.config.js` and saves |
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

## Upgrading Node to a new major version

Learned the hard way on 2026-10-23 (Node 20 → 24, ~20 min outage). Two things broke it:

1. **Native modules are compiled for one Node major.** `re2` (built with `nan`) refused to
   load on Node 24 — `NODE_MODULE_VERSION 115 … requires 137` — and the API crash-looped.
   `argon2` survived only because it uses N-API, which is stable across versions. Don't
   assume which modules are native; find them:
   ```bash
   find /home/ubuntu/Ringo/backend/node_modules -name '*.node' | grep -E 'build/Release|prebuilds/linux'
   ```
2. **Ubuntu's `needrestart` restarted pm2 in the middle of `apt-get install`** — so the app
   came back on the new Node *before* anything was rebuilt. Tell it not to:

```bash
# 0. backup
pg_dump … -f /root/ringo-before-nodeNN.dump      # see the backup command used in the runbook
cp /etc/apt/sources.list.d/nodesource.sources /root/nodesource.sources.bak

# 1. switch the NodeSource repo, and CHECK the candidate before installing
sed -i 's#node_24\.x#node_26.x#g' /etc/apt/sources.list.d/nodesource.sources
apt-get update -qq && apt-cache policy nodejs | sed -n '1,4p'

# 2. install WITHOUT needrestart restarting pm2 underneath you (l = list only)
NEEDRESTART_MODE=l apt-get install -y nodejs

# 3. rebuild every native module for the new Node, and prove they load
cd /home/ubuntu/Ringo/backend && npm ci && node -e "require('re2'); require('argon2'); console.log('native OK', process.version)"

# 4. only now restart onto the new Node, then move pm2 itself
sudo bash /home/ubuntu/Ringo/scripts/aws-deploy.sh && pm2 update
```

**If `pm2 update` comes back with an empty list** (it did once): `pm2 start
/home/ubuntu/Ringo/ecosystem.config.js && pm2 save`. The watchdog now does this itself when a
restart fails because the process is missing.

**Rollback**: restore the `.bak` repo file, `apt-get install -y --allow-downgrades
nodejs=<old version>`, then `npm ci` and `pm2 update`.

## Turning it off

```bash
crontab -e            # delete the ringo-watchdog.sh line
```
