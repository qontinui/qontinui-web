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
#   PROD_API_BASE           the backend's own origin (default
#                           https://api.qontinui.io): the signed-in smoke logs in
#                           there, and a finding is weighed against its health
#   SMOKE_CREDENTIALS_FILE  optional; KEY=VALUE lines with
#                           QONTINUI_TEST_AUTO_LOGIN_EMAIL and
#                           QONTINUI_TEST_AUTO_LOGIN_PASSWORD. Without it the
#                           signed-in smoke is SKIPPED, which is not a pass.
#   SMOKE_RESULT_FILE       optional; build=, public=, authed= and, when a
#                           finding did not repeat, not_repeated= lines are
#                           appended to it (pass "$GITHUB_OUTPUT" in a workflow)
#   SMOKE_DOCKER_NETWORK    optional; the docker network the browser runs in
#   SMOKE_IMAGE             optional; the name to build the browser image under,
#                           for callers that share a docker daemon
#
# The two smokes are frontend/tests/spec-ci/verify-deploy-smoke.ts and
# verify-deploy-authed-smoke.ts, run in the browser image beside them.
#
# A finding makes production roll back, so one is reported only when it repeats:
# a backend deploy that happens to run during the smoke answers 5xx through this
# origin too. After a finding this waits for the backend to answer ready, then
# runs that smoke once more; the second run is the answer. The backend is asked
# through the origin and, when that fails, directly: a build that broke its own
# route to a healthy backend is exactly what has to be a finding.
#
# Exit codes:
#   0  every smoke that ran is clean (read authed= for a skip)
#   1  a genuine finding about the deployed site
#   2  the smoke could not say: it could not run, a page or the composed marker
#      could not be read, or the backend was not ready after a finding, neither
#      through the origin nor directly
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
PROD_API_BASE="${PROD_API_BASE:-https://api.qontinui.io}"
export PROD_API_BASE="${PROD_API_BASE%/}"

# json_field BODY NAME: the string or boolean value of one top-level field.
json_field() {
  printf '%s' "$1" | tr -d '\n' |
    sed -nE "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"?([^\",}]*)\"?.*/\1/p"
}
fetch() { curl -fsS --max-time 20 "${2:-$BASE}$1" 2>/dev/null; }

if [ -n "$EXPECT" ]; then
  served=""
  for attempt in $(seq 1 12); do
    body="$(fetch /api/health)" || body=""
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

  # Only a marker that was READ can be a finding. One that cannot be fetched, or
  # is not the marker's JSON, says nothing about the build.
  marker=""
  marker_ok=false
  for attempt in $(seq 1 6); do
    body="$(fetch /composed-build.json)" || body=""
    if [ -n "$(json_field "$body" composed)" ]; then
      marker="$body"
      if [ "$(json_field "$marker" composed)" = true ] &&
        [ "$(json_field "$marker" webCommitSha)" = "$EXPECT" ]; then
        marker_ok=true
        break
      fi
    fi
    [ "$attempt" = 6 ] || sleep 10
  done
  if [ -z "$marker" ]; then
    say "/composed-build.json could not be read in 6 tries" >&2
    record "public=harness"
    exit 2
  fi
  if [ "$marker_ok" != true ]; then
    say "FINDING: /composed-build.json does not report a composed build of $EXPECT" >&2
    record "public=finding"
    exit 1
  fi
  say "composed build of $EXPECT, cloud-control $(json_field "$marker" cloudControlSha)"
fi

SPEC_CI="$(cd "$(dirname "${BASH_SOURCE[0]}")/../tests/spec-ci" && pwd)"
IMAGE="${SMOKE_IMAGE:-qontinui-frontend-smoke:latest}"
# Relative paths from inside the directory: Git Bash would otherwise hand
# docker a path it cannot read.
if ! (cd "$SPEC_CI" && docker build -q -f post-deploy-smoke.Dockerfile -t "$IMAGE" . >/dev/null); then
  say "could not build the smoke's browser image" >&2
  record "public=harness"
  record "authed=harness"
  exit 2
fi

# run_smoke SCRIPT [docker arguments]: prints clean, finding or harness.
# The exit code counts only when the smoke's own marker (smoke-verdict.ts) agrees:
# node exits 1, a finding's code, for a script that failed to import.
run_smoke() {
  local script="$1" rc=0 out
  shift
  out="$(docker run --rm --init --shm-size 1g --memory 2g --pids-limit 1024 \
    --cap-drop ALL --security-opt no-new-privileges \
    ${SMOKE_DOCKER_NETWORK:+--network "$SMOKE_DOCKER_NETWORK"} \
    -e SMOKE_BASE_URL -e PROD_API_BASE "$@" "$IMAGE" "$script")" || rc=$?
  case "$rc $(printf '%s\n' "$out" | tail -n 1)" in
    "0 SMOKE-RESULT clean") echo clean ;;
    "1 SMOKE-RESULT finding") echo finding ;;
    "2 SMOKE-RESULT harness") echo harness ;;
    *)
      say "$script exited $rc without a verdict of its own" >&2
      echo harness
      ;;
  esac
}

