#!/usr/bin/env bash
# Resolve, and optionally check out, the pinned qontinui-cloud-control commit.
#
#   cloud-control-pin.sh [--pin-file <path>]                  print the sha
#   cloud-control-pin.sh [--pin-file <path>] --clone <dest>   check it out at <dest>
#
# The pin is frontend/cloud-control.pin: the commit qontinui.io ships, and the
# one every CI job here tests against. The default path is relative to this
# script's own checkout; coord-repair.yml passes the pull request's copy.
# Anything but one full lowercase sha is an error: falling back to the default
# branch would bring back the floating clone this file replaced.
set -euo pipefail

PIN_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/frontend/cloud-control.pin"
DEST=""
while [ $# -gt 0 ]; do
  case "$1" in
    --pin-file) PIN_FILE="${2:?--pin-file needs a path}"; shift 2 ;;
    --clone) DEST="${2:?--clone needs a directory}"; shift 2 ;;
    *) echo "::error::cloud-control-pin.sh: unknown argument '$1'" >&2; exit 2 ;;
  esac
done

if [ ! -f "$PIN_FILE" ]; then
  echo "::error::$PIN_FILE is missing, so cloud-control cannot be pinned" >&2
  exit 1
fi
SHA="$(sed -e 's/#.*//' "$PIN_FILE" | tr -d ' \t\r' | grep -v '^$' || true)"
if ! [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::$PIN_FILE must hold exactly one full 40-character lowercase commit sha" >&2
  exit 1
fi

if [ -z "$DEST" ]; then
  echo "$SHA"
  exit 0
fi

# `git clone` takes a branch or tag, never a sha; GitHub serves a public
# commit by sha to a fetch.
rm -rf "$DEST"
git init --quiet "$DEST"
git -C "$DEST" remote add origin https://github.com/qontinui/qontinui-cloud-control.git
bash "$(dirname "${BASH_SOURCE[0]}")/github-git.sh" -C "$DEST" fetch --quiet --depth 1 origin "$SHA"
git -C "$DEST" -c advice.detachedHead=false checkout --quiet --detach FETCH_HEAD
echo "qontinui-cloud-control checked out at pinned $(git -C "$DEST" rev-parse HEAD)"
