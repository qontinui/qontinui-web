#!/usr/bin/env python3
"""One open issue while frontend deploys fail or go unverified (deploy-frontend.yml).

    frontend-deploy-issue.py page "<what state production is in>"
    frontend-deploy-issue.py resolve

``page`` files an issue labelled ``frontend-deploy-rollback``, or comments on
the one already open: an issue is the channel that mails the repo's watchers.
``resolve`` closes it, and is called only by a run whose public AND signed-in
smokes both passed. Python and the REST API because the deploy host has python3
and no ``gh``. Reads GH_TOKEN, DEPLOY_SHA and the runner's GITHUB_* variables.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

LABEL = "frontend-deploy-rollback"
TITLE = "deploy-frontend FAILED: see the state below"


def api(method: str, path: str, body: dict | None = None):
    request = urllib.request.Request(
        f"{os.environ['GITHUB_API_URL']}/repos/{os.environ['GITHUB_REPOSITORY']}{path}",
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {os.environ['GH_TOKEN']}",
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def open_issues() -> list[int]:
    # The issues endpoint lists pull requests too.
    return [
        issue["number"]
        for issue in api("GET", f"/issues?state=open&labels={LABEL}&per_page=100")
        if "pull_request" not in issue
    ]


def ensure_label() -> None:
    try:
        api("POST", "/labels", {"name": LABEL, "color": "b60205"})
    except urllib.error.HTTPError as error:
        if error.code != 422:  # already exists
            raise


def main(argv: list[str]) -> int:
    run = "{}/{}/actions/runs/{}".format(
        os.environ["GITHUB_SERVER_URL"],
        os.environ["GITHUB_REPOSITORY"],
        os.environ["GITHUB_RUN_ID"],
    )
    sha = os.environ["DEPLOY_SHA"]
    if argv[:1] == ["page"] and len(argv) == 2:
        state = argv[1]
        existing = open_issues()
        if existing:
            api(
                "POST",
                f"/issues/{existing[0]}/comments",
                {"body": f"Still failing: {run} (commit {sha}). {state}"},
            )
            print(f"commented on issue #{existing[0]}")
            return 0
        ensure_label()
        issue = api(
            "POST",
            "/issues",
            {
                "title": TITLE,
                "labels": [LABEL],
                "body": f"A frontend deploy run failed.\n\n- **Run:** {run}\n"
                f"- **Commit:** {sha}\n- **State:** {state}\n\n"
                "If a smoke found something, check whether it is a real "
                "regression or a stale landmark in "
                "`frontend/tests/spec-ci/verify-deploy-authed-smoke.ts`: every "
                "later deploy repeats it until one of them is fixed.\n\n"
                "_Filed by .github/workflows/deploy-frontend.yml; closed by the "
                "next deploy whose public and signed-in smokes both pass._",
            },
        )
        print(f"filed issue #{issue['number']}")
        return 0
    if argv == ["resolve"]:
        for number in open_issues():
            api(
                "POST",
                f"/issues/{number}/comments",
                {
                    "body": f"Resolved: {run} deployed {sha}, and its public and "
                    "signed-in smokes both passed."
                },
            )
            api(
                "PATCH",
                f"/issues/{number}",
                {"state": "closed", "state_reason": "completed"},
            )
            print(f"closed issue #{number}")
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
