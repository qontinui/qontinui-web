"""What the overlord's Activity page reads from coord, and what it says when a read
fails (``overlord_ledger`` and ``overlord_activity_reads``, asked through the route).
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any
from unittest.mock import patch
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from app.services import kept_values, overlord_activity_reads
from tests._overlord import follow_up, new_id
from tests._overlord_coord import (
    COMPUTERS,
    LEDGER,
    NOTES,
    OTHER_TENANT,
    PASSES,
    PENDING,
    TENANT,
    TITLES,
    URL,
    Coord,
    ago,
    answer_of,
    answering,
    app_of,
    ask,
    new_process,
    row,
    rows,
)

_WINDOWS = pytest.mark.parametrize("hours", [24, 168, 720])
_EITHER_COORD = pytest.mark.parametrize("old", [False, True], ids=["newer", "older"])


@pytest.fixture(autouse=True)
def _new_process() -> Iterator[None]:
    with new_process():
        yield


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The time by which names are kept; a test moves it by writing into it."""
    now = [100.0]
    monkeypatch.setattr(kept_values, "_monotonic", lambda: now[0])
    return now


def _parts(answer: dict[str, Any]) -> dict[str, str]:
    return {part["part"]: part["state"] for part in answer["parts"]}


# ---- A window ----------------------------------------------------------------


def test_the_answer_of_a_window() -> None:
    """Also after a verdict: the page wrote that row, and it names no computer."""
    first = row(verb="nudge", executed=True, recorded_by_device_id="device-1")
    nudged = first | {
        "outcome": "did_work",
        "recorded_by_device_id": None,
        "evidence": {"drafted_text": "Land shop#12."},
        "chain": [first],
    }
    coord = Coord([nudged, row("E", hours_ago=2), row("E", hours_ago=30)])
    coord.doors[COMPUTERS] = {
        "computers": [
            {
                "hostname": "tower",
                "devices": [{"device_id": "device-1", "hostname": "tower-lan"}],
            }
        ],
        "unreported_devices": [{"device_id": "device-2", "hostname": "laptop"}],
    }
    session = nudged["claude_code_session_id"]
    coord.doors[TITLES] = {"items": {session: {"title": "New login"}}}
    coord.doors[PASSES] = {"passes": [{"started_at": ago(3).isoformat()}]}

    answer = answer_of(coord)

    assert (answer["complete"], answer["gap"]) == (True, None)
    assert (answer["hours"], answer["longest"]) == (24, 720)
    first_line, second_line = answer["lines"]
    assert first_line["id"] == nudged["intervention_id"]
    assert first_line["computer"] == "tower"
    assert first_line["session"]["title"] == "New login"
    assert first_line["message"] == {"text": "Land shop#12", "came_of_it": "went_on"}
    assert (second_line["group"], second_line["computer"]) == ("finished", None)
    assert answer["checks"]["checked"] == 10
    assert _parts(answer)["open_tabs"] == "fine"


def test_coord_is_asked_for_the_window_in_its_short_form() -> None:
    coord = Coord(rows(3))
    answer_of(coord, "?hours=168")
    (first,) = coord.asked(finish_counts="true")
    since = datetime.fromisoformat(first["observed_since"])
    assert abs(since - ago(168)) < timedelta(minutes=1)
    assert (first["history"], first["limit"]) == ("false", "200")
    assert len(first["evidence_keys"].split(",")) <= 32
    # Every other read of the list is short, too.
    assert all("evidence_keys" in asked for asked in coord.asked())


@_EITHER_COORD
def test_trial_runs_are_left_out(old: bool) -> None:
    trial = [row("E", mode="shadow"), row("B", hours_ago=99, mode="shadow")]
    coord = Coord([row(), *trial], old=old)
    answer = answer_of(coord)
    assert (len(answer["lines"]), answer["may_need_you"]) == (1, [])
    assert all(asked["mode"] == "live" for asked in coord.asked())


def test_an_empty_window_is_an_answer() -> None:
    answer = answer_of(Coord())
    assert answer["complete"]
    assert answer["lines"] == []
    assert set(answer["counts"].values()) == {0}
    assert answer["could_not_start"]["count"] == 0


