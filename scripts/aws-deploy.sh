#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/home/ubuntu/Ringo}"
APP_USER="${APP_USER:-ubuntu}"
BRANCH="${BRANCH:-main}"
REMOTE="${REMOTE:-origin}"
WEB_ROOT="${WEB_ROOT:-/var/www/ringo}"
PM2_APP="${PM2_APP:-ringo-backend}"

REDIS_KEYS=(
  "admin:ref:departments:v1"
  "admin:ref:routes:v1"
  "admin:ref:templates:v1"
)

run_as_app_user() {
  sudo -u "$APP_USER" "$@"
}

step() {
  printf '\n==> %s\n' "$1"
}

require_dir() {
  if [[ ! -d "$1" ]]; then
    echo "Missing directory: $1" >&2
    exit 1
  fi
}

step "Checking repository"
require_dir "$APP_DIR"
cd "$APP_DIR"

run_as_app_user git branch --show-current
run_as_app_user git status --short --branch
run_as_app_user git pull "$REMOTE" "$BRANCH"

step "Installing and building backend"
cd "$APP_DIR/backend"
run_as_app_user npm ci --legacy-peer-deps
run_as_app_user npm run build
run_as_app_user npm run migrate

step "Clearing Redis template/reference caches"
redis-cli DEL "${REDIS_KEYS[@]}" || true
redis-cli --scan --pattern 'templates:active:*' | xargs -r redis-cli DEL || true

step "Restarting backend with PM2"
if pm2 describe "$PM2_APP" >/dev/null 2>&1; then
  pm2 restart "$PM2_APP" --update-env
else
  echo "PM2 app '$PM2_APP' was not found. Current PM2 apps:"
  pm2 status || true
  echo "Set PM2_APP=<name> when running this script if needed."
  exit 1
fi

step "Installing and building frontend"
cd "$APP_DIR/frontend"
run_as_app_user npm ci --legacy-peer-deps
run_as_app_user npm run build

step "Publishing frontend to Nginx web root"
require_dir "$APP_DIR/frontend/dist"
sudo mkdir -p "$WEB_ROOT"
sudo rm -rf "$WEB_ROOT"/*
sudo cp -a "$APP_DIR/frontend/dist/." "$WEB_ROOT/"
sudo chown -R www-data:www-data "$WEB_ROOT"
sudo chmod -R 755 "$WEB_ROOT"

step "Validating and reloading Nginx"
sudo nginx -t
sudo systemctl reload nginx

step "Saving and verifying PM2"
pm2 save
pm2 status

step "Deploy complete"
