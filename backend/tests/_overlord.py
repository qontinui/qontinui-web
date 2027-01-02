"""Short invented decisions of the overlord, for the tests of its Activity page."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from itertools import count
from typing import Any
from uuid import UUID

from app.schemas.overlord_activity import (
    ActivityHours,
    ActivityLine,
    OverlordActivity,
)
from app.services.overlord_activity import CoordRecords, build_activity
from app.services.overlord_decision import EVIDENCE_KEYS, Decision

NOW = datetime(2027, 1, 2, 12, tzinfo=UTC)
_numbers = count(1)


def ago(hours: float) -> datetime:
    return NOW - timedelta(hours=hours)


def new_id() -> str:
    return str(UUID(int=next(_numbers)))


def items(*recorded: tuple[str, str]) -> dict[str, Any]:
    """What a run records of the work it found: ``(state, text)`` of each item."""
    return {"owed_items": [{"state": s, "item": text} for s, text in recorded]}


def follow_up(gate: str = "1") -> dict[str, Any]:
    """What a run records that coord started for a gate that had died."""
    return {"regrade_of": {"blocker_key": f"obligation-{gate}"}}


def look(
    answer: str = "A",
    *,
    hours_ago: float = 1,
    evidence: dict[str, Any] | None = None,
    **fields: Any,
) -> Decision:
    """A decision about a session of its own, unless the test names one. Of its
    evidence coord serves what it is asked for."""
    at = ago(hours_ago).isoformat()
    row = {
        "intervention_id": new_id(),
        "claude_code_session_id": new_id(),
        "observed_at": at,
        "recorded_at": at,
        "mapped_class": answer,
        "verb": "leave",
        "inputs_unreadable": [],
        "evidence": {
            key: value
            for key, value in (evidence or {}).items()
            if key in EVIDENCE_KEYS
        },
    }
    return Decision.model_validate(row | fields)


def activity_of(*decisions: Decision, **records: Any) -> OverlordActivity:
    known: dict[str, Any] = {"read_at": NOW, "hours": ActivityHours.DAY}
    return build_activity(CoordRecords(decisions=decisions, **(known | records)))


def line_of(decision: Decision, **records: Any) -> ActivityLine:
    (line,) = activity_of(decision, **records).lines
    return line
