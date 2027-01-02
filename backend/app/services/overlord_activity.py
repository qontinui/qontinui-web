"""From the overlord's decisions to the answer behind its Activity page.

Pure: ``overlord_activity_reads`` asks coord and ``overlord_activity_text`` words
the sentences. A session has one line, and its newest look decides; the follow-ups
that coord started for it have lines of their own, one for each gate.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Literal

from app.schemas.overlord_activity import (
    ActivityAnswer,
    ActivityChecks,
    ActivityGroup,
    ActivityHours,
    ActivityLine,
    ActivityMessage,
    ActivityOwnWork,
    ActivityPart,
    ActivityQuestion,
    ActivityRun,
    ActivitySession,
    ActivityUse,
    ActivityWork,
    CouldNotStart,
    DecisionRef,
    FollowUpCounts,
    FollowUpResult,
    GroupCounts,
    NoRuleCase,
    OverlordActivity,
    OverruledRule,
    VerdictCounts,
    WrongFinish,
)
from app.services.overlord_activity_text import (
    QUESTION_MAX,
    SENTENCE_MAX,
    cut,
    finished_sentence,
    follow_up,
    message_text,
    needs_you_sentence,
    one_line,
    unreadable_sentence,
    went_on_sentence,
    work_left_sentence,
)
from app.services.overlord_decision import (
    Decision,
    looks_since,
    newest_looks,
    object_of,
    texts_of,
    unique,
    work_of,
)
from app.services.overlord_items import (
    STILL_OPEN,
    ItemState,
    has_gate,
    items_of,
    own_items,
)
from app.services.overlord_verdicts import (
    FinishCounts,
    check_of,
    found_wrong,
    standing_verdict,
    verdict_of,
    was_wrong,
)

#: The newest runs, and the newest cases without a rule, that an answer lists.
MAX_LISTED = 200
MAX_WRONG_ONES = 50
#: The wrong decisions of one rule or comment that an answer names.
_MAX_WRONG_NAMED = 5

_DAY = timedelta(hours=24)
_CHECK_LATE = timedelta(hours=36)

# ---- Questions to the operator -----------------------------------------------


@dataclass(frozen=True)
class Question:
    """A question to the operator, as coord holds it."""

    waits: bool
    text: str | None
    recommendation: str | None
    since: datetime


def question_of(row: Mapping[str, Any]) -> Question:
    """A question from coord. Its list of those that wait names no status."""
    text, advice = row.get("question"), row.get("recommendation")
    return Question(
        waits=row.get("status", "pending") == "pending",
        text=cut(one_line(text), QUESTION_MAX) if text else None,
        recommendation=cut(one_line(advice), QUESTION_MAX) if advice else None,
        since=datetime.fromisoformat(row["created_at"]),
    )


@dataclass(frozen=True)
class Questions:
    by_id: Mapping[str, Question] = field(default_factory=dict)
    #: True: every question that still waits for the operator is in ``by_id``.
    all_waiting: bool = False

    def waits(self, question_id: str) -> bool | None:
        """None: that is not known."""
        known = self.by_id.get(question_id)
        if known is None:
            return False if self.all_waiting else None
        return known.waits

    def open_of(self, decision: Decision) -> list[ActivityQuestion]:
        """Those that wait, or of which that is not known."""
        listed = []
        for id in decision.question_ids:
            if self.waits(id) is not False:
                known = self.by_id.get(id)
                listed.append(
                    ActivityQuestion(
                        id=id,
                        text=known.text if known else None,
                        recommendation=known.recommendation if known else None,
                        since=known.since if known else None,
                    )
                )
        return listed


def needs_you(decision: Decision, questions: Questions, now: datetime) -> bool | None:
    """Whether the decision still waits for the operator. None: that is not known.

    Nobody can answer a decision that asked nothing. It waits for a day, and the
    operator's word about the decision itself settles it.
    """
    if decision.mapped_class is not ActivityAnswer.NEEDS_OPERATOR:
        return False
    asked = [questions.waits(id) for id in decision.question_ids]
    if asked:
        return True if True in asked else None if None in asked else False
    if standing_verdict(decision):
        return False
    return True if now - decision.at <= _DAY else None


def waiting_from_before(
    asked: Iterable[Decision],
    looks: Iterable[Decision],
    questions: Questions,
    now: datetime,
) -> list[Decision]:
    """What may still wait for the operator about sessions without a look in the
    window: the newest decision of each, newest first."""
    seen = {look.line_key for look in looks}
    newest = newest_looks(unique(asked))
    return [
        decision
        for key, decision in newest.items()
        if key not in seen and needs_you(decision, questions, now) is not False
    ]


# ---- Lines -------------------------------------------------------------------


def _group(decision: Decision, work: ActivityWork, waits: bool | None) -> ActivityGroup:
    answer = decision.mapped_class
    if answer is ActivityAnswer.NEEDS_OPERATOR:
        return ActivityGroup.WORK_LEFT if waits is False else ActivityGroup.NEEDS_YOU
    if work is ActivityWork.FOLLOW_UP:
        return ActivityGroup.FOLLOW_UPS
    if answer is ActivityAnswer.UNREADABLE:
        return ActivityGroup.UNREADABLE
    if answer is ActivityAnswer.FINISHED:
        return ActivityGroup.FINISHED
    if decision.inside:
        return ActivityGroup.WENT_ON
    return ActivityGroup.MESSAGES if decision.sent_message else ActivityGroup.WORK_LEFT


def _sentence(decision: Decision, group: ActivityGroup, waits: bool | None) -> str:
    """Why: in the run's own words, or made from what it wrote down."""
    evidence, answer = decision.evidence, decision.mapped_class
    reason = evidence.get("plain_reason")
    if isinstance(reason, str) and reason.strip():
        return cut(one_line(reason), SENTENCE_MAX)
    if answer is ActivityAnswer.UNREADABLE:
        return unreadable_sentence(decision.inputs_unreadable)
    if answer is ActivityAnswer.NEEDS_OPERATOR:
        asked = bool(decision.question_ids)
        return needs_you_sentence(evidence, waits=waits is True, asked=asked)
    if answer is ActivityAnswer.FINISHED:
        already = group is ActivityGroup.FOLLOW_UPS
        return finished_sentence(evidence, already=already)
    if group is ActivityGroup.FOLLOW_UPS:
        return follow_up(evidence).sentence
    if group is ActivityGroup.WENT_ON:
        return went_on_sentence(evidence)
    return work_left_sentence(evidence)


