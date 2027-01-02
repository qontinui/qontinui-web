"""One decision of the overlord about one session, as coord's ledger serves it.

A decision is a chain of rows: the run writes the first, and the daily check, the
operator's verdict and what came of a message each add one that repeats the rest.
The list names the newest row of each chain.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel

from app.schemas.overlord_activity import ActivityAnswer, ActivityWork
from app.services.overlord_activity_text import UUID_PATTERN

#: What web reads from a decision's evidence: all that is asked of coord, which
#: serves at most 32 keys.
EVIDENCE_KEYS = (
    "audit",
    "blocker_findings",
    "blocker_key",
    "bound",
    "caller",
    "capture",
    "close",
    "decided_by",
    "door",
    "drafted_text",
    "executed",
    "handed_off_to",
    "handoff",
    "invoked_by",
    "label_meaning",
    "label_note",
    "launcher",
    "owed",
    "owed_item",
    "owed_items",
    "owed_work",
    "pending_question_ids",
    "plain_reason",
    "question_id",
    "regrade",
    "regrade_of",
    "rules_read",
    "run_by",
    "self_action",
    "sweep",
    "swept_by",
    "wait_gates",
)


def time_of(value: Any) -> datetime | None:
    """A recorded time, or None when it is not one."""
    try:
        moment = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def object_of(value: Any) -> Mapping[str, Any]:
    """The object an agent wrote; empty when it is none."""
    return value if isinstance(value, dict) else {}


def texts_of(value: Any) -> list[str]:
    """The texts of a list an agent wrote; empty when it is none."""
    listed = value if isinstance(value, list) else []
    return [text for text in listed if isinstance(text, str) and text]


_IS_ID = re.compile(UUID_PATTERN, re.I)
#: The verbs by which a run tells a session to go on.
_GO_ON = ("nudge", "gate-register-nudge", "redirect")
#: What has one line on the page.
LineKey = tuple[str, str | None]


class Decision(BaseModel):
    intervention_id: str
    session_id: str | None = None
    claude_code_session_id: str | None = None
    observed_at: datetime
    recorded_at: datetime
    mapped_class: ActivityAnswer
    verb: str
    question_id: str | None = None
    outcome: str | None = None
    executed: bool | None = None
    label_kind: str | None = None
    label_source: str | None = None
    label_written: bool | None = None
    mapped_operator_label: Literal["A", "B", "E"] | None = None
    recorded_by_device_id: str | None = None
    inputs_unreadable: list[Any]
    evidence: dict[str, Any]
    #: The chain, oldest first, where it was asked for. Its rows have none themselves.
    history: list[Decision] = []
    history_truncated: bool = False
    judged_by_device_id: str | None = None

    @property
    def audit(self) -> Mapping[str, Any]:
        """What the daily check wrote on a finish; empty without one."""
        return object_of(self.evidence.get("audit"))

    @property
    def at(self) -> datetime:
        """When the session was looked at. A check puts its own time on the row."""
        return time_of(self.audit.get("finish_observed_at")) or self.observed_at

    @property
    def gate(self) -> str | None:
        """The gate whose own follow-up had died, when coord started the run for it."""
        blocker = object_of(self.evidence.get("regrade_of")).get("blocker_key")
        named = str(blocker or self.evidence.get("blocker_key"))
        return named if named.startswith("obligation-") else None

    @property
    def line_key(self) -> LineKey:
        """A follow-up names the session that it works for, and says nothing about how
        that session stands: it has a line for its gate. A decision that names no
        session stands alone."""
        session = self.claude_code_session_id or self.session_id
        return session or self.intervention_id, self.gate

    @property
    def judged_by(self) -> str | None:
        """The device of the first row: a later one can come from another computer or
        from the page. An older coord does not name it apart from the chain."""
        if self.judged_by_device_id or not self.history or self.history_truncated:
            return self.judged_by_device_id
        return self.history[0].recorded_by_device_id

    @property
    def carried_out(self) -> bool:
        """Older runs wrote this into the evidence instead of the column."""
        if self.executed is not None:
            return self.executed
        return self.evidence.get("executed") is True

    @property
    def marked_finished(self) -> bool:
        return self.verb == "finish+close" and self.carried_out

    @property
    def _told_to_go_on(self) -> bool:
        """A message that was only drafted told nobody anything."""
        return self.verb in _GO_ON and self.carried_out

    @property
    def inside(self) -> bool:
        """The run was in the session itself and worked there. Some older records name
        no door, and only list what the run did."""
        return bool(self.evidence.get("self_action")) and (
            self.evidence.get("door") == "self" or self._told_to_go_on
        )

    @property
    def sent_message(self) -> bool:
        to_itself = self.inside or self.evidence.get("door") == "self"
        return self._told_to_go_on and not to_itself

    @property
    def question_ids(self) -> list[str]:
        """The questions it asked. Only real ids: they become part of an address."""
        named = [
            self.question_id,
            self.evidence.get("question_id"),
            *texts_of(self.evidence.get("pending_question_ids")),
        ]
        return [id for id in dict.fromkeys(texts_of(named)) if _IS_ID.fullmatch(id)]


_STARTED_BY = ("launcher", "invoked_by", "run_by", "caller")


def work_of(decision: Decision) -> ActivityWork:
    """Which part of the overlord looked, and so what kind of work it was."""
    if decision.gate:
        return ActivityWork.FOLLOW_UP
    evidence = decision.evidence
    swept = evidence.get("sweep") or evidence.get("swept_by")
    # The door for closed sessions is ".../sessions/unfinished/<id>/finish".
    door = "unfinished" in str(evidence.get("door"))
    if swept or door or any("sweep" in str(evidence.get(key)) for key in _STARTED_BY):
        return ActivityWork.CLOSED
    return ActivityWork.TAB


def unique(decisions: Iterable[Decision]) -> list[Decision]:
    """Each decision once, its newest row: coord's list can move between pages."""
    newest: dict[str, Decision] = {}
    for decision in decisions:
        known = newest.get(decision.intervention_id)
        if known is None or decision.recorded_at > known.recorded_at:
            newest[decision.intervention_id] = decision
    return sorted(newest.values(), key=lambda d: (d.at, d.recorded_at), reverse=True)


def looks_since(decisions: Iterable[Decision], since: datetime) -> list[Decision]:
    """The looks of a window, newest first. Coord also lists older ones that were
    checked inside it."""
    return [decision for decision in unique(decisions) if decision.at >= since]


def newest_looks(decisions: Iterable[Decision]) -> dict[LineKey, Decision]:
    """The newest decision of each line. ``decisions``: newest first."""
    newest: dict[LineKey, Decision] = {}
    for decision in decisions:
        newest.setdefault(decision.line_key, decision)
    return newest


def looks_after(
    looks: Sequence[Decision], decision: Decision, moment: datetime
) -> list[Decision]:
    """The looks at the decision's session after a time."""
    return [
        look
        for look in looks
        if look.line_key == decision.line_key and look.at > moment
    ]
