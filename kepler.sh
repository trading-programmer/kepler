#!/bin/sh
# Opens Kepler in a window of its own (Chrome's app mode, else Edge, Chromium or Brave, else the default browser),
# starting it first when it is not running. Needs Node.js 20 or newer.
command -v node >/dev/null 2>&1 || { echo "Node.js is missing: install it from https://nodejs.org" >&2; exit 1; }
exec node "$(dirname "$0")/scripts/open-app.mjs" "$@"