# Ready three times in a row through the origin, so an old backend container
# answering its last request before it is replaced does not count. Or six rounds
# in a row in which the backend answered one way or the other: it is up, and the
# origin is what fails to reach it. The deadline is five minutes plus one round.
backend_ready() {
  local through=0 up=0 deadline=$((SECONDS + 300))
  for _ in $(seq 1 60); do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    if fetch /api/v1/health/ready >/dev/null; then
      through=$((through + 1)) up=$((up + 1))
    elif fetch /api/v1/health/ready "$PROD_API_BASE" >/dev/null; then
      through=0 up=$((up + 1))
    else
      through=0 up=0
    fi
    [ "$through" -lt 3 ] || return 0
    if [ "$up" -ge 6 ]; then
      say "the backend is ready at $PROD_API_BASE but not reliably through $BASE" >&2
      return 0
    fi
    sleep 5
  done
  return 1
}

# confirmed_smoke NAME SCRIPT [docker arguments]: run_smoke, with a finding
# believed only when it repeats against a ready backend.
confirmed_smoke() {
  local name="$1" result
  shift
  result="$(run_smoke "$@")"
  if [ "$result" = finding ]; then
    say "$name: a finding; waiting for the backend, then smoking once more" >&2
    if ! backend_ready; then
      say "$name: the backend is not ready, through $BASE or at $PROD_API_BASE, so the finding cannot be confirmed" >&2
      echo harness
      return
    fi
    result="$(run_smoke "$@")"
    [ "$result" != clean ] || record "not_repeated=$name"
  fi
  echo "$result"
}

say "public pages on $BASE"
public="$(confirmed_smoke public verify-deploy-smoke.ts)"
record "public=$public"

# credential NAME: its value in SMOKE_CREDENTIALS_FILE, one pair of quotes dropped.
credential() {
  sed -nE "s/^$1=//p" "$SMOKE_CREDENTIALS_FILE" | tail -n 1 | tr -d '\r' |
    sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/"
}
# mask VALUE: have the Actions runner replace it in the log from here on.
mask() { [ "${GITHUB_ACTIONS:-}" != true ] || echo "::add-mask::${1//%/%25}"; }
authed=skipped
if [ -n "${SMOKE_CREDENTIALS_FILE:-}" ] && [ -r "$SMOKE_CREDENTIALS_FILE" ]; then
  QONTINUI_TEST_AUTO_LOGIN_EMAIL="$(credential QONTINUI_TEST_AUTO_LOGIN_EMAIL)"
  QONTINUI_TEST_AUTO_LOGIN_PASSWORD="$(credential QONTINUI_TEST_AUTO_LOGIN_PASSWORD)"
  if [ -n "$QONTINUI_TEST_AUTO_LOGIN_EMAIL" ] && [ -n "$QONTINUI_TEST_AUTO_LOGIN_PASSWORD" ]; then
    mask "$QONTINUI_TEST_AUTO_LOGIN_EMAIL"
    mask "$QONTINUI_TEST_AUTO_LOGIN_PASSWORD"
    export QONTINUI_TEST_AUTO_LOGIN_EMAIL QONTINUI_TEST_AUTO_LOGIN_PASSWORD
    say "signed-in pages on $BASE"
    authed="$(confirmed_smoke authed verify-deploy-authed-smoke.ts \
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
