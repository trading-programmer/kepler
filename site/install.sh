#!/bin/sh
# Installs Kepler on macOS or Linux, and run again it brings Kepler up to date:
#   curl -fsSL https://trading-programmer.github.io/kepler/install.sh | sh
#
# Everything goes into ~/.kepler: a Node.js of its own (from nodejs.org, checked by its SHA-256) and Kepler's newest
# release (from GitHub). On Linux there is an entry in the applications menu beside that. No root, no change to PATH.
# Your part of it, app/data (settings, keys, memory, plugins of your own) and app/.env, stays as it is with an update.
# To remove Kepler: ~/.kepler/kepler remove
#
#   KEPLER_HOME   another folder        KEPLER_VERSION   this version (0.13.0), also over the same one
#   KEPLER_FROM   an archive of Kepler, a file or an address (to try a change)
set -eu

repo=https://github.com/trading-programmer/kepler
site=https://trading-programmer.github.io/kepler
node_line=https://nodejs.org/dist/latest-v24.x
yours="data logs .env"

step() { printf '  %s\n' "$1"; }
fail() { printf '  That did not work: %s\n  Help: %s/issues\n' "$1" "$repo" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
there() { [ -e "$1" ] || [ -L "$1" ]; } # a link whose target cannot be seen from here is there, too
version_in() { sed -n 's/^  "version": "\(.*\)",$/\1/p' "$1/package.json" 2>/dev/null || true; }

# One install at a time. A lock whose install is gone (the power went) is taken over.
take_lock() {
  if ! mkdir "$kepler/install.lock" 2>/dev/null; then
    other=$(cat "$kepler/install.lock/pid" 2>/dev/null || true)
    if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then fail "another install is at work (process $other). Wait until it is through; if there is none, delete $kepler/install.lock"; fi
  fi
  echo $$ >"$kepler/install.lock/pid"
}

# An update that broke off, now or some other day, before the new Kepler was in its place (it is still in the work folder
# then): what is yours goes back to the old one, and that and its Node.js to where they were.
undo_swap() {
  there "$work/kepler" || return 0
  if there "$work/old"; then
    for own in $yours; do if there "$work/kepler/$own"; then mv "$work/kepler/$own" "$work/old/$own"; fi; done
    if there "$app"; then left=$kepler/left-$(date +%Y%m%d%H%M%S); mv "$app" "$left"; step "Something wrote into $app meanwhile. That is in $left now."; fi
    mv "$work/old" "$app"
  fi
  if there "$work/node.old"; then if there "$node"; then mv "$node" "$work/node.new"; fi; mv "$work/node.old" "$node"; fi
}
# Never with your data in it, whatever went wrong before.
remove_work() {
  there "$work" || return 0
  data=$(find "$work" -maxdepth 5 \( -path '*/data/config.json' -o -path '*/data/kepler.db' \) 2>/dev/null | head -n 1)
  if [ -n "$data" ]; then step "Your data is in ${data%/*}. Move it to $app/data before you go on." >&2; return 1; fi
  rm -rf "$work"
}

# Kepler's processes: what runs on its own Node.js and is Kepler's server or what starts that.
running() { ps -axww -o pid= -o args= | awk -v node="$node/bin/node " '{ pid = $1; sub(/^ *[0-9]+ +/, ""); if (index($0, node) == 1 && $0 ~ /[ \/](server|supervise|start|runner|voiceCompanion)\.m?js/) print pid }'; }
# Until they are gone: one that still writes would make itself a new data folder where the old one was.
stop_kepler() {
  command -v ps >/dev/null 2>&1 || fail "ps is missing (procps): without it nobody knows whether Kepler still runs"
  [ -n "$(running)" ] || return 0
  step "Kepler is running: it ends for the update"
  if [ -f "$app/logs/supervisor.pid" ]; then (cd "$app" && "$node/bin/node" scripts/stop.js </dev/null >/dev/null) || true; fi
  waited=0
  while pids=$(running) && [ -n "$pids" ]; do
    if [ "$waited" -ge 30 ]; then fail "Kepler does not end (process $(echo $pids)). End it yourself and run this again"; fi
    if [ "$waited" = 2 ]; then kill $pids 2>/dev/null || true; fi # one from a terminal, which nobody else ends
    waited=$((waited + 1)); sleep 1
  done
}

# The command, and on Linux the entry in the applications menu
write_entries() {
  cat >"$kepler/kepler" <<KEPLER
#!/bin/sh
# kepler: opens Kepler, started first when it does not run. kepler stop: ends it. kepler doctor: says what is wrong.
# kepler remove: takes it off this computer.
here='$(printf %s "$kepler" | sed "s/'/'\\\\''/g")'
case "\${1:-}" in stop) shift; run=stop.js ;; doctor) shift; run=doctor.mjs ;; remove) shift; run=uninstall.mjs ;; *) run=open-app.mjs ;; esac
exec "\$here/node/bin/node" "\$here/app/scripts/\$run" "\$@"
KEPLER
  chmod +x "$kepler/kepler"
  if [ "$os" = linux ]; then
    menu=${XDG_DATA_HOME:-$HOME/.local/share}/applications; mkdir -p "$menu"
    printf '[Desktop Entry]\nType=Application\nName=Kepler\nExec="%s"\nIcon=%s\nCategories=Development;\n' "$kepler/kepler" "$app/vscode-extension/media/icon.svg" >"$menu/kepler.desktop"
  fi
}

