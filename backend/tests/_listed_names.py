"""Stop a run that holds a test whose name changed since the suite was listed.

A batch of pull requests may be repaired only if the repair drops no test, and two
lists of the suite are compared to check that. A name that holds a random value or
the time looks like a dropped test, so a single one makes that check fail.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest


def refuse_changed_names(session: pytest.Session) -> None:
    """Stop the run if a test is missing from the list at ``COLLECTED_NODEIDS``.

    Only the files in the list count, and the run may lack any test of the list. So a
    run of a few tests, or a pytest that a test starts itself, is never stopped.
    """
    listed = os.environ.get("COLLECTED_NODEIDS")
    if not listed:
        return
    names = set(Path(listed).read_text(encoding="utf-8").split("\n"))
    files = {name.partition("::")[0] for name in names}
    changed = [
        item.nodeid
        for item in session.items
        if item.nodeid.partition("::")[0] in files and item.nodeid not in names
    ]
    if changed:
        raise pytest.UsageError(
            f"{len(changed)} test(s) changed their name since this job listed the "
            "suite. Give each case a fixed id:\n  " + "\n  ".join(changed)
        )
