"""The lines of the overlord's Activity page (``overlord_activity``).

Verdicts, checks, rules and the parts that run are in
``test_overlord_activity_numbers.py``.
"""

from __future__ import annotations

from typing import Any

import pytest

from app.schemas.overlord_activity import ActivityHours
from app.services.overlord_activity import (
    Question,
    Questions,
    needs_you,
    question_of,
    shown,
    waiting_from_before,
)
from app.services.overlord_decision import Decision, looks_after
from tests._overlord import (
    NOW,
    activity_of,
    ago,
    follow_up,
    items,
    line_of,
    look,
    new_id,
)


def _asking(*questions: str, **fields: Any) -> Decision:
    return look("B", evidence={"pending_question_ids": list(questions)}, **fields)


def _question(*, waits: bool = True) -> Question:
    return Question(
        waits=waits, text="Which name?", recommendation="Keep it.", since=ago(50)
    )


# ---- One line per session ----------------------------------------------------


def test_the_newest_look_at_a_session_decides() -> None:
    session = {"claude_code_session_id": new_id()}
    newest = look("E", hours_ago=1, **session)
    activity = activity_of(
        look("A", hours_ago=3, **session), newest, look("A", hours_ago=2, **session)
    )
    (line,) = activity.lines
    assert (line.id, line.answer) == (newest.intervention_id, "E")
    assert (activity.counts.finished, activity.counts.work_left) == (1, 0)


def test_a_follow_up_has_a_line_for_each_gate() -> None:
    """It names the session that it works for, and says nothing about that one."""
    session = {"claude_code_session_id": new_id()}
    activity = activity_of(
        look("E", hours_ago=5, **session),
        look("A", hours_ago=4, **session),
        look("A", hours_ago=3, evidence=follow_up("1"), **session),
        look("A", hours_ago=2, evidence=follow_up("2"), **session),
        look("E", hours_ago=1, evidence=follow_up("2"), **session),
    )
    assert [(line.group, line.answer, line.at) for line in activity.lines] == [
        ("follow_ups", "E", ago(1)),
        ("follow_ups", "A", ago(3)),
        ("work_left", "A", ago(4)),
    ]
    assert activity.counts.follow_ups == 2


def test_a_later_look_is_one_at_the_same_thing() -> None:
    session = {"claude_code_session_id": new_id()}
    first = look("E", hours_ago=9, **session)
    again = look("A", hours_ago=7, **session)
    for_a_gate = look("E", hours_ago=8, evidence=follow_up("1"), **session)
    for_it_again = look("E", hours_ago=5, evidence=follow_up("1"), **session)
    looks = [
        for_it_again,
        look("A", hours_ago=6),
        again,
        for_a_gate,
        look("E", hours_ago=8, evidence=follow_up("2"), **session),
        first,
    ]
    assert looks_after(looks, first, first.at) == [again]
    assert looks_after(looks, for_a_gate, for_a_gate.at) == [for_it_again]


def test_a_session_is_known_by_either_id_and_a_nameless_look_stands_alone() -> None:
    row = {"claude_code_session_id": None, "session_id": new_id()}
    nameless = {"claude_code_session_id": None, "session_id": None}
    looks = [
        look(hours_ago=1, **row),
        look(hours_ago=2, **row),
        look(hours_ago=3, **nameless),
        look(hours_ago=4, **nameless),
    ]
    assert [line.at for line in activity_of(*looks).lines] == [ago(1), ago(3), ago(4)]


def test_a_decision_that_was_read_twice_counts_once_with_its_newest_row() -> None:
    """Coord's list moves while its pages are read."""
    before = look("A", verb="nudge", executed=True)
    after = before.model_copy(
        update={"outcome": "did_work", "recorded_at": NOW, "observed_at": NOW}
    )
    for read in ((before, after), (after, before)):
        (line,) = activity_of(*read).lines
        assert line.message is not None
        assert line.message.came_of_it == "went_on"


def test_a_check_does_not_move_the_look_it_checked() -> None:
    """A check puts its own time on the row and names the time of the finish."""

    def checked(finished: float) -> Decision:
        audit = {"finish_observed_at": ago(finished).isoformat()}
        return look("E", hours_ago=1, evidence={"audit": audit})

    assert line_of(checked(5)).at == ago(5)
    assert activity_of(checked(80)).lines == []


