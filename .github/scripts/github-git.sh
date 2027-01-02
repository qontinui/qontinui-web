#!/usr/bin/env bash
# Run one git command that READS from github.com, with the job's token and retries.
#
#   GH_TOKEN=<job token> github-git.sh clone --depth 1 https://github.com/<owner>/<repo>.git
#   GH_TOKEN=<job token> github-git.sh ls-remote https://github.com/<owner>/<repo>.git refs/heads/main
#
# GitHub at times refuses anonymous git reads of PUBLIC repos from the
# self-hosted runners' network: `could not read Username for
# 'https://github.com'`. Two production deploys died of it on 2026-12-31
# (runs 53043805579 and 53043858239). actions/checkout's own token does not
# help: it is written to the workspace repo's config only.
#
# The token travels in git's environment for this one command. It is never on
# the command line and never written to the clone's .git/config, which on a
# self-hosted runner outlives the job. Without GH_TOKEN the read is anonymous.
#
# stdout is git's, and only the successful attempt's. The exit code is the last
# attempt's. GITHUB_GIT_ATTEMPTS (4) and GITHUB_GIT_RETRY_DELAY (5 seconds,
# times the attempt number) are for the tests.
set -euo pipefail

[ $# -gt 0 ] || { echo "::error::github-git.sh: no git command given" >&2; exit 2; }

export GIT_TERMINAL_PROMPT=0
if [ -n "${GH_TOKEN:-}" ]; then
  auth="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
  # GitHub masks the token itself, not this encoding of it.
  [ "${GITHUB_ACTIONS:-}" != true ] || echo "::add-mask::$auth" >&2
  # Appended, so a caller's own GIT_CONFIG_* entries survive.
  n="${GIT_CONFIG_COUNT:-0}"
  export "GIT_CONFIG_KEY_$n=http.https://github.com/.extraheader"
  export "GIT_CONFIG_VALUE_$n=AUTHORIZATION: basic $auth"
  export GIT_CONFIG_COUNT=$((n + 1))
fi

attempts="${GITHUB_GIT_ATTEMPTS:-4}"
for ((i = 1; ; i++)); do
  rc=0
  out="$(git "$@")" || rc=$?
  if [ "$rc" -eq 0 ]; then
    [ -z "$out" ] || printf '%s\n' "$out"
    exit 0
  fi
  if [ "$i" -ge "$attempts" ]; then
    echo "::error::git $1 failed $attempts times (exit $rc)" >&2
    exit "$rc"
  fi
  echo "git $1 failed (exit $rc), attempt $i of $attempts; retrying" >&2
  sleep $((i * ${GITHUB_GIT_RETRY_DELAY:-5}))
done
