#!/usr/bin/env python3
"""Attest which tree a `pull_request` run checked out.

Plan 2026-12-08-land-first-and-keep-only-what-the-twin-proves, Phase 4d (the
qontinui-web half of Phase 4a; decision D8).

A `pull_request` run does not test the PR head: it tests GitHub's merge of that
head into the base, a commit named by GITHUB_SHA that the run's check rows never
mention. Runs started by different events can test different merges. Before coord
may treat a green as covering the tree that would land, the run has to say which
tree it had. This script says so, as one completed check run on the PR head:

    name         land-licence/attested-tree (<workflow name>)
    external_id  <run id>/<run attempt>
    title        <tree hash>
    summary      {"first_parent": P, "merge_commit": C, "second_parent": H,
                  "tree": T}   (JSON and nothing else)

The conclusion is `neutral`: the check is a record, not a verdict on the PR.
`external_id` is the only link to the run: GitHub, not this request, picks the
check suite the row lands in. Re-running only the failed jobs starts an attempt
in which an attesting job that already passed does not run, so that attempt has
no row of its own.

FAILS TOWARD "NOT ATTESTED". Every way of not knowing (another event, a fork
head, no token, HEAD not at GITHUB_SHA, a commit that is not a two-parent merge
of this PR's head, a git or HTTP failure) publishes nothing. The plan has coord
read a missing attestation as UNKNOWN (Phase 4b, not built when this landed).
The script exits 0 on every failure it expects, an unwritable $GITHUB_OUTPUT
included, and the step soft-fails on the rest, so neither can change the colour
of the job.

Parents are read from the raw commit object, not `HEAD^1`: the checkout is
depth 1, where git's shallow graft hides them from revision syntax.

OUTPUTS (to $GITHUB_OUTPUT): attested (true|false), check_run_id, reason.
Tests: backend/tests/test_attest_tree.py.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass

CHECK_NAME = "land-licence/attested-tree ({workflow})"
SHA_RE = re.compile(r"[0-9a-f]{40}")
RUN_NUMBER_RE = re.compile(r"[1-9][0-9]*")
GIT_TIMEOUT_SECS = 20
REQUEST_TIMEOUT_SECS = 20


class NotAttestedError(Exception):
    """Why this run publishes no attestation."""


@dataclass(frozen=True)
class Attestation:
    first_parent: str
    merge_commit: str
    second_parent: str
    tree: str


def one_line(text: object) -> str:
    """Collapse whitespace so a reason cannot add a line to $GITHUB_OUTPUT."""
    return " ".join(str(text).split())


def parse_commit(raw: str) -> tuple[str, list[str]]:
    """The tree and the parents named by a raw commit object's header."""
    header = raw.split("\n\n", 1)[0].split("\n")
    trees = [line[5:] for line in header if line.startswith("tree ")]
    parents = [line[7:] for line in header if line.startswith("parent ")]
    if len(trees) != 1 or not all(SHA_RE.fullmatch(s) for s in trees + parents):
        raise NotAttestedError("HEAD's commit object has no readable tree and parents")
    return trees[0], parents


def decide(
    event: str, repo: str, github_sha: str, pull: dict, head: str, tree: str, raw: str
) -> Attestation:
    """Pure decision: the attestation this checkout supports, or NotAttestedError.

    `pull` is the event payload's pull_request object, `head` and `tree` are
    `git rev-parse HEAD` and `HEAD^{tree}`, `raw` is HEAD's commit object.
    """
    if event != "pull_request":
        raise NotAttestedError(f"not a pull_request run (event={event or '?'})")
    pull_head = pull.get("head") or {}
    head_repo = (pull_head.get("repo") or {}).get("full_name")
    if not repo or head_repo != repo:
        raise NotAttestedError(f"the PR head is not in this repository ({head_repo})")
    if not SHA_RE.fullmatch(github_sha):
        raise NotAttestedError("GITHUB_SHA is not a 40-hex sha")
    if head != github_sha:
        raise NotAttestedError(f"HEAD {head or '?'} is not GITHUB_SHA {github_sha}")
    named_tree, parents = parse_commit(raw)
    if tree != named_tree:
        raise NotAttestedError("HEAD^{tree} is not the tree HEAD's commit object names")
    if len(parents) != 2:
        raise NotAttestedError(f"GITHUB_SHA has {len(parents)} parent(s), not 2")
    if parents[1] != pull_head.get("sha"):
        raise NotAttestedError("GITHUB_SHA's second parent is not this event's PR head")
    return Attestation(
        first_parent=parents[0],
        merge_commit=github_sha,
        second_parent=parents[1],
        tree=tree,
    )


