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

pm2 restart ringo-backend --update-env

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
