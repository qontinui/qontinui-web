"""The numbers of the overlord's Activity page: verdicts, checks, rules, parts.

Its lines are in ``test_overlord_activity.py``.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest
from pydantic import BaseModel

from app.schemas import overlord_activity as answers
from app.schemas.overlord_activity import (
    ActivityHours,
    ActivityPart,
    CouldNotStart,
    WrongFinish,
)
from app.services.overlord_decision import EVIDENCE_KEYS, Decision
from app.services.overlord_verdicts import FinishCounts, found_wrong, was_wrong
from tests._overlord import NOW, activity_of, ago, follow_up, line_of, look, new_id

# ---- Verdicts ----------------------------------------------------------------


def _label(
    answer: str | None, *, kind: str = "class", by: str = "operator_page"
) -> dict[str, Any]:
    return {"label_kind": kind, "label_source": by, "mapped_operator_label": answer}


def _verdict(answer: str, **fields: Any) -> dict[str, Any] | None:
    verdict = line_of(look(answer, **fields)).verdict
    return verdict and verdict.model_dump(exclude={"at"})


def test_a_verdict_agrees_when_it_names_the_same_answer() -> None:
    assert _verdict("E", **_label("E")) == {
        "agreed": True,
        "right_answer": "E",
        "false_finish": False,
        "meaning": None,
        "comment": None,
    }
    note = {"label_note": "The docs are open."}
    assert _verdict("E", **_label("A"), evidence=note) == {
        "agreed": False,
        "right_answer": "A",
        "false_finish": False,
        "meaning": None,
        "comment": "The docs are open.",
    }


def test_a_false_finish_never_agrees() -> None:
    """Also on a decision that took the finish back: it blames the finish."""
    for answer in (None, "A"):
        assert _verdict("A", **_label(answer, kind="false_finish")) == {
            "agreed": False,
            "right_answer": answer,
            "false_finish": True,
            "meaning": None,
            "comment": None,
        }


def test_only_the_operators_label_is_a_verdict() -> None:
    assert _verdict("E", **_label("A", by="operator_relayed")) is not None
    assert _verdict("E", **_label("A", by="agent")) is None
    assert _verdict("E", **_label("A", by="recheck_gate")) is None
    assert _verdict("E") is None


def test_verdicts_are_counted_over_every_look_of_the_window() -> None:
    """A wrong finish is looked at again, and its verdict must not drop out then."""
    session = new_id()
    activity = activity_of(
        look("A", hours_ago=1, claude_code_session_id=session),
        look(
            "E",
            hours_ago=2,
            claude_code_session_id=session,
            **_label("A", kind="false_finish"),
        ),
        look("E", hours_ago=3, **_label("E")),
        look("A", hours_ago=4, evidence=follow_up(), **_label("A")),
        look("E", hours_ago=5),
        look("E", hours_ago=90, **_label("E")),
    )
    assert activity.verdicts.model_dump() == {"given": 3, "agreed": 2}


@pytest.mark.parametrize("meaning", ["settled", "taken_back"])
def test_settled_and_taken_back_are_no_agreement(meaning: str) -> None:
    """Both store the overlord's own answer, and neither judges it."""
    line = look("E", evidence={"label_meaning": meaning}, **_label("E"))
    activity = activity_of(line, look("E", hours_ago=2, **_label("E")))
    assert activity.verdicts.model_dump() == {"given": 1, "agreed": 1}
    verdict = line_of(line).verdict
    assert verdict and verdict.meaning == meaning
    other = look("E", evidence={"label_meaning": meaning}, **_label("A"))
    verdict = line_of(other).verdict
    assert verdict and verdict.meaning is None


# ---- Checks ------------------------------------------------------------------


def _audit(*, wrong: bool, at: datetime, finished: float = 20) -> dict[str, Any]:
    return {
        "false_finish": wrong,
        "failed_check": "phase-3-obligations-coverage" if wrong else None,
        "finish_observed_at": ago(finished).isoformat(),
        "audited_at": at.isoformat(),
    }


_MISSED = "It had not read every place where open work can be listed."


def test_a_check_says_what_was_missed() -> None:
    right = line_of(look("E", evidence={"audit": _audit(wrong=False, at=ago(2))}))
    assert right.check is not None
    assert right.check.model_dump() == {
        "wrong": False,
        "missed": None,
        "items": 0,
        "unverified": 0,
        "at": ago(2),
    }
    wrong = line_of(look("E", evidence={"audit": _audit(wrong=True, at=ago(2))}))
    assert wrong.check is not None
    assert (wrong.check.wrong, wrong.check.missed) == (True, _MISSED)
    assert line_of(look("E")).check is None


