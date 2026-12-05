#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  echo "[1/3] Installing packages..."
  npm install
fi
if [ ! -f data/botstudio.db ]; then
  echo "[2/3] Creating the demo data..."
  npm run seed
fi
echo "[3/3] Starting Bot Studio on http://localhost:3000"
node server.js
