#!/bin/sh
# site/install.sh broken off at its worst moments, with stand-ins for the downloads, npm and Node.js: nothing that is the
# owner's may be lost, and the next run has to get through (.github/workflows/install.yml).
set -eu
here=$(cd "$(dirname "$0")/../.." && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
n=node-v24.24.0-linux-x64
mkdir -p "$t/bin" "$t/$n/bin" "$t/kepler-x/scripts" "$t/home"

printf '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac\n' >"$t/bin/uname"
# Its version is the owner's old one once OLD_NODE says so; -e is the look at the database.
printf '#!/bin/sh\ncase "${1:-}" in --version) cat "$(dirname "$0")/version" ;; -e) [ -z "${DB_BAD:-}" ] ;; esac\n' >"$t/$n/bin/node"
echo v24.24.0 >"$t/$n/bin/version"
printf '#!/bin/sh\n[ -z "${NPM_BAD:-}" ]\n' >"$t/$n/bin/npm"
printf '#!/bin/sh\nexit 0\n' >"$t/bin/ps"
# MV_BAD: moving this fails once. MV_STRAY: after moving this, a server that still runs makes itself a new data folder.
cat >"$t/bin/mv" <<'E2'
#!/bin/sh
if [ -n "${MV_BAD:-}" ] && [ ! -e "$MV_DONE" ]; then case "$1" in $MV_BAD) : >"$MV_DONE"; echo "mv: $1 is in use" >&2; exit 1 ;; esac; fi
/bin/mv "$@" || exit 1
if [ -n "${MV_STRAY:-}" ] && [ ! -e "$MV_DONE" ]; then case "$1" in $MV_STRAY) : >"$MV_DONE"; mkdir -p "$HOME/.kepler/app/data/stray" ;; esac; fi
E2
cat >"$t/bin/curl" <<E2
#!/bin/sh
prev=; url=; out=
for a in "\$@"; do
  if [ "\$prev" = -o ]; then out=\$a; fi
  prev=\$a
  case "\$a" in
    *SHASUMS256.txt) echo "\$(sha256sum "$t/node.tgz" | cut -d' ' -f1)  $n.tar.gz"; exit ;;
    *releases/latest) printf https://github.example/releases/tag/v0.13.0; exit ;;
    http://127*) exit 7 ;;
    https*node-v24*) url=node ;; https*archive*) url=kepler ;;
  esac
done
if [ -n "\${HALF:-}" ]; then echo half >"\$out"; else cp "$t/\$url.tgz" "\$out"; fi
E2
chmod +x "$t"/bin/* "$t/$n"/bin/*
tar -czf "$t/node.tgz" -C "$t" "$n"
printf '{\n  "version": "0.13.0",\n}\n' >"$t/kepler-x/package.json"; echo x >"$t/kepler-x/server.js"
tar -czf "$t/kepler.tgz" -C "$t" kepler-x

export HOME="$t/home" PATH="$t/bin:$PATH" MV_DONE="$t/mv-done"
unset XDG_DATA_HOME KEPLER_HOME KEPLER_FROM KEPLER_VERSION KEPLER_SUPERVISED PORT 2>/dev/null || true
k=$HOME/.kepler
install() { rm -f "$MV_DONE"; if sh <"$here/site/install.sh" >"$t/said" 2>&1; then got=0; else got=1; fi; }
bad() { echo "BAD, $1"; cat "$t/said"; find "$k" -maxdepth 4; exit 1; }
# what: the case; want: whether the install is to work
check() {
  [ "$got" = "$2" ] || bad "$1: ended with $got"
  [ "$(cat "$k/app/data/config.json" 2>&1)" = mine ] && [ "$(cat "$k/app/.env" 2>&1)" = env ] && [ -f "$k/app/server.js" ] && [ -x "$k/node/bin/node" ] && [ -x "$k/kepler" ] || bad "$1: something is lost"
  [ ! -e "$k/work" ] && [ ! -e "$k/install.lock" ] || bad "$1: left behind"
  echo "good: $1"
}
old_node() { echo v23.0.0 >"$k/node/bin/version"; }

HALF=1; export HALF; install; unset HALF
[ "$got" = 1 ] && [ ! -e "$k/app" ] || bad "half a Node.js was taken"
install; mkdir -p "$k/app/data" "$k/app/logs"; echo mine >"$k/app/data/config.json"; echo env >"$k/app/.env"
check "a first install" 0
rm "$k/kepler"; install; check "the newest is there already, its command is not" 0
export KEPLER_VERSION=0.13.0
install; check "an update" 0
HALF=1; export HALF; install; unset HALF; check "half a Kepler came down" 1
NPM_BAD=1; export NPM_BAD; install; unset NPM_BAD; check "npm fails" 1
DB_BAD=1; export DB_BAD; install; unset DB_BAD; check "its database does not run here" 1
export MV_BAD
for MV_BAD in '*/.kepler/app' '*/work/old/data' '*/work/old/.env' '*/work/kepler'; do
  old_node; install; check "it breaks off moving $MV_BAD" 1
  [ "$(cat "$k/node/bin/version")" = v23.0.0 ] || bad "moving $MV_BAD: the old Kepler has the new Node.js"
done
MV_BAD=
MV_STRAY='*/work/old/data'; export MV_STRAY; install; unset MV_STRAY; check "a server still writes while it is swapped" 1
[ -d "$k"/left-*/data/stray ] || bad "what that server wrote is gone"
install; check "the update after that" 0
# the computer went off in the middle: nobody could tidy up
mkdir -p "$k/work/kepler" "$k/install.lock"; echo 999999 >"$k/install.lock/pid"
mv "$k/app" "$k/work/old"; mv "$k/work/old/data" "$k/work/kepler/data"; mv "$k/node" "$k/work/node.old"
install; check "the power went in the middle, then an update" 0
mkdir "$k/install.lock"; echo $$ >"$k/install.lock/pid"; mkdir "$k/work"; echo x >"$k/work/its"
install; [ "$got" = 1 ] && [ -e "$k/work/its" ] || bad "a second install at the same time was let in"
rm -r "$k/install.lock" "$k/work"; check "a second install at the same time" 1
if KEPLER_SUPERVISED=1 sh <"$here/site/install.sh" >"$t/said" 2>&1; then bad "a session of Kepler's was let in"; fi
echo "good: from a session of Kepler's"