def _written_by(*devices: str | None) -> dict[str, Any]:
    """A chain: one row from each of these computers, the oldest first."""
    rows = [look(recorded_by_device_id=device) for device in devices]
    return {"recorded_by_device_id": devices[-1], "history": rows}


@pytest.mark.parametrize(
    ("chain", "computer"),
    [
        ({"judged_by_device_id": "device-1"}, "tower"),
        # The daily check and a verdict add rows from elsewhere.
        (_written_by("device-1", "device-2", None), "tower"),
        (_written_by("1a2b3c4d-0000-4000", "device-1"), "1a2b3c4d"),
        # The first row is cut off, or coord names no computer.
        (_written_by("device-2", "device-1") | {"history_truncated": True}, None),
        ({"recorded_by_device_id": "device-1"}, None),
    ],
)
def test_a_line_names_the_computer_that_judged(
    chain: dict[str, Any], computer: str | None
) -> None:
    computers = {"device-1": "tower", "device-2": "laptop"}
    assert line_of(look(**chain), computers=computers).computer == computer


def test_a_line_names_the_session() -> None:
    of = look(session_id=new_id())
    session = of.claude_code_session_id
    assert session is not None
    line = line_of(of, titles={session: "New login"})
    assert line.session.model_dump() == {
        "id": session,
        "coord_id": of.session_id,
        "title": "New login",
    }
    assert line_of(of).session.title is None


# ---- Groups ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("evidence", "work"),
    [
        ({}, "tab"),
        ({"launcher": "operator", "door": "coord_send_message"}, "tab"),
        ({"launcher": "sweep-unfinished"}, "closed"),
        ({"invoked_by": "/sweep-unfinished --no-loop"}, "closed"),
        ({"run_by": "sweep-unfinished"}, "closed"),
        ({"caller": "sweep-unfinished"}, "closed"),
        ({"sweep": {"device": "tower"}}, "closed"),
        ({"swept_by": "tower"}, "closed"),
        # Some name nothing but the door for closed sessions.
        ({"door": "POST /coord/sessions/unfinished/5e55/finish"}, "closed"),
        (follow_up(), "follow_up"),
        ({"blocker_key": "obligation-1"}, "follow_up"),
        ({"blocker_key": "gate-1", "launcher": "sweep"}, "closed"),
        (follow_up() | {"launcher": "sweep"}, "follow_up"),
    ],
)
def test_which_part_of_the_overlord_looked(evidence: dict[str, Any], work: str) -> None:
    assert line_of(look(evidence=evidence)).work == work


_OWN_WORK = {"door": "self", "self_action": "resumed the work"}


@pytest.mark.parametrize(
    ("answer", "verb", "evidence", "group"),
    [
        ("A", "leave", {}, "work_left"),
        ("B", "escalate", {}, "needs_you"),
        ("E", "finish+close", {}, "finished"),
        ("U", "leave", {}, "unreadable"),
        ("A", "nudge", {"executed": True}, "messages"),
        ("A", "gate-register-nudge", {"executed": True}, "messages"),
        ("A", "redirect", {"executed": True}, "messages"),
        ("A", "nudge", {}, "work_left"),
        ("B", "nudge", {"executed": True}, "needs_you"),
        # Inside the session it wrote to nobody, whatever it calls what it did.
        ("A", "leave", _OWN_WORK, "went_on"),
        ("A", "nudge", _OWN_WORK | {"executed": True}, "went_on"),
        ("A", "nudge", {"self_action": "x", "executed": True}, "went_on"),
        ("A", "nudge", {"door": "self", "executed": True}, "work_left"),
        ("E", "finish+close", _OWN_WORK, "finished"),
        ("A", "nudge", follow_up(), "follow_ups"),
        ("A", "leave", follow_up() | _OWN_WORK, "follow_ups"),
        ("E", "leave", follow_up(), "follow_ups"),
        ("U", "leave", follow_up(), "follow_ups"),
        ("B", "leave", follow_up(), "needs_you"),
    ],
)
def test_the_group_of_a_look(
    answer: str, verb: str, evidence: dict[str, Any], group: str
) -> None:
    activity = activity_of(look(answer, verb=verb, evidence=evidence))
    assert activity.lines[0].group == group
    counts = activity.counts.model_dump()
    assert {name for name, number in counts.items() if number} == {group}