def test_a_check_says_how_much_it_could_not_verify() -> None:
    states = ("landed", "unverifiable", "watched", "unverifiable")
    audit = _audit(wrong=False, at=ago(2)) | {"items": [{"state": s} for s in states]}
    check = line_of(look("E", evidence={"audit": audit})).check
    assert check is not None
    assert (check.items, check.unverified) == (4, 2)


_COUNTS = FinishCounts(
    audited=10,
    false_finish=2,
    unchecked_due=20,
    due_after_hours=72,
    last_audit_at=ago(2),
)


def _wrong_one(*rows: Decision, looked_again: datetime | None = None) -> WrongFinish:
    """A chain of these rows, the oldest first, in the list of wrong finishes."""
    chain = rows[-1].model_copy(update={"history": list(rows)})
    checks = activity_of(finishes=_COUNTS, wrong=[(chain, looked_again)]).checks
    assert checks is not None
    assert checks.wrong_ones is not None
    (wrong,) = checks.wrong_ones
    assert wrong.id == chain.intervention_id
    return wrong


def _finish(hours_ago: float = 20) -> Decision:
    return look("E", hours_ago=hours_ago, verb="finish+close", executed=True)


def _checked(hours_ago: float, *, wrong: bool = True, **fields: Any) -> Decision:
    """The row of the daily check, or a later one that repeats it."""
    audit = _audit(wrong=wrong, at=ago(fields.pop("audited", hours_ago)))
    evidence = {"audit": audit} | fields.pop("evidence", {})
    return look("E", hours_ago=hours_ago, evidence=evidence, **fields)


def test_checks_are_not_known_without_coords_count() -> None:
    assert activity_of(finishes=None, wrong=None).checks is None
    checks = activity_of(finishes=_COUNTS, wrong=None).checks
    assert checks is not None
    assert checks.model_dump() == {
        "checked": 10,
        "wrong": 2,
        "unchecked": 20,
        "due_after_hours": 72,
        "last_at": ago(2),
        "wrong_ones": None,
    }


def test_a_finish_that_the_daily_check_found_wrong() -> None:
    wrong = _wrong_one(_finish(), _checked(5), looked_again=ago(3))
    assert wrong.model_dump(exclude={"id", "session"}) == {
        "finished_at": ago(20),
        "found_at": ago(5),
        "found_by": "check",
        "missed": _MISSED,
        "right_answer": None,
        "said_right": False,
        "looked_again_at": ago(3),
    }


def test_a_finish_that_you_found_wrong() -> None:
    """By the row that says so: later ones repeat the label, or begin without it."""
    blamed = _label("A", kind="false_finish")
    note = {"label_note": "The docs are open."}
    said = look("E", hours_ago=9, evidence=note, label_written=True, **blamed)
    later = [
        look("E", hours_ago=7, evidence=note, label_written=False, **blamed),
        _checked(6, wrong=False, evidence=note, label_written=False, **blamed),
        look("A", hours_ago=4),
    ]
    for count in range(4):
        wrong = _wrong_one(_finish(), said, *later[:count])
        assert wrong.model_dump(exclude={"id", "session", "looked_again_at"}) == {
            "finished_at": ago(20),
            "found_at": ago(9),
            "found_by": "operator",
            "missed": "The docs are open.",
            "right_answer": "A",
            "said_right": False,
        }


def test_whoever_found_it_first_is_named() -> None:
    blamed = _label("B", kind="false_finish") | {"label_written": True}
    by_you = look("E", hours_ago=9, **blamed)
    repeated = blamed | {"label_written": False}
    assert _wrong_one(_finish(), by_you, _checked(5, **repeated)).found_by == "operator"

    after_check = _checked(3, audited=5, **blamed)
    wrong = _wrong_one(_finish(), _checked(5), after_check)
    assert (wrong.found_by, wrong.found_at, wrong.right_answer) == (
        "check",
        ago(5),
        "B",
    )


def test_you_can_say_that_the_check_was_wrong() -> None:
    right = _checked(3, audited=5, label_written=True, **_label("E"))
    wrong = _wrong_one(_finish(), _checked(5), right)
    assert (wrong.found_by, wrong.said_right, wrong.right_answer) == (
        "check",
        True,
        None,
    )