def check_run_body(
    attestation: Attestation, workflow: str, run_id: str, run_attempt: str
) -> dict:
    """The Checks API request that publishes `attestation`."""
    if not workflow:
        raise NotAttestedError("GITHUB_WORKFLOW is empty")
    if not (RUN_NUMBER_RE.fullmatch(run_id) and RUN_NUMBER_RE.fullmatch(run_attempt)):
        raise NotAttestedError("GITHUB_RUN_ID/GITHUB_RUN_ATTEMPT are not numbers")
    return {
        "name": CHECK_NAME.format(workflow=workflow),
        "head_sha": attestation.second_parent,
        "external_id": f"{run_id}/{run_attempt}",
        "status": "completed",
        "conclusion": "neutral",
        "output": {
            "title": attestation.tree,
            "summary": json.dumps(asdict(attestation), sort_keys=True),
        },
    }


def git(*args: str) -> str:
    """One git read of the checkout. A replace ref never stands in for HEAD."""
    try:
        done = subprocess.run(
            ["git", *args],
            capture_output=True,
            check=True,
            encoding="utf-8",
            errors="replace",
            env={**os.environ, "GIT_NO_REPLACE_OBJECTS": "1"},
            timeout=GIT_TIMEOUT_SECS,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise NotAttestedError(f"git {args[0]} failed ({type(exc).__name__})") from exc
    return done.stdout


def publish(api: str, repo: str, token: str, body: dict) -> int:
    """Create the check run and return its id. One attempt, never a retry.

    A timed-out POST may have created the row, so a retry could publish two.
    """
    request = urllib.request.Request(
        f"{api.rstrip('/')}/repos/{repo}/check-runs",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECS) as response:
            created = json.load(response)
    except urllib.error.HTTPError as exc:
        raise NotAttestedError(f"POST check-runs -> HTTP {exc.code}") from exc
    except (OSError, ValueError) as exc:
        raise NotAttestedError(f"POST check-runs -> {type(exc).__name__}") from exc
    check_run_id = created.get("id") if isinstance(created, dict) else None
    if not isinstance(check_run_id, int):
        raise NotAttestedError("POST check-runs answered without a check run id")
    return check_run_id


def attest() -> tuple[int, str]:
    """Publish this run's attestation: (check run id, one-line reason)."""
    env = os.environ.get
    event = env("GITHUB_EVENT_NAME", "")
    pull: dict = {}
    if event == "pull_request":
        with open(env("GITHUB_EVENT_PATH", ""), encoding="utf-8") as handle:
            pull = json.load(handle).get("pull_request") or {}
    repo = env("GITHUB_REPOSITORY", "")
    attestation = decide(
        event=event,
        repo=repo,
        github_sha=env("GITHUB_SHA", ""),
        pull=pull,
        head=git("rev-parse", "HEAD").strip(),
        tree=git("rev-parse", "HEAD^{tree}").strip(),
        raw=git("cat-file", "commit", "HEAD"),
    )
    body = check_run_body(
        attestation,
        workflow=env("GITHUB_WORKFLOW", ""),
        run_id=env("GITHUB_RUN_ID", ""),
        run_attempt=env("GITHUB_RUN_ATTEMPT", ""),
    )
    token = env("GH_TOKEN", "")
    if not token:
        raise NotAttestedError("no GH_TOKEN")
    api = env("GITHUB_API_URL", "https://api.github.com")
    check_run_id = publish(api, repo, token, body)
    return check_run_id, f"tree {attestation.tree} attested as {body['name']}"


def emit(check_run_id: int | None, reason: str) -> None:
    attested = "true" if check_run_id is not None else "false"
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        try:
            with open(out, "a", encoding="utf-8") as handle:
                handle.write(f"attested={attested}\n")
                handle.write(f"check_run_id={check_run_id or ''}\n")
                handle.write(f"reason={one_line(reason)}\n")
        except OSError as exc:
            print(f"outputs not written ({type(exc).__name__})")
    print(f"attested={attested}: {one_line(reason)}")


def main() -> int:
    try:
        check_run_id, reason = attest()
    except NotAttestedError as exc:
        emit(None, f"not attested: {exc}")
    except Exception as exc:  # noqa: BLE001 -- the floor: never fail the job
        emit(None, f"not attested: script fault {type(exc).__name__}: {exc}")
    else:
        emit(check_run_id, reason)
    return 0


if __name__ == "__main__":
    sys.exit(main())
