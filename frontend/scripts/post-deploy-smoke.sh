#!/usr/bin/env bash
#
# Smoke a deployed frontend from outside: is it the build we shipped, is it the
# composed shape, and do its public and signed-in pages work?
#
# deploy-frontend.yml runs this after a roll; it can be run by hand against any
# deployment (needs bash, curl and a docker daemon, nothing else):
#
#   SMOKE_BASE_URL=https://next.qontinui.io \
#   SMOKE_EXPECT_SHA=<40-hex commit> \
#   bash frontend/scripts/post-deploy-smoke.sh
#
#   SMOKE_BASE_URL          required; the origin to smoke
#   SMOKE_EXPECT_SHA        optional; wait until /api/health's buildId is this
#                           commit, and require /composed-build.json to name it
#   PROD_API_BASE           the backend the signed-in smoke logs in to
#                           (default https://api.qontinui.io)
#   SMOKE_CREDENTIALS_FILE  optional; KEY=VALUE lines with
#                           QONTINUI_TEST_AUTO_LOGIN_EMAIL and
#                           QONTINUI_TEST_AUTO_LOGIN_PASSWORD. Without it the
#                           signed-in smoke is SKIPPED, which is not a pass.
#   SMOKE_RESULT_FILE       optional; public=, authed= and build= lines are
#                           appended to it (pass "$GITHUB_OUTPUT" in a workflow)
#
# The two smokes are frontend/tests/spec-ci/verify-deploy-smoke.ts and
# verify-deploy-authed-smoke.ts, run in the browser image beside them.
#
# Exit codes:
#   0  every smoke that ran is clean (read authed= for a skip)
#   1  a genuine finding about the deployed site
#   2  the smoke itself could not run; says nothing about the site
#   3  the origin does not serve SMOKE_EXPECT_SHA

set -euo pipefail

say() { echo "[post-deploy-smoke] $*"; }
record() { [ -z "${SMOKE_RESULT_FILE:-}" ] || echo "$1" >> "$SMOKE_RESULT_FILE"; }

BASE="${SMOKE_BASE_URL:-}"
BASE="${BASE%/}"
EXPECT="${SMOKE_EXPECT_SHA:-}"
if ! [[ "$BASE" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
  say "SMOKE_BASE_URL must be an origin such as https://next.qontinui.io; got '$BASE'" >&2
  exit 2
fi
if [ -n "$EXPECT" ] && ! [[ "$EXPECT" =~ ^[0-9a-f]{40}$ ]]; then
  say "SMOKE_EXPECT_SHA must be a full 40-character commit sha; got '$EXPECT'" >&2
  exit 2
fi
export SMOKE_BASE_URL="$BASE"
export PROD_API_BASE="${PROD_API_BASE:-https://api.qontinui.io}"

# json_field BODY NAME: the string or boolean value of one top-level field.
json_field() {
  printf '%s' "$1" | tr -d '\n' |
    sed -nE "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"?([^\",}]*)\"?.*/\1/p"
}

if [ -n "$EXPECT" ]; then
  served=""
  for attempt in $(seq 1 12); do
    body="$(curl -fsS --max-time 20 "$BASE/api/health" 2>/dev/null)" || body=""
    served="$(json_field "$body" buildId)"
    say "attempt $attempt: $BASE/api/health buildId=${served:-<none>} (want $EXPECT)"
    [ "$served" != "$EXPECT" ] || break
    [ "$attempt" = 12 ] || sleep 10
  done
  if [ "$served" != "$EXPECT" ]; then
    say "$BASE does not serve $EXPECT" >&2
    record "build=other"
    exit 3
  fi
  record "build=expected"
  marker="$(curl -fsS --max-time 20 "$BASE/composed-build.json" 2>/dev/null)" || marker=""
  if [ "$(json_field "$marker" composed)" != true ] ||
    [ "$(json_field "$marker" webCommitSha)" != "$EXPECT" ]; then
    say "FINDING: /composed-build.json does not report a composed build of $EXPECT" >&2
    record "public=finding"
    exit 1
  fi
  say "composed build of $EXPECT, cloud-control $(json_field "$marker" cloudControlSha)"
fi

SPEC_CI="$(cd "$(dirname "${BASH_SOURCE[0]}")/../tests/spec-ci" && pwd)"
IMAGE=qontinui-frontend-smoke:latest
# Relative paths from inside the directory: Git Bash would otherwise hand
# docker a path it cannot read.
if ! (cd "$SPEC_CI" && docker build -q -f post-deploy-smoke.Dockerfile -t "$IMAGE" . >/dev/null); then
  say "could not build the smoke's browser image" >&2
  record "public=harness"
  record "authed=harness"
  exit 2
fi

# run_smoke SCRIPT [docker arguments]: prints clean, finding or harness.
run_smoke() {
  local script="$1" rc=0
  shift
  docker run --rm --init --shm-size 1g --memory 2g --pids-limit 1024 \
    --cap-drop ALL --security-opt no-new-privileges \
    -e SMOKE_BASE_URL -e PROD_API_BASE "$@" "$IMAGE" "$script" >&2 || rc=$?
  case "$rc" in
    0) echo clean ;;
    1) echo finding ;;
    *) echo harness ;;
  esac
}

say "public pages on $BASE"
public="$(run_smoke verify-deploy-smoke.ts)"
record "public=$public"

# credential NAME: its value in SMOKE_CREDENTIALS_FILE, one pair of quotes dropped.
credential() {
  sed -nE "s/^$1=//p" "$SMOKE_CREDENTIALS_FILE" | tail -n 1 | tr -d '\r' |
    sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/"
}
authed=skipped
if [ -n "${SMOKE_CREDENTIALS_FILE:-}" ] && [ -r "$SMOKE_CREDENTIALS_FILE" ]; then
  QONTINUI_TEST_AUTO_LOGIN_EMAIL="$(credential QONTINUI_TEST_AUTO_LOGIN_EMAIL)"
  QONTINUI_TEST_AUTO_LOGIN_PASSWORD="$(credential QONTINUI_TEST_AUTO_LOGIN_PASSWORD)"
  if [ -n "$QONTINUI_TEST_AUTO_LOGIN_EMAIL" ] && [ -n "$QONTINUI_TEST_AUTO_LOGIN_PASSWORD" ]; then
    export QONTINUI_TEST_AUTO_LOGIN_EMAIL QONTINUI_TEST_AUTO_LOGIN_PASSWORD
    say "signed-in pages on $BASE"
    authed="$(run_smoke verify-deploy-authed-smoke.ts \
      -e QONTINUI_TEST_AUTO_LOGIN_EMAIL -e QONTINUI_TEST_AUTO_LOGIN_PASSWORD)"
  fi
fi
record "authed=$authed"

say "result: public=$public authed=$authed"
[ "$authed" != skipped ] ||
  say "the signed-in pages were NOT smoked: no usable SMOKE_CREDENTIALS_FILE"
case "$public $authed" in
  *finding*) exit 1 ;;
  *harness*) exit 2 ;;
esac
exit 0