@_EITHER_COORD
def test_every_page_of_the_window_is_read(old: bool) -> None:
    answer = answer_of(Coord(rows(450), old=old))
    assert answer["counts"]["work_left"] == len(answer["lines"]) == 450


@_EITHER_COORD
def test_a_page_that_fails_is_read_once_more(old: bool) -> None:
    coord = Coord(rows(450), old=old)
    coord.broken[200] = 1
    answer = answer_of(coord)
    assert answer["complete"]
    assert answer["counts"]["work_left"] == 450


@_EITHER_COORD
def test_without_a_page_the_answer_says_what_is_missing(old: bool) -> None:
    coord = Coord(rows(450), old=old)
    coord.broken[200] = 2
    answer = answer_of(coord)
    assert not answer["complete"]
    assert answer["gap"] == "About 200 decisions could not be read."
    assert answer["counts"]["work_left"] == 250
    # Its last run may be among them.
    assert _parts(answer)["closed_sessions"] == "unknown"


@_EITHER_COORD
def test_a_decision_that_moves_while_the_pages_are_read_is_not_lost(old: bool) -> None:
    """It gets a new row after the first page was read, and so a place at the top."""
    coord = Coord(rows(300), old=old)

    def moves() -> None:
        now = ago(0).isoformat()
        changed = coord.rows.pop(250) | {"observed_at": now, "recorded_at": now}
        coord.rows.insert(0, changed | {"verb": "nudge", "executed": True})

    coord.then[0] = moves
    answer = answer_of(coord)
    assert answer["counts"]["messages"] == 1
    assert answer["counts"]["work_left"] == 299


@_EITHER_COORD
@pytest.mark.parametrize(("before", "more"), [(600, 1), (400, 3)])
def test_new_decisions_push_none_off_the_last_page(
    before: int, more: int, old: bool
) -> None:
    coord = Coord(rows(before), old=old)

    def arrive() -> None:
        coord.rows[:0] = rows(more, hours_ago=0)

    coord.then[0] = arrive
    answer = answer_of(coord)
    assert answer["complete"]
    assert answer["counts"]["work_left"] == before + more


def test_more_new_decisions_than_a_page_holds_are_not_lost_without_a_word() -> None:
    """They arrive behind the last page that is read."""
    coord = Coord(rows(300))

    def arrive() -> None:
        coord.rows[:0] = rows(203, hours_ago=0)

    coord.then[200] = arrive
    answer = answer_of(coord)
    assert answer["counts"]["work_left"] == 500
    assert answer["gap"] == "About 3 decisions could not be read."


@_EITHER_COORD
def test_a_decision_that_web_cannot_read_is_left_out_and_said(old: bool) -> None:
    unreadable = row(mapped_class=None, hours_ago=2)
    coord = Coord([row(), unreadable, row(hours_ago=3)], old=old)
    with capture_logs() as logs:
        answer = answer_of(coord)
    assert answer["counts"]["work_left"] == 2
    assert answer["gap"] == "One decision could not be read."
    (log,) = (log for log in logs if log["event"] == "overlord_decision_unreadable")
    assert log["intervention_id"] == unreadable["intervention_id"]
    assert log["fields"][0] == "mapped_class"


# ---- Coord refuses or does not answer ----------------------------------------


def test_without_the_first_page_there_is_no_answer() -> None:
    coord = Coord(rows(3))
    coord.broken[0] = 2
    resp = ask(coord)
    assert resp.status_code == 502
    assert resp.json()["detail"]["error"] == "coord_upstream_error"
    # Nothing was kept: the next request reads again.
    assert answer_of(coord)["counts"]["work_left"] == 3


@pytest.mark.parametrize("status", [401, 403])
def test_coord_refusing_webs_credential_is_not_the_operators_fault(status: int) -> None:
    def refuse(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": "unauthorized"})

    with answering(refuse):
        resp = TestClient(app_of()).get(URL)
    assert resp.status_code == 502
    assert "your own session is fine" in resp.json()["detail"]["message"]


def test_a_list_in_another_shape_is_a_502() -> None:
    def other(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"interventions": "none"})

    with answering(other):
        resp = TestClient(app_of()).get(URL)
    assert resp.status_code == 502
    assert resp.json()["detail"]["error"] == "coord_malformed_interventions_page"


