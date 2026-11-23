#!/usr/bin/env bash
# Keep setup/diagnostics reachable; the API classifies and locks supported upgrades.
set -euo pipefail

echo "Starting nlistly API…"
exec node server/dist/index.js