# In a function, so that a download that breaks off runs nothing.
main() {
  printf '\n  K E P L E R\n'
  if [ -n "${KEPLER_SUPERVISED:-}" ]; then fail "this is a session of Kepler's, which would end with it. Run it in a terminal of your own"; fi
  command -v tar >/dev/null 2>&1 || fail "tar is missing"
  case $(uname -s) in Darwin) os=darwin ;; Linux) os=linux ;; *) fail "this is for macOS and Linux; for Windows see $site/" ;; esac
  case $(uname -m) in x86_64 | amd64) arch=x64 ;; arm64 | aarch64) arch=arm64 ;; *) fail "there is no Node.js 24 for this processor ($(uname -m))" ;; esac
  # a terminal under Rosetta says x86_64 on an Apple processor
  if [ "$os" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then fail "nodejs.org has no Node.js for a Linux with musl (Alpine). With Node.js 22 of your own: git clone $repo && cd kepler && npm install && npm start"; fi
  kepler=${KEPLER_HOME:-$HOME/.kepler}
  mkdir -p "$kepler"
  kepler=$(cd "$kepler" && pwd -P) # as the processes name it
  app=$kepler/app node=$kepler/node work=$kepler/work
  take_lock
  trap 'undo_swap; remove_work || true; rm -rf "$kepler/install.lock"' EXIT
  trap 'exit 130' HUP INT TERM
  undo_swap; remove_work || exit 1 # one that was broken off
  mkdir "$work"

  # Which Kepler
  if [ -n "${KEPLER_FROM:-}" ]; then version='' from=$KEPLER_FROM
  else
    version=${KEPLER_VERSION:-}
    if [ -z "$version" ]; then
      to=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$repo/releases/latest") || fail "GitHub cannot be reached"
      version=$(printf %s "$to" | sed -n 's|.*/tag/v\([0-9.]*\)$|\1|p')
      [ -n "$version" ] || fail "GitHub did not say which version is the newest ($to)"
    fi
    from=$repo/archive/refs/tags/v$version.tar.gz
  fi
  have=$(version_in "$app")
  if [ -n "$have" ] && [ "$have" = "$version" ] && [ -z "${KEPLER_VERSION:-}" ]; then
    write_entries # the last run may have ended before it came to them
    step "You have $have, the newest. Open it with $kepler/kepler"; echo; return
  fi

  # Node.js, Kepler's own: which one the computer has does not matter, and it stays as it is
  line=$(curl -fsSL "$node_line/SHASUMS256.txt" | grep -E "  node-v[0-9.]+-$os-$arch\.tar\.gz\$") || fail "nodejs.org did not list a Node.js for this system"
  sum=${line%% *} file=${line##* }
  folder=${file%.tar.gz}; node_version=${folder#node-}; node_version=${node_version%%-*}
  with=$node
  if [ "$("$node/bin/node" --version 2>/dev/null || true)" != "$node_version" ]; then
    step "Getting Node.js $node_version"
    curl -fsSL "$node_line/$file" -o "$work/node.tar.gz" || fail "Node.js did not come down"
    [ "$(sha "$work/node.tar.gz")" = "$sum" ] || fail "the Node.js that came down is not the one nodejs.org names. Try again later"
    tar -xzf "$work/node.tar.gz" -C "$work"; rm "$work/node.tar.gz"
    with=$work/$folder
    "$with/bin/node" --version >/dev/null || fail "Node.js $node_version does not start on this system"
  fi

  # Kepler, put together beside the one that runs
  step "Getting Kepler $version"
  if [ -f "$from" ]; then cp "$from" "$work/kepler.tar.gz"; else curl -fsSL "$from" -o "$work/kepler.tar.gz" || fail "Kepler did not come down"; fi
  mkdir "$work/kepler"
  tar -xzf "$work/kepler.tar.gz" -C "$work/kepler" --strip-components 1 || fail "Kepler could not be unpacked"
  rm "$work/kepler.tar.gz"
  [ -f "$work/kepler/server.js" ] || fail "that archive holds no Kepler"
  step "Getting its parts, about 400 MB: this takes a few minutes"
  # NODE_USE_SYSTEM_CA: in a company's network the system knows its certificates, npm by itself does not.
  parts() { (cd "$work/kepler" && PATH="$with/bin:$PATH" NODE_USE_SYSTEM_CA=1 npm_config_cache="$work/cache" "$with/bin/npm" ci --omit=dev --ignore-scripts=false --no-audit --no-fund --no-update-notifier --loglevel=error </dev/null); }
  # A second try: a part that comes from GitHub (better-sqlite3) sometimes does not arrive.
  parts || parts || fail "npm could not get all parts of Kepler; what it said stands above"
  (cd "$work/kepler" && "$with/bin/node" -e "new (require('better-sqlite3'))(':memory:').close()") || fail "Kepler came down, but its database does not run on this computer; why stands above"
  # The settings say it when there is a new version.
  if [ -n "${KEPLER_HOME:-}" ]; then echo "curl -fsSL $site/install.sh | KEPLER_HOME='$(printf %s "$kepler" | sed "s/'/'\\\\''/g")' sh"; else echo "curl -fsSL $site/install.sh | sh"; fi >"$work/kepler/.installed"

  # The new one takes the old one's place, with what is yours.
  if there "$app"; then stop_kepler; fi
  if [ "$with" != "$node" ]; then if there "$node"; then mv "$node" "$work/node.old"; fi; mv "$with" "$node"; fi
  if there "$app"; then
    mv "$app" "$work/old"
    for own in $yours; do if there "$work/old/$own"; then mv "$work/old/$own" "$work/kepler/$own"; fi; done
  fi
  # mv would put it into a folder of that name.
  if there "$app"; then fail "something wrote into $app meanwhile. End what runs of Kepler and run this again"; fi
  mv "$work/kepler" "$app"

  write_entries
  step "Kepler $(version_in "$app") is installed."
  step "From now on you open it with $kepler/kepler"
  if ! command -v git >/dev/null 2>&1; then step "There is no git on this computer. Kepler runs without it, but reads your repositories only with it: https://git-scm.com"; fi
  echo
  port=${PORT:-$(sed -n 's/^ *PORT *= *"\{0,1\}\([0-9]*\).*/\1/p' "$app/.env" 2>/dev/null | tail -n 1)}; port=${port:-8081}
  if curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$port/"; then
    step "Something else runs on port $port, another Kepler perhaps. End it, or write PORT=$((port + 1)) into $app/.env; then open Kepler."
  else "$kepler/kepler" </dev/null; fi
}
main
