"""The sentences of the overlord's Activity page (``overlord_activity_text``)."""

from __future__ import annotations

from typing import Any

import pytest

from app.services.overlord_activity_text import (
    MESSAGE_MAX,
    SENTENCE_MAX,
    cut,
    finished_sentence,
    follow_up,
    message_text,
    missed_sentence,
    needs_you_sentence,
    plain_text,
    unreadable_sentence,
    went_on_sentence,
    work_left_sentence,
)
from tests._overlord import items

_UUID = "1a2b3c4d-0000-4000-8000-000000000001"


@pytest.mark.parametrize(
    ("written", "said"),
    [
        ("update the docs", "update the docs"),
        ("update  the\n `docs`, **all** of them", "update the docs, all of them"),
        ("land acme/shop#12", "land shop#12"),
        ("vet 2027-01-01-one-login-for-all-pages", "vet “one login for all pages”"),
        ("branch of lane acme/shop/auto-3", "branch of lane shop/auto-3"),
        # An id that only says where to look goes.
        (
            f"clear the alert on the tower (gate {_UUID})",
            "clear the alert on the tower",
        ),
        ("update the docs of the shop, gate 1a2b3c4d", "update the docs of the shop"),
        ("land shop#12 at 1a2b3c4d5e", "land shop#12"),
        (
            "its gate 1a2b3c4d follow-up: vet the plan for one login",
            "vet the plan for one login",
        ),
        # Where the text is about it, its start stays: nine gates are not one.
        (f"branch-reap gate {_UUID}", "branch-reap gate 1a2b3c4d"),
        ("decide a question (1a2b3c4d5e)", "decide a question (1a2b3c4d)"),
        ("judge 1a2b3c4d", "judge 1a2b3c4d"),
        # Numbers and words are no ids.
        ("raise it from 86400000 to 2 weeks", "raise it from 86400000 to 2 weeks"),
        ("a decade of effaced facades", "a decade of effaced facades"),
    ],
)
def test_an_agents_text_keeps_only_the_ids_it_is_about(written: str, said: str) -> None:
    assert plain_text(written) == said


@pytest.mark.parametrize(
    ("text", "limit", "kept"),
    [
        ("one two three", 13, "one two three"),
        ("one two three", 12, "one two…"),
        ("one two, three", 10, "one two…"),
        ("read “one two three” again", 17, "read “one two…”"),
        ("unbroken-and-long", 10, "unbroken…"),
    ],
)
def test_a_long_text_ends_at_a_word(text: str, limit: int, kept: str) -> None:
    assert cut(text, limit) == kept
    assert len(kept) <= limit


@pytest.mark.parametrize(
    ("recorded", "sentence"),
    [
        ([], "Nothing was left to do."),
        ([("landed", "write the report")], "Done: write the report"),
        # Each thing once, and only what is done.
        (
            [
                ("landed", "write the report"),
                ("watched", "the release"),
                ("done", "close shop#3"),
                ("landed", "write the report"),
                ("recorded", "a second page"),
            ],
            "Done: write the report; close shop#3",
        ),
        # What is little more than an id comes last.
        (
            [("landed", "decision on 1a2b3c4d"), ("landed", "write the report")],
            "Done: write the report; decision on 1a2b3c4d",
        ),
        ([("watched", "the release")], "Handed on: the release"),
        ([("recorded", "a second page")], "Written down for later: a second page"),
        # What is open comes first, and then nothing is called done.
        (
            [("landed", "a"), ("unproven", "the release")],
            "Could not prove: the release",
        ),
        ([("landed", "a"), ("owed", "the docs")], "Still to do: the docs"),
        ([("a new word", "the docs")], "Not known whether it was done: the docs"),
    ],
)
def test_a_finished_session_names_what_was_done(
    recorded: list[tuple[str, str]], sentence: str
) -> None:
    assert finished_sentence(items(*recorded), already=False) == sentence


