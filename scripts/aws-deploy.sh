#!/usr/bin/env bash
set -e

cd /home/ubuntu/Ringo
sudo -u ubuntu git branch --show-current
sudo -u ubuntu git status
sudo -u ubuntu git pull origin main

cd /home/ubuntu/Ringo/backend
npm ci --legacy-peer-deps
npm run build
npm run migrate

redis-cli DEL admin:ref:departments:v1
redis-cli DEL admin:ref:routes:v1
redis-cli DEL admin:ref:templates:v1
redis-cli --scan --pattern 'templates:active:*' | xargs -r redis-cli DEL

# ALL THREE processes, from the ecosystem file. This used to be
# `pm2 restart ringo-backend` alone, so ringo-outbox and ringo-csv-worker kept running
# the PREVIOUS build after every deploy — the outbox is what delivers live (SSE)
# updates, so new event types silently never reached anyone's screen.
# Going through ecosystem.config.js also applies its recovery settings (memory cap,
# crash backoff, kill_timeout). Run scripts/recovery-setup.sh once before relying on it.
pm2 startOrReload /home/ubuntu/Ringo/ecosystem.config.js --update-env

cd /home/ubuntu/Ringo/frontend
npm ci --legacy-peer-deps
npm run build

rm -rf /var/www/ringo/*
cp -a /home/ubuntu/Ringo/frontend/dist/. /var/www/ringo/
chown -R www-data:www-data /var/www/ringo
chmod -R 755 /var/www/ringo

nginx -t
systemctl reload nginx

pm2 save
pm2 status

# Confirm the API actually answers after the restart, rather than trusting "online".
# pm2 reports a process online the moment it starts, before it is serving anything.
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -sf --max-time 5 http://127.0.0.1:3000/health | grep -q '"status":"ok"'; then
    echo "health: ok"; break
  fi
  [ "$i" -eq 10 ] && echo "WARNING: /health did not report ok within ~30s — check: pm2 logs ringo-backend --err"
  sleep 3
done