def _result(decision: Decision) -> FollowUpResult:
    """What became of a follow-up. An item that is open is not done already, whatever
    the run answered."""
    if decision.mapped_class is ActivityAnswer.UNREADABLE:
        return FollowUpResult.UNREADABLE
    still_open = any(item.state in STILL_OPEN for item in items_of(decision.evidence))
    if decision.mapped_class is ActivityAnswer.FINISHED and not still_open:
        return FollowUpResult.ALREADY_DONE
    return follow_up(decision.evidence).result


#: How the record's ``bound`` begins when the session was not marked finished.
_NOT_MARKED: tuple[
    tuple[Literal["held_back", "unread", "already", "changed"], tuple[str, ...]], ...
] = (
    ("held_back", ("closeout-guard", "finish-guard")),
    ("unread", ("reads-incomplete",)),
    ("already", ("already-finished", "finish-already-declared")),
    ("changed", ("target-changed",)),
)


def _finish(
    decision: Decision,
) -> Literal["done", "held_back", "unread", "already", "changed", "not_marked"] | None:
    if decision.verb != "finish+close":
        return None
    if decision.carried_out:
        return "done"
    bound = str(decision.evidence.get("bound")).lower()
    for why, starts in _NOT_MARKED:
        if bound.startswith(starts):
            return why
    return "not_marked"


#: In this order: "held: … none is closed since 14:02" speaks of an open tab, and
#: "another runner may host it, or it has exited" does not say.
_TAB: tuple[tuple[re.Pattern[str], Literal["closed", "open"] | None], ...] = (
    (re.compile(r"^held:", re.I), "open"),
    (re.compile(r"\b(?:may|might|perhaps)\b", re.I), None),
    (re.compile(r"\bnot (?:yet )?(?:closed|gone|exited)\b", re.I), "open"),
    (re.compile(r"\b(?:closed|gone|exited)\b", re.I), "closed"),
    (re.compile(r"^runner\b|\bown session\b", re.I), "open"),
)