def test_a_verdict_that_you_took_back_judges_no_finish() -> None:
    back = {"evidence": {"label_meaning": "taken_back"}, "label_written": True}
    after = _checked(2, audited=5, **_label("E"), **back)
    for said in (_label("E"), _label("A", kind="false_finish")):
        before = _checked(3, audited=5, label_written=True, **said)
        wrong = _wrong_one(_finish(), _checked(5), before, after)
        assert (wrong.found_by, wrong.said_right, wrong.right_answer) == (
            "check",
            False,
            None,
        )
    assert was_wrong(after)
    blamed = look("E", hours_ago=9, **_label("A", kind="false_finish"))
    taken = look("E", hours_ago=8, **_label("E"), **back)
    chain = taken.model_copy(update={"history": [_finish(), blamed, taken]})
    assert found_wrong(chain) is None


def test_wrong_finishes_are_listed_newest_first() -> None:
    chains = [_checked(30), _checked(5), _checked(9)]
    checks = activity_of(finishes=_COUNTS, wrong=[(c, None) for c in chains]).checks
    assert checks is not None
    assert checks.wrong_ones is not None
    assert [wrong.found_at for wrong in checks.wrong_ones] == [ago(5), ago(9), ago(30)]


# ---- The parts that run ------------------------------------------------------


def _part(name: str, *decisions: Decision, **records: Any) -> ActivityPart:
    parts = {part.part: part for part in activity_of(*decisions, **records).parts}
    return parts[name]


_CLOSED = {"launcher": "sweep"}


def test_what_starts_by_itself_every_half_hour_is_late_after_a_day() -> None:
    week = {"hours": ActivityHours.WEEK}
    fine = _part("closed_sessions", look(hours_ago=23, evidence=_CLOSED), **week)
    assert (fine.state, fine.last_at) == ("fine", ago(23))
    late = _part("closed_sessions", look(hours_ago=25, evidence=_CLOSED), **week)
    assert (late.state, late.last_at) == ("late", ago(25))
    assert _part("closed_sessions", **week).state == "late"


def test_what_starts_only_when_needed_or_on_order_is_never_late() -> None:
    week = {"hours": ActivityHours.WEEK}
    old = look(hours_ago=99, evidence=follow_up())
    assert _part("follow_ups", old, **week).state == "fine"
    assert _part("follow_ups").state == "none"
    assert _part("single_runs", look(hours_ago=23)).state == "fine"
    assert _part("single_runs").state == "none"
    assert _part("open_tabs", passes=[ago(3)]).state == "fine"
    assert _part("open_tabs", passes=[ago(30)]).state == "none"
    assert _part("open_tabs", passes=[]).state == "none"
    assert _part("open_tabs", passes=None).state == "unknown"


@pytest.mark.parametrize("part", ["closed_sessions", "follow_ups", "single_runs"])
def test_a_run_may_be_in_what_could_not_be_read(part: str) -> None:
    """Only missing decisions hide a run: another gap says nothing about it."""
    assert _part(part, all_read=False).state == "unknown"
    assert _part(part, gaps=["The questions are not known."]).state != "unknown"


@pytest.mark.parametrize(
    ("last", "state"), [(35, "fine"), (37, "late"), (None, "late")]
)
def test_the_daily_check_is_late_after_a_day_and_a_half(
    last: float | None, state: str
) -> None:
    at = None if last is None else ago(last)
    counts = _COUNTS.model_copy(update={"last_audit_at": at})
    part = _part("daily_check", finishes=counts)
    assert (part.state, part.last_at) == (state, at)
    assert _part("daily_check", finishes=None).state == "unknown"


# ---- Rules and comments ------------------------------------------------------


def _decided(answer: str, by: dict[str, Any], **fields: Any) -> Decision:
    evidence = fields.pop("evidence", {})
    return look(answer, evidence={"decided_by": by, **evidence}, **fields)


_BY_R1 = {"rules": ["r1"]}


def _named(decision: Decision) -> dict[str, str | None]:
    return {
        "id": decision.intervention_id,
        "session": decision.claude_code_session_id or decision.session_id,
    }