@pytest.mark.parametrize(
    ("answer", "recorded", "result", "sentence", "moves"),
    [
        ("A", [("landed", "a"), ("watched", "b")], "done", "Done: a", None),
        ("A", [("watched", "b")], "handed_on", "Handed on: b", None),
        ("A", [("landed", "a"), ("owed", "b")], "open", "Still to do: b", "nobody"),
        ("A", [("unproven", "b")], "open", "Could not prove: b", "nobody"),
        ("A", [("landed", "a"), ("recorded", "b")], "open", "Still to do: b", "note"),
        (
            "A",
            [],
            "not_recorded",
            "The record does not say what became of it.",
            None,
        ),
        ("E", [("landed", "a")], "already_done", "Was already done: a", None),
        ("E", [("landed", "a"), ("owed", "b")], "open", "Still to do: b", "nobody"),
        (
            "U",
            [],
            "unreadable",
            "Could not read the session; the record does not say why.",
            None,
        ),
    ],
)
def test_what_became_of_a_follow_up(
    answer: str,
    recorded: list[tuple[str, str]],
    result: str,
    sentence: str,
    moves: str | None,
) -> None:
    """The line and the count say the same."""
    activity = activity_of(look(answer, evidence=follow_up() | items(*recorded)))
    (line,) = activity.lines
    assert (line.result, line.sentence, line.moves) == (result, sentence, moves)
    counts = activity.follow_ups.model_dump()
    assert {name for name, number in counts.items() if number} == {result}


@pytest.mark.parametrize(
    ("evidence", "result", "sentence"),
    [
        (
            {"owed_item": "the docs"},
            "not_recorded",
            "Not known whether it was done: the docs",
        ),
        (
            {"owed_work": "the docs", "handed_off_to": "a session"},
            "handed_on",
            "Handed on: the docs",
        ),
        (
            {"owed": "the docs", "handoff": "shop#9 carries it"},
            "handed_on",
            "Handed on: the docs",
        ),
        (
            {"handoff": "shop#9 carries it"},
            "handed_on",
            "Handed on; the record does not say what.",
        ),
        (
            {"self_action": [{"did": "fixed the docs", "state_after": "landed"}]},
            "done",
            "Done: fixed the docs",
        ),
    ],
)
def test_what_became_of_a_follow_up_without_a_list_of_items(
    evidence: dict[str, Any], result: str, sentence: str
) -> None:
    line = line_of(look(evidence=follow_up() | evidence))
    assert (line.result, line.sentence) == (result, sentence)


def test_a_gate_for_other_work_does_not_move_what_a_follow_up_only_noted() -> None:
    evidence = items(("watched", "a"), ("recorded", "b")) | {"wait_gates": ["gate-1"]}
    line = line_of(look(evidence=follow_up() | evidence))
    assert (line.sentence, line.moves) == ("Still to do: b", "note")


# ---- Who needs you -----------------------------------------------------------


@pytest.mark.parametrize(
    ("waits", "group", "moves", "listed"),
    [(True, "needs_you", None, 1), (False, "work_left", "answer", 0)],
)
def test_a_decision_waits_while_its_question_does(
    waits: bool, group: str, moves: str | None, listed: int
) -> None:
    question = new_id()
    questions = Questions({question: _question(waits=waits)}, all_waiting=True)
    line = line_of(_asking(question), questions=questions)
    assert (line.group, line.moves, len(line.questions)) == (group, moves, listed)


@pytest.mark.parametrize("answer", ["A", "E"])
@pytest.mark.parametrize(("known", "asking"), [(True, 1), (False, 0), (None, 0)])
def test_a_follow_up_asks_you_something_while_its_question_waits(
    answer: str, known: bool | None, asking: int
) -> None:
    question = new_id()
    left = look(answer, evidence=follow_up() | {"pending_question_ids": [question]})
    by_id = {} if known is None else {question: _question(waits=known)}
    activity = activity_of(left, questions=Questions(by_id))
    assert activity.follow_ups_asking == asking
    assert (activity.counts.follow_ups, activity.counts.needs_you) == (1, 0)


def test_a_question_that_is_no_longer_among_those_that_wait_was_answered() -> None:
    questions = Questions({}, all_waiting=True)
    assert line_of(_asking(new_id()), questions=questions).group == "work_left"


