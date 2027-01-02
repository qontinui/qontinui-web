"""What the overlord did in a window: the answer behind ``/admin/coord/overlord``.

Plan ``2027-01-01-overlord-activity-rules-and-training-in-web``, decision D9. The
field names are those of ``OverlordActivity`` in
``frontend/src/lib/api/operations/overlordActivity.ts``, where each is explained.
"""

from datetime import datetime
from enum import IntEnum, StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict


class ActivityHours(IntEnum):
    """The windows the page offers."""

    DAY = 24
    WEEK = 168
    MONTH = 720


class ActivityAnswer(StrEnum):
    WORK_LEFT = "A"
    NEEDS_OPERATOR = "B"
    FINISHED = "E"
    UNREADABLE = "U"


class ActivityWork(StrEnum):
    TAB = "tab"
    CLOSED = "closed"
    FOLLOW_UP = "follow_up"


class ActivityGroup(StrEnum):
    NEEDS_YOU = "needs_you"
    MESSAGES = "messages"
    WENT_ON = "went_on"
    WORK_LEFT = "work_left"
    UNREADABLE = "unreadable"
    FINISHED = "finished"
    FOLLOW_UPS = "follow_ups"


class FollowUpResult(StrEnum):
    DONE = "done"
    HANDED_ON = "handed_on"
    OPEN = "open"
    ALREADY_DONE = "already_done"
    UNREADABLE = "unreadable"
    NOT_RECORDED = "not_recorded"


class _Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ActivitySession(_Answer):
    id: str | None
    coord_id: str | None
    title: str | None


class ActivityQuestion(_Answer):
    id: str
    text: str | None
    recommendation: str | None
    since: datetime | None


class ActivityOwnWork(_Answer):
    done: int
    watched: int
    open: int


class ActivityMessage(_Answer):
    text: str | None
    came_of_it: Literal["went_on", "no_change", "queued", "waiting", "not_recorded"]


class ActivityVerdict(_Answer):
    agreed: bool
    right_answer: Literal["A", "B", "E"] | None
    false_finish: bool
    #: Why the overlord's own answer stands here without being agreement.
    meaning: Literal["settled", "taken_back"] | None
    comment: str | None
    at: datetime


class ActivityCheck(_Answer):
    wrong: bool
    missed: str | None
    items: int
    unverified: int
    at: datetime


class ActivityLine(_Answer):
    id: str
    session: ActivitySession
    computer: str | None
    at: datetime
    answer: ActivityAnswer
    work: ActivityWork
    group: ActivityGroup
    sentence: str
    result: FollowUpResult | None
    finish: (
        Literal["done", "held_back", "unread", "already", "changed", "not_marked"]
        | None
    )
    tab: Literal["closed", "open"] | None
    moves: Literal["gate", "note", "answer", "nobody"] | None
    message: ActivityMessage | None
    own_work: ActivityOwnWork | None
    questions: list[ActivityQuestion]
    verdict: ActivityVerdict | None
    check: ActivityCheck | None


class WrongFinish(_Answer):
    id: str
    session: ActivitySession
    finished_at: datetime | None
    found_at: datetime
    found_by: Literal["check", "operator"]
    missed: str | None
    right_answer: Literal["A", "B"] | None
    said_right: bool
    looked_again_at: datetime | None


class ActivityChecks(_Answer):
    checked: int
    wrong: int
    unchecked: int
    due_after_hours: int
    last_at: datetime | None
    wrong_ones: list[WrongFinish] | None


class ActivityPart(_Answer):
    part: Literal[
        "open_tabs", "closed_sessions", "follow_ups", "daily_check", "single_runs"
    ]
    last_at: datetime | None
    state: Literal["fine", "late", "none", "unknown"]


class DecisionRef(_Answer):
    """A decision, and the session it judged: an older one is found by that."""

    id: str
    session: str | None


class ActivityUse(_Answer):
    decided: int
    finished: int
    kept_open: int
    follow_ups: int
    wrong: int
    wrong_ones: list[DecisionRef]
    last_at: datetime
    last: DecisionRef


class NoRuleCase(_Answer):
    id: str
    session: ActivitySession
    at: datetime
    missing: str


class OverruledRule(_Answer):
    decision: DecisionRef
    rule: str
    comment: str
    at: datetime


class ActivityRun(_Answer):
    at: datetime
    rules: int | None
    comments: int | None


class GroupCounts(_Answer):
    needs_you: int
    messages: int
    went_on: int
    work_left: int
    unreadable: int
    finished: int
    follow_ups: int


class FollowUpCounts(_Answer):
    done: int
    handed_on: int
    open: int
    already_done: int
    unreadable: int
    not_recorded: int


class CouldNotStart(_Answer):
    count: int
    since: datetime


class VerdictCounts(_Answer):
    given: int
    agreed: int


class OverlordActivity(_Answer):
    read_at: datetime
    hours: ActivityHours
    since: datetime
    complete: bool
    gap: str | None
    longest: ActivityHours
    counts: GroupCounts
    follow_ups: FollowUpCounts
    follow_ups_asking: int
    lines: list[ActivityLine]
    may_need_you: list[ActivityLine]
    verdicts: VerdictCounts
    checks: ActivityChecks | None
    parts: list[ActivityPart]
    could_not_start: CouldNotStart | None
    runs: list[ActivityRun]
    rules_used: dict[str, ActivityUse]
    comments_used: dict[str, ActivityUse]
    no_rule: list[NoRuleCase]
    overruled: list[OverruledRule]
