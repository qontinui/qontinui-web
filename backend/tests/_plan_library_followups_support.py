"""Helpers shared by the plan-library follow-up test modules.

``test_plan_library_followups`` (the HTTP and crud contract) and
``test_plan_library_followups_concurrency`` (real concurrent writers) both
need a collision-free slug; it lives here so neither imports the other's
test module.
"""

from __future__ import annotations

from uuid import uuid4


def unique_slug(stem: str) -> str:
    return f"{stem}-{uuid4().hex[:10]}"