def test_what_stands_around_the_decisions_may_be_missing() -> None:
    """Only the questions make the answer incomplete: they decide who needs you."""
    device = "1a2b3c4d-0000-4000-8000-000000000001"
    coord = Coord([row(recorded_by_device_id=device)])
    for door in (PASSES, NOTES, COMPUTERS, TITLES):
        coord.doors[door] = 403
    answer = answer_of(coord)
    assert answer["complete"]
    assert answer["could_not_start"] is None
    assert answer["lines"][0]["computer"] == "1a2b3c4d"
    assert answer["lines"][0]["session"]["title"] is None
    assert _parts(answer)["open_tabs"] == "unknown"


def test_a_door_in_another_shape_is_a_door_that_failed() -> None:
    coord = Coord([row()])
    for door in (PASSES, NOTES, COMPUTERS, TITLES, PENDING):
        coord.doors[door] = ["something else"]
    answer = answer_of(coord)
    assert answer["could_not_start"] is None
    assert answer["complete"]


# ---- A coord without the filters for a window --------------------------------


def _older_coord() -> Coord:
    """Its second page reaches behind a week."""
    old = [row(hours_ago=200 + n) for n in range(1500)]
    return Coord(rows(250) + old, old=True)


def test_an_older_coord_answers_with_whole_chains() -> None:
    answer = answer_of(_older_coord(), "?hours=720")
    assert (answer["hours"], answer["longest"]) == (168, 168)
    assert answer["checks"] is None
    assert answer["complete"]
    assert answer["counts"]["work_left"] == 250


def test_an_older_coord_is_read_to_the_end_of_the_window_and_no_further() -> None:
    """A page behind it is not missed when it fails, nor a decision on it."""
    coord = _older_coord()
    coord.broken[400] = 2
    coord.rows[300]["mapped_class"] = None
    answer = answer_of(coord, "?hours=168")
    assert (answer["complete"], answer["gap"]) == (True, None)
    assert answer["counts"]["work_left"] == 250
    whole = [asked for asked in coord.asked() if "stop_class" not in asked]
    assert {int(asked["offset"]) for asked in whole} == {0, 200, 400}


def test_an_older_coord_is_not_asked_every_time(clock: list[float]) -> None:
    coord = Coord(rows(3), old=True)

    def refused() -> int:
        return len(coord.asked(finish_counts="true"))

    answer_of(coord)
    assert refused() == 1
    clock[0] += 540
    assert answer_of(coord, "?hours=168")["longest"] == 168
    assert refused() == 1
    clock[0] += 60
    coord.old = False
    assert answer_of(coord, "?hours=720")["longest"] == 720
    assert refused() == 2


def test_another_refusal_does_not_make_coord_an_older_one() -> None:
    """A value that coord refuses is web's own mistake, and has to show."""
    coord = Coord(old=True)
    coord.refusal = "invalid_overlord_intervention_field"
    resp = ask(coord)
    assert resp.status_code == 422
    assert resp.json()["detail"]["error"] == coord.refusal


# ---- Who needs you -----------------------------------------------------------


def _waiting(question: str) -> dict[str, Any]:
    """A question as coord's list of waiting questions holds it."""
    return {
        "question_id": question,
        "question": "Which name?",
        "created_at": ago(60).isoformat(),
    }


def _questions(coord: Coord, *waiting: str, answered: str | None = None) -> None:
    coord.doors[PENDING] = {"questions": [_waiting(question) for question in waiting]}
    for question in (*waiting, *([answered] if answered else [])):
        coord.doors[f"/coord/agent-questions/{question}"] = _waiting(question) | {
            "status": "answered" if question == answered else "pending",
            "recommendation": "Keep it.",
        }