def test_as_many_things_as_fit_are_named_and_the_others_counted() -> None:
    done = [("landed", f"write the report number {n}") for n in range(1, 6)]
    assert finished_sentence(
        items(*done, ("watched", "the release")), already=False
    ) == (
        "Done: write the report number 1; write the report number 2; "
        "write the report number 3 (and 2 more)"
    )


@pytest.mark.parametrize(
    ("recorded", "sentence"),
    [
        ([], "Nothing was left to do."),
        ([("landed", "close shop#3")], "Was already done: close shop#3"),
        ([("watched", "the release")], "Was already handed on: the release"),
        (
            [("recorded", "a second page")],
            "Was already written down for later: a second page",
        ),
    ],
)
def test_a_follow_up_that_had_nothing_to_do_did_nothing(
    recorded: list[tuple[str, str]], sentence: str
) -> None:
    assert finished_sentence(items(*recorded), already=True) == sentence


@pytest.mark.parametrize(
    ("recorded", "sentence"),
    [
        ([], "Work is left; the record does not say what."),
        # Only what is open is named and counted.
        (
            [
                ("landed", "the change"),
                ("recorded", "a second page"),
                ("owed", "update the docs"),
                ("unproven", "the release"),
            ],
            "Still to do: update the docs",
        ),
        ([("unproven", "acme/shop#12")], "Could not prove: pull request shop#12"),
        (
            [("recorded", "a second page"), ("unproven", "the release")],
            "Could not prove: the release",
        ),
        ([("recorded", "a second page")], "Still to do: a second page"),
        ([("watched", "the release")], "Still to do: the release"),
        (
            [("owed", "ask the operator about the operator's list")],
            "Still to do: ask you about your list",
        ),
    ],
)
def test_work_that_is_left_names_the_open_items(
    recorded: list[tuple[str, str]], sentence: str
) -> None:
    assert work_left_sentence(items(*recorded)) == sentence


@pytest.mark.parametrize(
    ("self_action", "sentence"),
    [
        (
            [
                {"item": "land shop#3", "did": "merged it", "state_after": "landed"},
                {"did": "started the release", "state_after": "watched"},
            ],
            "Worked on: land shop#3; started the release",
        ),
        (["opened shop#3", "fixed the docs"], "Did: opened shop#3; fixed the docs"),
        ("resumed the work", "Did: resumed the work"),
    ],
)
def test_a_run_inside_the_session_says_what_it_did(
    self_action: Any, sentence: str
) -> None:
    """Not what it found open before: that is the first thing it lists."""
    record = items(("owed", "something else")) | {"self_action": self_action}
    assert went_on_sentence(record) == sentence


def test_what_waits_for_you_is_the_reserved_item() -> None:
    evidence = items(
        ("owed", "update the docs"),
        ("reserved", "buy the certificate"),
        ("reserved", "choose the name"),
    )
    reserved = "buy the certificate; choose the name"
    for waits, opening in ((True, "Waiting"), (False, "Was waiting")):
        sentence = needs_you_sentence(evidence, waits=waits, asked=True)
        assert sentence == f"{opening} for you: {reserved}"


@pytest.mark.parametrize(
    ("asked", "sentence"),
    [
        (True, "Waiting for you to answer a question."),
        (False, "Waiting for you; the record does not say for what."),
    ],
)
def test_what_waits_for_you_without_an_item(asked: bool, sentence: str) -> None:
    assert needs_you_sentence({}, waits=True, asked=asked) == sentence


@pytest.mark.parametrize(
    ("evidence", "result", "sentence"),
    [
        (
            items(("landed", "close shop#3"), ("watched", "the release")),
            "done",
            "Done: close shop#3",
        ),
        (items(("watched", "land shop#3")), "handed_on", "Handed on: land shop#3"),
        (
            items(("landed", "close shop#3"), ("owed", "the docs")),
            "open",
            "Still to do: the docs",
        ),
        (
            items(("landed", "close shop#3"), ("unproven", "the docs")),
            "open",
            "Could not prove: the docs",
        ),
        (items(("reserved", "a name")), "open", "Still to do: a name"),
        (
            items(("landed", "close shop#3"), ("recorded", "the docs")),
            "open",
            "Still to do: the docs",
        ),
    ],
)
def test_a_follow_up_says_what_became_of_it(
    evidence: dict[str, Any], result: str, sentence: str
) -> None:
    assert follow_up(evidence) == (result, sentence)


