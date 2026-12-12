#!/bin/bash
# Runs a command in a WSL-native copy of this repo, for local development on Windows.
#
# Why: Void's local container development (the sandbox) does not run on Windows, only
# in WSL. The Windows checkout's node_modules holds Windows binaries, so WSL gets its
# own copy at ~/paparazzi with its own Linux node_modules. Source files are synced one
# way, Windows to WSL; node_modules, .void, .git and build output are never synced.
# Only `vp dev` needs WSL. Edit, run git, `vp check`, tests and `void db generate` on
# Windows, so nothing generated in WSL has to come back.
#
# Usage from Git Bash on Windows (MSYS_NO_PATHCONV stops Git Bash rewriting paths):
#   MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/<drive>/<path-to>/paparazzi/scripts/wsl-run.sh 'npm ci'
#   MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/<drive>/<path-to>/paparazzi/scripts/wsl-run.sh --watch 'npx vp dev'
#
# --watch keeps syncing every WSL_RUN_INTERVAL seconds (default 2) while the command
# runs, so a running dev server picks up edits made on Windows. It polls because WSL
# gets no file change events for files that Windows writes under /mnt. Stop it with
# Ctrl+C, or from another shell: wsl.exe -d Ubuntu -e pkill -f 'wsl-run.sh --watch'
#
# Needs in WSL: Node 24.21+ (nvm is supported), rsync, Docker Desktop's WSL integration,
# and build-essential (better-sqlite3 has no prebuilt binary for Node 26 on Linux).
# npm 11.20+ only runs install scripts listed in package.json `allowScripts` (pinned
# versions); after a dependency upgrade, run `npm install-scripts ls` here and approve.
#
# No `set -e`: nvm.sh runs commands that fail internally and would abort the script.

SOURCE="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${PAPARAZZI_WSL_DIR:-$HOME/paparazzi}"
INTERVAL="${WSL_RUN_INTERVAL:-2}"

WATCH=0
if [ "$1" = "--watch" ]; then
  WATCH=1
  shift
fi

if [ -s "$HOME/.nvm/nvm.sh" ]; then
  source "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi
command -v node >/dev/null || { echo "node not found in WSL"; exit 1; }

# Prints the paths it changed, one per line. --modify-window=-1 compares timestamps to
# the nanosecond (rsync 3.2.3+); the default whole-second check misses a same-size edit
# made within the same second, which is common when an agent edits files.
sync_once() {
  rsync -a --delete --modify-window=-1 --out-format='%n' \
    --exclude node_modules --exclude .void --exclude .wrangler --exclude dist \
    --exclude .git --exclude test/fixtures/work \
    "$SOURCE/" "$TARGET/"
}

sync_once >/dev/null || { echo "rsync failed"; exit 1; }
cd "$TARGET" || exit 1

if [ "$WATCH" = 0 ]; then
  eval "$@"
  exit $?
fi

# Run the command in its own process group, so stopping it also stops every child
# process it started (vp dev starts node, workerd and containers).
setsid bash -c "$*" &
COMMAND_PID=$!

stop() {
  kill -- "-$COMMAND_PID" 2>/dev/null
  wait "$COMMAND_PID" 2>/dev/null
  exit 0
}
trap stop INT TERM HUP

echo "[wsl-run] watching $SOURCE every ${INTERVAL}s"
while kill -0 "$COMMAND_PID" 2>/dev/null; do
  sleep "$INTERVAL"
  changed="$(sync_once | grep -v '/$')"
  if [ -n "$changed" ]; then
    echo "[wsl-run] synced: $(echo "$changed" | tr '\n' ' ' | cut -c1-200)"
  fi
done
wait "$COMMAND_PID"
