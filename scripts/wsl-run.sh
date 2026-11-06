#!/bin/bash
# Runs a command in a WSL-native copy of this repo, for local development on Windows.
#
# Why: Void's local container development (the sandbox) does not run on Windows, only
# in WSL. The Windows checkout's node_modules holds Windows binaries, so WSL gets its
# own copy at ~/paparazzi with its own Linux node_modules. Every run syncs source files
# from the Windows checkout first; node_modules, .void, .git and build output are never
# synced.
#
# Usage from Git Bash on Windows (MSYS_NO_PATHCONV stops Git Bash rewriting paths):
#   MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/x/X/paparazzi/scripts/wsl-run.sh 'npm ci'
#   MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -e bash /mnt/x/X/paparazzi/scripts/wsl-run.sh 'npx vp dev'
#
# Needs in WSL: Node 24.21+ (nvm is supported), rsync, Docker Desktop's WSL integration,
# and build-essential (better-sqlite3 has no prebuilt binary for Node 26 on Linux).
#
# No `set -e`: nvm.sh runs commands that fail internally and would abort the script.

SOURCE="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${PAPARAZZI_WSL_DIR:-$HOME/paparazzi}"

if [ -s "$HOME/.nvm/nvm.sh" ]; then
  source "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
fi
command -v node >/dev/null || { echo "node not found in WSL"; exit 1; }

rsync -a --delete \
  --exclude node_modules --exclude .void --exclude .wrangler --exclude dist \
  --exclude .git --exclude test/fixtures/work \
  "$SOURCE/" "$TARGET/" || { echo "rsync failed"; exit 1; }

cd "$TARGET" || exit 1
eval "$@"