def test_how_often_a_rule_and_a_comment_decided() -> None:
    newest = _decided("E", {"rules": ["r1", "r1", "r2"], "examples": ["c1"]})
    wrong = {"audit": _audit(wrong=True, at=NOW)}
    activity = activity_of(
        newest,
        _decided("A", _BY_R1, hours_ago=2),
        _decided("B", _BY_R1, hours_ago=3),
        _decided("U", _BY_R1, hours_ago=4),
        _decided("A", _BY_R1, hours_ago=5, evidence=follow_up()),
        mistaken := _decided("E", _BY_R1, hours_ago=6, evidence=wrong),
    )
    assert activity.rules_used["r1"].model_dump() == {
        "decided": 6,
        "finished": 2,
        "kept_open": 2,
        "follow_ups": 1,
        "wrong": 1,
        "wrong_ones": [_named(mistaken)],
        "last_at": ago(1),
        "last": _named(newest),
    }
    assert activity.rules_used["r2"].decided == 1
    assert list(activity.comments_used) == ["c1"]


def test_the_five_newest_wrong_decisions_of_a_rule_are_named() -> None:
    wrong = [_decided("E", _BY_R1, hours_ago=n, **_label("A")) for n in range(1, 8)]
    use = activity_of(*reversed(wrong)).rules_used["r1"]
    assert use.wrong == 7
    assert [one.model_dump() for one in use.wrong_ones] == [
        _named(decision) for decision in wrong[:5]
    ]


@pytest.mark.parametrize(
    ("answer", "kind", "label", "check_says_wrong", "wrong"),
    [
        ("E", "class", "A", False, True),
        ("E", "class", "E", False, False),
        ("E", "false_finish", "A", False, True),
        ("E", "false_finish", None, False, True),
        # The decision took a finish back: who blames the finish agrees with it.
        ("A", "false_finish", "A", False, False),
        ("A", "false_finish", None, False, False),
        ("A", "false_finish", "B", False, True),
        # The operator has the last word.
        ("E", "class", "E", True, False),
    ],
)
def test_what_the_operator_says_counts_against_the_rules(
    answer: str, kind: str, label: str | None, check_says_wrong: bool, wrong: bool
) -> None:
    audit = {"audit": _audit(wrong=check_says_wrong, at=NOW)}
    decision = _decided(answer, _BY_R1, evidence=audit, **_label(label, kind=kind))
    assert activity_of(decision).rules_used["r1"].wrong == wrong


def test_what_no_rule_covered_and_what_a_comment_overruled() -> None:
    decision = _decided(
        "A",
        {
            "no_rule": "A session that waits\nfor a release",
            "overruled": [{"example": "c1", "rule": "r1"}, {"example": "c2"}, "r3"],
        },
    )
    activity = activity_of(decision)
    (case,) = activity.no_rule
    assert (case.id, case.missing) == (
        decision.intervention_id,
        "A session that waits for a release",
    )
    (overruled,) = activity.overruled
    assert overruled.decision.model_dump() == _named(decision)
    assert (overruled.rule, overruled.comment) == ("r1", "c1")


def test_each_run_names_the_versions_it_had_read() -> None:
    read = {"rules": 12, "examples": None, "examples_by_title": 0}
    activity = activity_of(
        look(hours_ago=2), look(hours_ago=1, evidence={"rules_read": read})
    )
    assert [run.model_dump() for run in activity.runs] == [
        {"at": ago(1), "rules": 12, "comments": None},
        {"at": ago(2), "rules": None, "comments": None},
    ]


# ---- The answer --------------------------------------------------------------


def test_an_empty_window_is_an_answer() -> None:
    started = CouldNotStart(count=0, since=ago(24))
    activity = activity_of(could_not_start=started)
    assert (activity.complete, activity.gap, activity.lines) == (True, None, [])
    assert (activity.since, activity.could_not_start) == (ago(24), started)
    assert set(activity.counts.model_dump().values()) == {0}


def test_what_is_missing_is_said() -> None:
    activity = activity_of(look(), gaps=["One thing is missing.", "Another one too."])
    assert not activity.complete
    assert activity.gap == "One thing is missing. Another one too."


def test_coord_serves_at_most_32_keys() -> None:
    assert len(EVIDENCE_KEYS) == len(set(EVIDENCE_KEYS)) <= 32


def test_no_field_of_the_answer_has_a_default() -> None:
    """A field that is forgotten must be an error, and never a silent null."""
    models = [
        model
        for model in vars(answers).values()
        if isinstance(model, type) and issubclass(model, BaseModel)
    ]
    assert answers.OverlordActivity in models
    with_default = [
        f"{model.__name__}.{name}"
        for model in models
        for name, field in model.model_fields.items()
        if not field.is_required()
    ]
    assert with_default == []
