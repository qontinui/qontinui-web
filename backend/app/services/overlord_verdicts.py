"""What the operator and the daily check said about a decision."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel

from app.schemas.overlord_activity import (
    ActivityAnswer,
    ActivityCheck,
    ActivityVerdict,
)
from app.services.overlord_activity_text import missed_sentence
from app.services.overlord_decision import Decision, object_of, time_of

BY_OPERATOR = ("operator_page", "operator_relayed")


def verdict_of(decision: Decision) -> ActivityVerdict | None:
    if decision.label_kind is None or decision.label_source not in BY_OPERATOR:
        return None
    label = decision.mapped_operator_label
    note = decision.evidence.get("label_note")
    meaning = decision.evidence.get("label_meaning")
    return ActivityVerdict(
        agreed=decision.label_kind == "class" and label == decision.mapped_class,
        right_answer=label,
        false_finish=decision.label_kind == "false_finish",
        # A label that came by another way may have carried the older one's along.
        meaning=meaning
        if meaning in ("settled", "taken_back") and label == decision.mapped_class
        else None,
        comment=note if isinstance(note, str) else None,
        at=decision.recorded_at,
    )


def standing_verdict(decision: Decision) -> ActivityVerdict | None:
    """The verdict, unless the operator took it back: then nobody has judged."""
    verdict = verdict_of(decision)
    return None if verdict and verdict.meaning == "taken_back" else verdict


def check_of(decision: Decision) -> ActivityCheck | None:
    audit = decision.audit
    if not audit:
        return None
    wrong = audit.get("false_finish") is True
    recorded = audit.get("items")
    items = recorded if isinstance(recorded, list) else []
    return ActivityCheck(
        wrong=wrong,
        missed=missed_sentence(audit) if wrong else None,
        items=len(items),
        unverified=sum(object_of(i).get("state") == "unverifiable" for i in items),
        at=time_of(audit.get("audited_at")) or decision.observed_at,
    )


def was_wrong(decision: Decision) -> bool:
    """The operator's word counts more than the check's. A decision that took a
    finish back was right when they say that the finish was wrong."""
    verdict, check = standing_verdict(decision), check_of(decision)
    if verdict is None:
        return check is not None and check.wrong
    if verdict.right_answer is None:
        return decision.mapped_class is ActivityAnswer.FINISHED
    return verdict.right_answer != decision.mapped_class


class FinishCounts(BaseModel):
    """Coord's count of all finishes ever made."""

    audited: int
    false_finish: int
    unchecked_due: int
    due_after_hours: int
    last_audit_at: datetime | None


@dataclass(frozen=True)
class FoundWrong:
    """That a finish was wrong, as the row says that wrote it."""

    by: Literal["check", "operator"]
    at: datetime
    missed: str | None
    right_answer: Literal["A", "B"] | None
    said_right: bool


def found_wrong(decision: Decision) -> FoundWrong | None:
    """Who was first to find the finish wrong, and what the operator said last.

    Later rows of the chain repeat a check and a verdict, and a later decision in the
    same chain can stand without them.
    """
    checked: ActivityCheck | None = None
    said: ActivityVerdict | None = None
    last: ActivityVerdict | None = None
    audit_before: Mapping[str, Any] = {}
    for row in decision.history or [decision]:
        if row.audit and row.audit != audit_before:
            check = check_of(row)
            checked = check if check and check.wrong else None
        audit_before = row.audit
        verdict = verdict_of(row) if row.label_written is not False else None
        # A verdict on a later decision of the chain says nothing about the finish.
        if verdict and (
            verdict.false_finish
            or ActivityAnswer.FINISHED in (row.mapped_class, verdict.right_answer)
        ):
            last = standing_verdict(row)
            said = last if last and last.false_finish else None
    by: Literal["check", "operator"]
    if checked and not (said and said.at < checked.at):
        by, at, missed = "check", checked.at, checked.missed
    elif said:
        by, at, missed = "operator", said.at, said.comment
    else:
        return None
    answer = last.right_answer if last else None
    return FoundWrong(
        by=by,
        at=at,
        missed=missed,
        right_answer=None if answer == "E" else answer,
        said_right=last is not None and answer == "E" and last.at > at,
    )
