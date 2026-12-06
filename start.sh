#!/usr/bin/env bash
# Starts the platform on macOS/Linux. The seed runs every time with --if-empty:
# it seeds a database that holds no clinic and exits 0 when data is there.
set -e
cd "$(dirname "$0")"

if [ ! -d node_modules ]; then
  echo "[1/3] Installing packages..."
  npm install
fi

echo "[2/3] Preparing the demo data..."
if ! node seed.js --if-empty; then
  echo "Seed failed. Fix the error above and run this script again." >&2
  exit 1
fi

echo "[3/3] Starting Bot Studio on http://localhost:3000"
node server.js