_ASKED = "00000000-0000-4000-8000-00000000a5ed"


@pytest.mark.parametrize(
    "fields",
    [
        {"question_id": _ASKED},
        {"evidence": {"question_id": _ASKED}},
        {"evidence": {"pending_question_ids": ["not an id", _ASKED]}},
    ],
)
def test_a_question_is_named_in_any_of_three_places(fields: dict[str, Any]) -> None:
    questions = Questions({_ASKED: _question()}, all_waiting=True)
    (question,) = line_of(look("B", **fields), questions=questions).questions
    assert question.model_dump() == {
        "id": _ASKED,
        "text": "Which name?",
        "recommendation": "Keep it.",
        "since": ago(50),
    }


def test_every_question_that_waits_is_listed() -> None:
    first, answered, second = new_id(), new_id(), new_id()
    questions = Questions(
        {
            second: _question(),
            first: _question(),
            answered: _question(waits=False),
        },
        all_waiting=True,
    )
    line = line_of(_asking(first, answered, second), questions=questions)
    assert [question.id for question in line.questions] == [first, second]


def test_a_question_that_could_not_be_read_does_not_count_as_waiting() -> None:
    """ "At least 1 session needs you" has to be true."""
    unread, waiting = new_id(), new_id()
    questions = Questions({waiting: _question()}, all_waiting=False)
    activity = activity_of(_asking(unread), questions=questions)
    assert (activity.lines, activity.counts.needs_you) == ([], 0)
    (line,) = activity.may_need_you
    assert line.sentence.startswith("Was waiting for you")
    assert [question.model_dump() for question in line.questions] == [
        {"id": unread, "text": None, "recommendation": None, "since": None}
    ]

    both = line_of(_asking(unread, waiting), questions=questions)
    assert both.group == "needs_you"
    assert [question.id for question in both.questions] == [unread, waiting]


@pytest.mark.parametrize("hours", list(ActivityHours))
def test_what_asked_nothing_needs_you_for_a_day(hours: ActivityHours) -> None:
    """The same in every window: the page's first number must not follow a switch."""
    fresh, older = look("B", hours_ago=23), look("B", hours_ago=25)
    before = [older] if hours is ActivityHours.DAY else []
    activity = activity_of(fresh, older, hours=hours, older=before)
    assert [line.id for line in activity.lines] == [fresh.intervention_id]
    assert [line.id for line in activity.may_need_you] == [older.intervention_id]
    assert activity.counts.needs_you == 1


def _said(by: str) -> dict[str, Any]:
    return {
        "label_kind": "class",
        "label_source": by,
        "mapped_operator_label": "A",
    }


def test_your_verdict_settles_what_asked_nothing() -> None:
    for hours_ago in (2, 99):
        judged = look("B", hours_ago=hours_ago, **_said("operator_page"))
        assert needs_you(judged, Questions(), NOW) is False
    line = line_of(look("B", **_said("operator_page")))
    assert (line.group, line.moves) == ("work_left", "answer")

    taken_back = _said("operator_page") | {
        "mapped_operator_label": "B",
        "evidence": {"label_meaning": "taken_back"},
    }
    assert line_of(look("B", **taken_back)).group == "needs_you"

    by_an_agent = look("B", **_said("agent"))
    assert line_of(by_an_agent).group == "needs_you"
    question = new_id()
    asked = look("B", question_id=question, **_said("operator_page"))
    still_waits = Questions({question: _question()}, all_waiting=True)
    assert line_of(asked, questions=still_waits).group == "needs_you"


def test_coords_list_of_questions_names_no_status_because_all_of_them_wait() -> None:
    row = {"question": "Which\nname?", "created_at": "2027-01-01T10:00:00Z"}
    question = question_of(row)
    assert (question.waits, question.text, question.recommendation) == (
        True,
        "Which name?",
        None,
    )
    assert not question_of(row | {"status": "answered"}).waits