@_WINDOWS
def test_who_needs_you_does_not_depend_on_the_window(hours: int) -> None:
    old, looked_again, answered, recent = (new_id() for _ in range(4))
    moved_on, settled, unasked = new_id(), new_id(), row("B", hours_ago=90)
    asked = [
        row("B", hours_ago=2, question_id=recent),
        row("B", hours_ago=3, question_id=answered),
        row("E", hours_ago=90, claude_code_session_id=moved_on),
        unasked,
        row("E", hours_ago=97, claude_code_session_id=settled),
        row("B", hours_ago=98, claude_code_session_id=settled),
        row("B", hours_ago=99, question_id=old),
        row(
            "B",
            hours_ago=100,
            question_id=looked_again,
            claude_code_session_id=moved_on,
        ),
    ]
    coord = Coord(asked)
    _questions(coord, recent, old, looked_again, answered=answered)
    answer = answer_of(coord, f"?hours={hours}")
    assert answer["complete"]
    waiting = [line for line in answer["lines"] if line["group"] == "needs_you"]
    assert [line["questions"][0]["id"] for line in waiting] == [recent, old]
    assert waiting[0]["questions"][0]["recommendation"] == "Keep it."
    assert answer["counts"]["needs_you"] == 2
    may_need_you = [line["id"] for line in answer["may_need_you"]]
    assert may_need_you == [unasked["intervention_id"]]


def test_a_follow_up_does_not_answer_what_waits_for_you() -> None:
    """Coord started it for a dead gate: it looked at the gate, not at the session."""
    session, question = new_id(), new_id()
    later = {"claude_code_session_id": session, "evidence": follow_up()}
    asked = row("B", hours_ago=99, question_id=question, claude_code_session_id=session)
    coord = Coord([row("E", **later), row("E", hours_ago=50, **later), asked])
    _questions(coord, question)
    answer = answer_of(coord)
    assert [line["id"] for line in answer["lines"]] == [asked["intervention_id"]]
    counts = answer["counts"]
    assert {name for name, number in counts.items() if number} == {
        "needs_you",
        "follow_ups",
    }


def test_an_older_session_has_its_title_and_its_line() -> None:
    asked = row("B", hours_ago=99)
    coord = Coord([asked])
    session = asked["claude_code_session_id"]
    coord.doors[TITLES] = {"items": {session: {"title": "New login"}}}
    (line,) = answer_of(coord)["may_need_you"]
    assert (line["session"]["title"], line["questions"]) == ("New login", [])
    assert answer_of(coord, "?lines=false")["may_need_you"] == []


def test_when_the_questions_cannot_be_read_the_answer_says_so() -> None:
    """Nobody is said to wait then. What the parts did is known all the same."""
    questions = [new_id(), new_id()]
    coord = Coord(
        [
            row("B", hours_ago=2, question_id=questions[0]),
            row("B", hours_ago=99, question_id=questions[1]),
        ]
    )
    _questions(coord, *questions)
    parts = _parts(answer_of(coord))
    for door in (PENDING, *(f"/coord/agent-questions/{id}" for id in questions)):
        coord.doors[door] = 503
    answer = answer_of(coord, "?hours=168")
    assert answer["gap"] == (
        "For 2 sessions it is not known whether they still wait for you."
    )
    assert (answer["counts"]["needs_you"], len(answer["may_need_you"])) == (0, 2)
    assert _parts(answer) == parts


def test_a_question_that_can_be_read_alone_is_known() -> None:
    """The list of those that wait failed; the question itself did not."""
    asked, answered = new_id(), new_id()
    coord = Coord(
        [
            row("B", hours_ago=2, question_id=asked),
            row("B", hours_ago=99, question_id=answered),
        ]
    )
    _questions(coord, asked, answered=answered)
    coord.doors[PENDING] = 503
    answer = answer_of(coord)
    assert answer["complete"]
    assert (answer["counts"]["needs_you"], answer["may_need_you"]) == (1, [])


@pytest.mark.parametrize("number", [1, 2])
def test_a_later_look_that_cannot_be_read_is_said(number: int) -> None:
    """The session may be finished since, so it must not count without a word."""
    questions = [new_id() for _ in range(number)]
    coord = Coord([row("B", hours_ago=99, question_id=id) for id in questions])
    _questions(coord, *questions)
    coord.fails = lambda asked: "claude_code_session_id" in asked
    answer = answer_of(coord)
    assert answer["counts"]["needs_you"] == number
    assert answer["gap"] == (
        "For one session it is not known whether it still waits for you."
        if number == 1
        else "For 2 sessions it is not known whether they still wait for you."
    )
    assert _parts(answer)["closed_sessions"] == "late"