def _tab(decision: Decision) -> Literal["closed", "open"] | None:
    """What the record says about the tab: a few words, or an object of them."""
    close = decision.evidence.get("close")
    for text in texts_of(list(close.values()) if isinstance(close, dict) else [close]):
        for words, tab in _TAB:
            if words.search(text):
                return tab
    return None


def _moved_by(decision: Decision) -> Literal["gate", "note", "nobody"] | None:
    """What moves work that is left; None when the record does not say."""
    evidence = decision.evidence
    states = {item.state for item in items_of(evidence)} - {ItemState.DONE}
    if decision.gate and not states & STILL_OPEN:
        return "note"
    if (
        object_of(evidence.get("regrade")).get("gate_id")
        or has_gate(evidence)
        or states == {ItemState.WATCHED}
    ):
        return "gate"
    if (
        evidence.get("capture")
        or evidence.get("blocker_findings")
        or ItemState.NOTED in states
    ):
        return "note"
    return "nobody" if states - {ItemState.UNKNOWN} else None


_CAME_OF_IT: Mapping[
    str | None, Literal["went_on", "no_change", "queued", "waiting"]
] = {
    "did_work": "went_on",
    "resumed": "went_on",
    "no_change": "no_change",
    "queued": "queued",
    "delivered": "waiting",
}


def _message(decision: Decision) -> ActivityMessage | None:
    if not decision.sent_message:
        return None
    return ActivityMessage(
        text=message_text(decision.evidence.get("drafted_text")),
        came_of_it=_CAME_OF_IT.get(decision.outcome, "not_recorded"),
    )


def _own_work(decision: Decision) -> ActivityOwnWork | None:
    """How the items stand that the run did itself; None when it names no state."""
    states = Counter(item.state for item in own_items(decision.evidence))
    del states[ItemState.UNKNOWN]
    if not states:
        return None
    return ActivityOwnWork(
        done=states[ItemState.DONE] + states[ItemState.NOTED],
        watched=states[ItemState.WATCHED],
        open=sum(states[state] for state in STILL_OPEN),
    )


def _line(decision: Decision, records: CoordRecords) -> ActivityLine:
    work = work_of(decision)
    waits = needs_you(decision, records.questions, records.read_at)
    group = _group(decision, work, waits)
    result = _result(decision) if group is ActivityGroup.FOLLOW_UPS else None
    moves: Literal["gate", "note", "answer", "nobody"] | None = None
    if group is ActivityGroup.WORK_LEFT or result is FollowUpResult.OPEN:
        asked = decision.mapped_class is ActivityAnswer.NEEDS_OPERATOR
        moves = "answer" if asked else _moved_by(decision)
    return ActivityLine(
        id=decision.intervention_id,
        session=records.session(decision),
        computer=records.computer(decision),
        at=decision.at,
        answer=decision.mapped_class,
        work=work,
        group=group,
        sentence=_sentence(decision, group, waits),
        result=result,
        finish=_finish(decision),
        tab=_tab(decision),
        moves=moves,
        message=_message(decision),
        own_work=_own_work(decision) if group is ActivityGroup.WENT_ON else None,
        questions=records.questions.open_of(decision),
        verdict=verdict_of(decision),
        check=check_of(decision),
    )


# ---- Rules and comments ------------------------------------------------------


def _version(value: Any) -> int | None:
    return value if isinstance(value, int) else None


def _runs(decisions: Sequence[Decision]) -> list[ActivityRun]:
    runs = []
    for decision in decisions[:MAX_LISTED]:
        read = object_of(decision.evidence.get("rules_read"))
        runs.append(
            ActivityRun(
                at=decision.at,
                rules=_version(read.get("rules")),
                comments=_version(read.get("examples")),
            )
        )
    return runs


def _ref(decision: Decision) -> DecisionRef:
    return DecisionRef(
        id=decision.intervention_id,
        session=decision.claude_code_session_id or decision.session_id,
    )


