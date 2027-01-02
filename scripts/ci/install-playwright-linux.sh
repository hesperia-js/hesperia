#!/usr/bin/env bash
set -euo pipefail

source "$(dirname -- "$0")/runner-apt.sh"

if ! runner_has_microsoft_feed; then
  exec node node_modules/playwright/cli.js install --with-deps --only-shell "$@"
fi

without_runner_microsoft_feed node node_modules/playwright/cli.js install-deps "$@"
exec node node_modules/playwright/cli.js install --only-shell "$@"