def test_an_old_decision_that_web_cannot_read_hides_only_itself() -> None:
    question = new_id()
    coord = Coord(
        [
            row("B", hours_ago=99, question_id=question),
            row("B", hours_ago=100, verb=None),
        ]
    )
    _questions(coord, question)
    answer = answer_of(coord)
    assert answer["counts"]["needs_you"] == 1
    assert answer["gap"] == (
        "For one session it is not known whether it still waits for you."
    )


def test_without_the_older_decisions_the_answer_says_so() -> None:
    coord = Coord([row()])
    coord.fails = lambda asked: "stop_class" in asked
    answer = answer_of(coord)
    assert answer["counts"]["work_left"] == 1
    assert answer["gap"] == "Older sessions that wait for you are not known."


def test_every_page_of_the_questions_is_read() -> None:
    """Coord serves 500 at once, and does not always say whether there are more."""
    last = new_id()
    coord = Coord([row("B", hours_ago=99, question_id=last)])

    def page(asked: httpx.QueryParams) -> dict[str, Any]:
        first = [_waiting(new_id()) for _ in range(500)]
        return {"questions": first if asked["offset"] == "0" else [_waiting(last)]}

    coord.doors[PENDING] = page
    answer = answer_of(coord)
    assert answer["complete"]
    assert answer["counts"]["needs_you"] == 1
    assert [asked["audience"] for asked in coord.asked(PENDING)] == ["operator"] * 2


def test_only_a_real_id_becomes_part_of_an_address() -> None:
    """Agents write the ids of their questions by hand."""
    coord = Coord([row("B", question_id="../devices")])
    assert answer_of(coord)["counts"]["needs_you"] == 1
    doors = {LEDGER, PASSES, PENDING, NOTES, COMPUTERS, TITLES}
    assert {request.url.path for request in coord.requests} == doors


# ---- Checks, notes and titles ------------------------------------------------


def _wrong(*, found: float, session: str) -> dict[str, Any]:
    """A finish, made 80 hours before the daily check found it wrong."""
    finish = row(
        "E",
        hours_ago=found + 80,
        claude_code_session_id=session,
        verb="finish+close",
        executed=True,
    )
    audit = {
        "false_finish": True,
        "failed_check": "phase-3-obligations-coverage",
        "finish_observed_at": finish["observed_at"],
        "audited_at": ago(found).isoformat(),
    }
    checked = {"observed_at": audit["audited_at"], "evidence": {"audit": audit}}
    return finish | checked | {"chain": [finish]}


def _as_served(time: str) -> str:
    return time.replace("+00:00", "Z")


@_WINDOWS
def test_a_wrong_finish_says_when_it_was_looked_at_next(hours: int) -> None:
    """The next look after it was found, whichever window is asked for."""
    twice, never = new_id(), new_id()
    coord = Coord(
        [
            row(hours_ago=2, claude_code_session_id=twice),
            _wrong(found=5, session=never),
            row(hours_ago=50, claude_code_session_id=twice),
            _wrong(found=60, session=twice),
            row(hours_ago=70, claude_code_session_id=twice),
        ]
    )
    wrong = {
        one["session"]["id"]: one
        for one in answer_of(coord, f"?hours={hours}")["checks"]["wrong_ones"]
    }
    assert wrong[never]["looked_again_at"] is None
    assert wrong[twice]["looked_again_at"] == _as_served(coord.rows[2]["observed_at"])
    (finish,) = coord.rows[3]["chain"]
    assert wrong[twice]["finished_at"] == _as_served(finish["observed_at"])