def _used(decisions: Sequence[Decision], kind: str) -> dict[str, ActivityUse]:
    """How often each rule or comment decided, by its id."""
    uses: dict[str, ActivityUse] = {}
    for decision in decisions:
        named = texts_of(object_of(decision.evidence.get("decided_by")).get(kind))
        for name in dict.fromkeys(named):
            use = uses.setdefault(
                name,
                ActivityUse(
                    decided=0,
                    finished=0,
                    kept_open=0,
                    follow_ups=0,
                    wrong=0,
                    wrong_ones=[],
                    last_at=decision.at,
                    last=_ref(decision),
                ),
            )
            use.decided += 1
            if decision.gate:
                use.follow_ups += 1
            elif decision.mapped_class is ActivityAnswer.FINISHED:
                use.finished += 1
            elif decision.mapped_class is not ActivityAnswer.UNREADABLE:
                use.kept_open += 1
            if was_wrong(decision):
                use.wrong += 1
                if use.wrong <= _MAX_WRONG_NAMED:
                    use.wrong_ones.append(_ref(decision))
    return uses


def _without_rule(
    decisions: Sequence[Decision], records: CoordRecords
) -> list[NoRuleCase]:
    cases = []
    for decision in decisions:
        missing = object_of(decision.evidence.get("decided_by")).get("no_rule")
        if isinstance(missing, str) and missing:
            cases.append(
                NoRuleCase(
                    id=decision.intervention_id,
                    session=records.session(decision),
                    at=decision.at,
                    missing=cut(one_line(missing), QUESTION_MAX),
                )
            )
    return cases[:MAX_LISTED]


def _overruled(decisions: Sequence[Decision]) -> list[OverruledRule]:
    cases = []
    for decision in decisions:
        pairs = object_of(decision.evidence.get("decided_by")).get("overruled")
        for pair in pairs if isinstance(pairs, list) else []:
            rule, comment = object_of(pair).get("rule"), object_of(pair).get("example")
            if isinstance(rule, str) and isinstance(comment, str):
                cases.append(
                    OverruledRule(
                        decision=_ref(decision),
                        rule=rule,
                        comment=comment,
                        at=decision.at,
                    )
                )
    return cases[:MAX_LISTED]


# ---- The answer --------------------------------------------------------------


@dataclass(frozen=True, kw_only=True)
class CoordRecords:
    """What coord answered for one window. ``None``: it did not answer that."""

    read_at: datetime
    hours: ActivityHours
    longest: ActivityHours = ActivityHours.MONTH
    #: The decisions whose newest row is from the window.
    decisions: Sequence[Decision]
    #: False: some of them could not be read.
    all_read: bool = True
    #: What could not be read, one sentence each.
    gaps: Sequence[str] = ()
    questions: Questions = Questions(all_waiting=True)
    #: Decisions from before the window that may still wait for the operator.
    older: Sequence[Decision] = ()
    #: Names, by the device that recorded a decision.
    computers: Mapping[str, str] = field(default_factory=dict)
    #: What each session is about, by its Claude Code id.
    titles: Mapping[str, str] = field(default_factory=dict)
    finishes: FinishCounts | None = None
    #: The wrong finishes, with the next look at each session after that.
    wrong: Sequence[tuple[Decision, datetime | None]] | None = None
    passes: Sequence[datetime] | None = None
    could_not_start: CouldNotStart | None = None

    @property
    def since(self) -> datetime:
        return self.read_at - timedelta(hours=self.hours)

    def session(self, decision: Decision) -> ActivitySession:
        return ActivitySession(
            id=decision.claude_code_session_id,
            coord_id=decision.session_id,
            title=self.titles.get(decision.claude_code_session_id or ""),
        )

    def computer(self, decision: Decision) -> str | None:
        """The name of the computer that judged, or the start of its id."""
        device = decision.judged_by
        return self.computers.get(device, device[:8]) if device else None


def _checks(records: CoordRecords) -> ActivityChecks | None:
    counts = records.finishes
    if counts is None:
        return None
    return ActivityChecks(
        checked=counts.audited,
        wrong=counts.false_finish,
        unchecked=counts.unchecked_due,
        due_after_hours=counts.due_after_hours,
        last_at=counts.last_audit_at,
        wrong_ones=None if records.wrong is None else _wrong_ones(records),
    )


