#!/bin/sh
# The installer for macOS and Linux as a new user meets it: no Node.js and no git on PATH, installed, answering, installed over
# with the owner's things kept, taken off again. This checkout's installer with this checkout, or with ONLINE=1 the installer
# as it is online with the newest release (.github/workflows/install.yml, macos.yml).
set -eu
here=$(cd "$(dirname "$0")/../.." && pwd)
export HOME="${TMPDIR:-/tmp}/kepler-user" PATH=/usr/bin:/bin:/usr/sbin:/sbin PORT=8137
rm -rf "$HOME"; mkdir -p "$HOME"
unset XDG_DATA_HOME 2>/dev/null || true
installer=$here/site/install.sh; k=$HOME/.kepler
if [ -n "${ONLINE:-}" ]; then installer=$HOME/install.sh; curl -fsSL https://trading-programmer.github.io/kepler/install.sh -o "$installer"
else tar -czf "$HOME/from.tar.gz" --exclude .git --exclude node_modules -C "$here/.." "$(basename "$here")"; export KEPLER_FROM="$HOME/from.tar.gz"; fi
answers() { curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/setup" || true; }
bad() { echo "BAD: $1"; tail -n 40 "$k"/app/logs/*.log 2>/dev/null || true; exit 1; }
if command -v node >/dev/null 2>&1; then bad "this computer has a Node.js on PATH: nothing is tried"; fi

echo "== a new user"
sh <"$installer"
[ "$(answers)" = 200 ] || bad "Kepler does not answer: $(answers)"
echo "== an update over it, while it runs"
echo mine >"$k/app/data/mine.txt"; echo "# mine" >"$k/app/.env"
if [ -n "${ONLINE:-}" ]; then KEPLER_VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$k/app/package.json"); export KEPLER_VERSION; fi
sh <"$installer"
[ "$(answers)" = 200 ] || bad "Kepler does not answer after the update: $(answers)"
[ "$(cat "$k/app/data/mine.txt")" = mine ] && [ -f "$k/app/data/config.json" ] && [ -f "$k/app/.env" ] || bad "the update lost what is the owner's"
[ ! -e "$k/work" ] && [ ! -e "$k/install.lock" ] || bad "something was left behind: $(ls -A "$k")"
echo "== one that breaks off"
if KEPLER_FROM="$HOME/nothing.tar.gz" sh <"$installer"; then bad "an install without a Kepler said it worked"; fi
[ "$(cat "$k/app/data/mine.txt")" = mine ] || bad "the one that broke off lost what is the owner's"
echo "== doctor, and away with it"
"$k/kepler" doctor >"$HOME/doctor" || true
grep -q Node.js "$HOME/doctor" || bad "kepler doctor says nothing"
"$k/kepler" remove
sleep 8
if [ "$(answers)" = 200 ]; then bad "kepler remove did not end it"; fi
[ ! -e "$HOME/.local/share/applications/kepler.desktop" ] || bad "the entry in the menu is still there"
[ -f "$k/app/data/mine.txt" ] || bad "kepler remove took what is the owner's"
echo "== good"