def test_what_waits_from_before_the_window() -> None:
    """One line per session, however old: until its question is answered, or the
    session is looked at again."""
    waiting, seen_again, answered = (new_id() for _ in range(3))
    questions = Questions(
        {waiting: _question(), seen_again: _question()}, all_waiting=True
    )

    def old(question: str, hours_ago: float = 100) -> Decision:
        session = f"session {question}"
        return _asking(question, hours_ago=hours_ago, claude_code_session_id=session)

    looks = [
        look("E", claude_code_session_id=f"session {seen_again}"),
        # A follow-up for it is no look at the session.
        look(evidence=follow_up(), claude_code_session_id=f"session {waiting}"),
    ]
    never_asked = look("B", hours_ago=90)
    asked = [
        never_asked,
        old(waiting),
        old(waiting, hours_ago=200),
        old(seen_again),
        old(answered),
    ]
    found = waiting_from_before(asked, looks, questions, NOW)
    assert found == [never_asked, asked[1]]

    activity = activity_of(looks[0], questions=questions, older=found)
    assert [line.group for line in activity.lines] == ["finished", "needs_you"]
    assert [line.id for line in activity.may_need_you] == [never_asked.intervention_id]

    unread = Questions(all_waiting=False)
    assert waiting_from_before([asked[1]], looks, unread, NOW) == [asked[1]]


# ---- What a line says --------------------------------------------------------


def test_the_runs_own_sentence_comes_first() -> None:
    evidence = items(("owed", "update the docs")) | {
        "plain_reason": "The docs still name\nthe old address. " + "More " * 30
    }
    sentence = line_of(look(evidence=evidence)).sentence
    assert sentence.startswith("The docs still name the old address. More")
    assert sentence.endswith("More…")
    assert len(sentence) <= 100

    empty = evidence | {"plain_reason": " "}
    assert line_of(look(evidence=empty)).sentence == "Still to do: update the docs"


@pytest.mark.parametrize(
    ("decision", "sentence"),
    [
        (look("A"), "Work is left; the record does not say what."),
        (look("E"), "Nothing was left to do."),
        (look("B"), "Waiting for you; the record does not say for what."),
        (_asking(new_id()), "Was waiting for you to answer a question."),
        (look("U"), "Could not read the session; the record does not say why."),
    ],
)
def test_every_answer_has_a_sentence_without_a_record(
    decision: Decision, sentence: str
) -> None:
    assert line_of(decision).sentence == sentence


@pytest.mark.parametrize(
    ("verb", "executed", "bound", "finish"),
    [
        ("finish+close", True, None, "done"),
        ("finish+close", True, "closeout-guard: later", "done"),
        ("finish+close", False, "closeout-guard: two items are unproven", "held_back"),
        ("finish+close", False, "Finish-Guard refused it", "held_back"),
        ("finish+close", False, "reads-incomplete: owed list", "unread"),
        ("finish+close", False, "already-finished", "already"),
        ("finish+close", False, "finish-already-declared: by itself", "already"),
        ("finish+close", False, "target-changed: a new prompt", "changed"),
        ("finish+close", False, "the door did not answer", "not_marked"),
        ("finish+close", None, None, "not_marked"),
        ("leave", True, "closeout-guard", None),
    ],
)
def test_what_became_of_marking_a_session_finished(
    verb: str, executed: bool | None, bound: str | None, finish: str | None
) -> None:
    decision = look("E", verb=verb, executed=executed, evidence={"bound": bound})
    assert line_of(decision).finish == finish


def test_older_runs_wrote_into_the_evidence_what_they_carried_out() -> None:
    evidence = {"executed": True}
    line = line_of(look("E", verb="finish+close", evidence=evidence))
    assert line.finish == "done"


@pytest.mark.parametrize(
    ("close", "tab"),
    [
        (None, None),
        ("no runner here", None),
        ("already closed", "closed"),
        ({"expected": "tab gone"}, "closed"),
        ("runner closes it on exit", "open"),
        ({"state": "held: the tab is the operator's own session"}, "open"),
        ("unknown: another runner may host it, or it has exited", None),
        ("not closed yet", "open"),
        ("not yet closed", "open"),
        ("unknown: no live process here (session already closed)", "closed"),
        ("held: every tab is judged and none is closed since 14:02", "open"),
    ],
)
def test_the_tab_as_the_record_says(close: Any, tab: str | None) -> None:
    assert line_of(look("E", evidence={"close": close})).tab == tab