def _wrong_ones(records: CoordRecords) -> list[WrongFinish]:
    """The finishes that turned out wrong, the newest finding first."""
    wrong_ones = []
    for decision, looked_again_at in records.wrong or []:
        rows = decision.history or [decision]
        if found := found_wrong(decision):
            wrong_ones.append(
                WrongFinish(
                    id=decision.intervention_id,
                    session=records.session(decision),
                    finished_at=next((r.at for r in rows if r.marked_finished), None),
                    found_at=found.at,
                    found_by=found.by,
                    missed=found.missed,
                    right_answer=found.right_answer,
                    said_right=found.said_right,
                    looked_again_at=looked_again_at,
                )
            )
    return sorted(wrong_ones, key=lambda wrong: wrong.found_at, reverse=True)


def _parts(records: CoordRecords, looks: Sequence[Decision]) -> list[ActivityPart]:
    last: dict[ActivityWork, datetime] = {}
    for look in looks:
        last.setdefault(work_of(look), look.at)

    def part(
        name: Literal[
            "open_tabs", "closed_sessions", "follow_ups", "daily_check", "single_runs"
        ],
        last_at: datetime | None,
        *,
        known: bool,
        late_after: timedelta | None = None,
    ) -> ActivityPart:
        """``late_after``: it starts by itself. Without that it runs on order."""
        state: Literal["fine", "late", "none", "unknown"]
        if last_at and last_at >= records.read_at - (
            late_after or timedelta(hours=records.hours)
        ):
            state = "fine"
        elif not known:
            state = "unknown"
        else:
            state = "late" if late_after else "none"
        return ActivityPart(part=name, last_at=last_at, state=state)

    passes, finishes, all_read = records.passes, records.finishes, records.all_read
    return [
        part("open_tabs", max(passes or [], default=None), known=passes is not None),
        part(
            "closed_sessions",
            last.get(ActivityWork.CLOSED),
            known=all_read,
            late_after=_DAY,
        ),
        part("follow_ups", last.get(ActivityWork.FOLLOW_UP), known=all_read),
        part(
            "daily_check",
            finishes.last_audit_at if finishes else None,
            known=finishes is not None,
            late_after=_CHECK_LATE,
        ),
        part("single_runs", last.get(ActivityWork.TAB), known=all_read),
    ]


def build_activity(records: CoordRecords) -> OverlordActivity:
    """The whole answer, with every line."""
    looks = looks_since(records.decisions, records.since)
    lines: list[ActivityLine] = []
    may_need_you: list[ActivityLine] = []
    for decision in [*newest_looks(looks).values(), *records.older]:
        known = needs_you(decision, records.questions, records.read_at) is not None
        (lines if known else may_need_you).append(_line(decision, records))
    groups = Counter(line.group for line in lines)
    results = Counter(line.result for line in lines)
    verdicts = [
        verdict
        for look in looks
        if (verdict := verdict_of(look)) and verdict.meaning is None
    ]
    return OverlordActivity(
        read_at=records.read_at,
        hours=records.hours,
        since=records.since,
        complete=not records.gaps,
        gap=" ".join(records.gaps) or None,
        longest=records.longest,
        counts=GroupCounts(**{group: groups[group] for group in ActivityGroup}),
        follow_ups=FollowUpCounts(**{r: results[r] for r in FollowUpResult}),
        follow_ups_asking=sum(
            any(question.since for question in line.questions)
            for line in lines
            if line.group is ActivityGroup.FOLLOW_UPS
        ),
        lines=lines,
        may_need_you=may_need_you,
        verdicts=VerdictCounts(
            given=len(verdicts), agreed=sum(verdict.agreed for verdict in verdicts)
        ),
        checks=_checks(records),
        parts=_parts(records, looks),
        could_not_start=records.could_not_start,
        runs=_runs(looks),
        rules_used=_used(looks, "rules"),
        comments_used=_used(looks, "examples"),
        no_rule=_without_rule(looks, records),
        overruled=_overruled(looks),
    )


def shown(
    activity: OverlordActivity, *, lines: bool, follow_ups: bool
) -> OverlordActivity:
    """The answer with the lines that one request asked for."""
    listed = [
        line
        for line in activity.lines
        if lines and (follow_ups or line.group is not ActivityGroup.FOLLOW_UPS)
    ]
    may_need_you = activity.may_need_you if lines else []
    return activity.model_copy(update={"lines": listed, "may_need_you": may_need_you})