def test_who_found_a_finish_wrong_stands_in_its_chain() -> None:
    """A later judgement in the same chain holds neither your word nor a check."""
    finish = row("E", hours_ago=90, verb="finish+close", executed=True)
    said = {
        "observed_at": ago(50).isoformat(),
        "recorded_at": ago(50).isoformat(),
        "label_kind": "false_finish",
        "label_source": "operator_page",
        "label_written": True,
        "evidence": {"label_note": "The docs were still open."},
    }
    judged_again = row(
        hours_ago=3, intervention_id=finish["intervention_id"], verb="leave"
    )
    coord = Coord([judged_again | {"chain": [finish, finish | said]}])
    (wrong,) = answer_of(coord)["checks"]["wrong_ones"]
    assert wrong["found_by"] == "operator"
    assert wrong["missed"] == "The docs were still open."
    assert wrong["found_at"] == _as_served(said["recorded_at"])
    assert wrong["finished_at"] == _as_served(finish["observed_at"])


def _note(
    hours_ago: float,
    title: str = "next-move reads manifest refused: the rules did not answer",
    tenant: UUID = TENANT,
) -> dict[str, Any]:
    return {
        "title": title,
        "created_at": ago(hours_ago).isoformat(),
        "tenant_id": str(tenant),
    }


def test_runs_that_could_not_start_are_counted_in_the_window() -> None:
    pages = {
        None: [_note(1), _note(2, "transcript not found")],
        "second": [_note(3, tenant=OTHER_TENANT), _note(4), _note(30)],
    }

    def page(asked: httpx.QueryParams) -> dict[str, Any]:
        notes = pages[asked.get("cursor")]
        return {"findings": notes, "available": True, "next_cursor": "second"}

    coord = Coord()
    coord.doors[NOTES] = page
    answer = answer_of(coord)
    assert answer["could_not_start"] == {"count": 2, "since": answer["since"]}
    # The second page reaches back further than the window.
    assert len(coord.asked(NOTES)) == 2


def test_runs_that_could_not_start_are_known_for_two_weeks() -> None:
    """Coord keeps the notes that long, so the number names the day it begins on."""
    coord = Coord()
    notes = [_note(300), _note(14 * 24 + 1)]
    coord.doors[NOTES] = {"findings": notes, "available": True, "next_cursor": None}
    could_not_start = answer_of(coord, "?hours=720")["could_not_start"]
    assert could_not_start["count"] == 1
    since = datetime.fromisoformat(could_not_start["since"])
    assert abs(since - ago(14 * 24)) < timedelta(minutes=1)


def test_a_coord_without_notes_does_not_say_that_every_run_started() -> None:
    coord = Coord()
    coord.doors[NOTES] = {"findings": [], "available": False, "next_cursor": None}
    assert answer_of(coord)["could_not_start"] is None


def test_slow_notes_do_not_hold_the_answer_back() -> None:
    coord = Coord([row()])

    def page(_: httpx.QueryParams) -> dict[str, Any]:
        more = "more" if len(coord.asked(NOTES)) < 20 else None
        return {"findings": [_note(1)], "available": True, "next_cursor": more}

    coord.doors[NOTES] = page

    async def slowly(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.02 if request.url.path == NOTES else 0)
        return coord(request)

    with (
        answering(slowly),
        patch.object(overlord_activity_reads, "_NOTES_SECONDS", 0.1),
    ):
        answer = TestClient(app_of()).get(URL).json()
    assert answer["could_not_start"] is None
    assert (answer["complete"], answer["counts"]["work_left"]) == (True, 1)


def test_titles_are_asked_for_in_parts_and_kept(clock: list[float]) -> None:
    coord = Coord(rows(250))

    def titles(asked: httpx.QueryParams) -> dict[str, Any]:
        named = asked["ids"].split(",")
        assert len(named) <= 200
        return {"items": {id: {"title": f"About {id[-3:]}"} for id in named}}

    coord.doors[TITLES] = titles
    for line in answer_of(coord)["lines"]:
        assert line["session"]["title"] == f"About {line['session']['id'][-3:]}"
    assert len(coord.asked(TITLES)) == 2

    clock[0] += 120
    coord.rows.insert(0, row())
    assert len(answer_of(coord, "?hours=168")["lines"]) == 251
    (_, _, third) = coord.asked(TITLES)
    assert third["ids"] == coord.rows[0]["claude_code_session_id"]