@pytest.mark.parametrize(
    ("unreadable", "sentence"),
    [
        ([], "Could not read the session; the record does not say why."),
        (
            ["B1 transcript: session ran on tower, not here"],
            "Could not read the session: its transcript is on tower",
        ),
        (
            ["transcript not on this host (session on device 1a2b3c4d-0000)"],
            "Could not read the session: its transcript is on another computer",
        ),
        (
            ["no transcript file for the session"],
            "Could not read the session: its transcript was not found",
        ),
        (
            ["B3 gates: the list of gates did not answer"],
            "Could not read the session: the list of gates did not answer",
        ),
    ],
)
def test_an_unreadable_session_says_why(unreadable: list[str], sentence: str) -> None:
    assert unreadable_sentence(unreadable) == sentence


@pytest.mark.parametrize(
    ("drafted", "text"),
    [
        (None, None),
        ("", None),
        ("n/a", None),
        ("not sent: own session", None),
        ("(stored on the message row)", None),
        (
            f"Two checks of shop#12 are red (gate {_UUID}).\n\nIf nothing stops you, "
            "continue. Long rules",
            "Two checks of shop#12 are red",
        ),
        ("Land shop#12. Do not wait for CI in this turn.", "Land shop#12"),
        # Word for word, but for the length of the id.
        (
            f"The cause is recorded in finding {_UUID}",
            "The cause is recorded in finding 1a2b3c4d",
        ),
    ],
)
def test_a_message_is_its_first_words(drafted: str | None, text: str | None) -> None:
    assert message_text(drafted) == text


def test_a_long_message_is_cut() -> None:
    text = message_text("word " * 100)
    assert text is not None
    assert len(text) <= MESSAGE_MAX
    assert text.endswith("word…")


@pytest.mark.parametrize(
    ("audit", "sentence"),
    [
        (
            {"failed_check": "phase-3-obligations-coverage"},
            "It had not read every place where open work can be listed.",
        ),
        (
            {
                "failed_check": "phase-1-owed-items-union",
                "items": [
                    {"item": "the change", "failed_check": None},
                    {"item": "update the docs", "failed_check": "owed"},
                    {"item": "the release", "failed_check": "owed"},
                ],
            },
            "It had overlooked work that was still open: update the docs; the release",
        ),
        ({"failed_check": "phase-1-default-deny-e"}, "It had no proof."),
        ({"failed_check": "a new one"}, "The check found work that was still open."),
    ],
)
def test_a_wrong_finish_says_what_it_missed(
    audit: dict[str, Any], sentence: str
) -> None:
    assert missed_sentence(audit) == sentence


def test_no_sentence_is_longer_than_a_line() -> None:
    """However long the item is, and with "(and 2 more)" behind it."""
    long = "update the docs of every page that names the old address " * 5
    record = items(("owed", long), ("owed", "b"), ("owed", "c"))
    did = [{"item": long, "state_after": "landed"}] * 2 + [{"item": "b"}]
    sentences = [
        work_left_sentence(record),
        finished_sentence(items(("landed", long), ("landed", "b")), already=True),
        went_on_sentence({"self_action": did}),
        needs_you_sentence(record, waits=False, asked=True),
        follow_up(record).sentence,
        unreadable_sentence([long]),
        missed_sentence({"items": [{"item": long, "failed_check": "owed"}]}),
    ]
    assert [s for s in sentences if len(s) > SENTENCE_MAX] == []
    assert sentences[0].endswith("… (and 2 more)")