@pytest.mark.parametrize(
    ("evidence", "moves"),
    [
        ({}, None),
        ({"wait_gates": ["gate-1"]}, "gate"),
        ({"regrade": {"gate_id": "gate-1"}}, "gate"),
        ({"capture": {"store": "gate"}}, "gate"),
        (items(("watched", "a")), "gate"),
        ({"capture": {"store": "finding"}}, "note"),
        ({"blocker_findings": ["a"]}, "note"),
        (items(("recorded", "a")), "note"),
        (items(("owed", "a")), "nobody"),
        (items(("landed", "a")), None),
        # One item is watched, the other is not: the gate does not move it all.
        (items(("watched", "a"), ("owed", "b")), "nobody"),
    ],
)
def test_what_moves_the_work_that_is_left(
    evidence: dict[str, Any], moves: str | None
) -> None:
    assert line_of(look("A", evidence=evidence)).moves == moves
    assert line_of(look("E", evidence=evidence)).moves is None


# ---- Messages and work of its own --------------------------------------------


@pytest.mark.parametrize(
    ("outcome", "came_of_it"),
    [
        ("did_work", "went_on"),
        ("resumed", "went_on"),
        ("no_change", "no_change"),
        ("queued", "queued"),
        ("delivered", "waiting"),
        (None, "not_recorded"),
        ("a new word", "not_recorded"),
    ],
)
def test_what_came_of_a_message(outcome: str | None, came_of_it: str) -> None:
    sent = {"door": "coord_send_message", "drafted_text": "Land shop#12."}
    message = line_of(
        look(verb="nudge", executed=True, outcome=outcome, evidence=sent)
    ).message
    assert message is not None
    assert message.model_dump() == {"text": "Land shop#12", "came_of_it": came_of_it}
    assert line_of(look(outcome=outcome)).message is None


@pytest.mark.parametrize("door", ["self", "coord_send_message"])
def test_a_message_that_was_only_drafted_is_work_that_is_left(door: str) -> None:
    """Nobody got it, so the page must not show its words as said."""
    evidence = items(("owed", "a")) | {"door": door, "drafted_text": "Land shop#12."}
    line = line_of(look(verb="nudge", executed=False, evidence=evidence))
    assert (line.group, line.sentence, line.moves, line.message) == (
        "work_left",
        "Still to do: a",
        "nobody",
        None,
    )


def _did(*done: tuple[str, str]) -> list[dict[str, str]]:
    return [{"item": text, "state_after": state} for state, text in done]


@pytest.mark.parametrize(
    ("self_action", "sentence", "own_work"),
    [
        (
            _did(
                ("watched", "land shop#12"),
                ("landed", "fix the docs"),
                ("recorded", "a second page"),
                ("owed", "the release"),
                ("unproven", "the report"),
            ),
            "Worked on: land shop#12; fix the docs; a second page; the release; "
            "the report",
            {"done": 2, "watched": 1, "open": 2},
        ),
        ([{"did": "fixed the docs"}], "Worked on: fixed the docs", None),
        (
            ["fixed the docs", "ran the tests"],
            "Did: fixed the docs; ran the tests",
            None,
        ),
        ("resumed the work", "Did: resumed the work", None),
    ],
)
def test_a_run_inside_the_session_worked_there_and_wrote_to_nobody(
    self_action: Any, sentence: str, own_work: dict[str, int] | None
) -> None:
    evidence = items(("owed", "what it found open before")) | {
        "door": "self",
        "drafted_text": "Land shop#12.",
        "self_action": self_action,
    }
    line = line_of(look(verb="nudge", executed=True, evidence=evidence))
    assert (line.group, line.sentence, line.message) == ("went_on", sentence, None)
    assert (line.own_work and line.own_work.model_dump()) == own_work


# ---- What a request asks for -------------------------------------------------


def test_a_request_gets_the_lines_it_asked_for() -> None:
    activity = activity_of(
        look("A"), look("A", evidence=follow_up()), older=[look("B", hours_ago=99)]
    )

    def listed(**asked: bool) -> tuple[list[str], int]:
        answer = shown(activity, **asked)
        assert answer.counts == activity.counts
        return [line.group for line in answer.lines], len(answer.may_need_you)

    assert listed(lines=True, follow_ups=False) == (["work_left"], 1)
    assert listed(lines=True, follow_ups=True) == (["work_left", "follow_ups"], 1)
    assert listed(lines=False, follow_ups=True) == ([], 0)
