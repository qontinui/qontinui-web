"""The work that a run of the overlord wrote down (``overlord_items``)."""

from __future__ import annotations

from typing import Any

import pytest

from app.services.overlord_items import Item, ItemState, items_of

_OPEN, _DONE = ItemState.OPEN, ItemState.DONE
_WATCHED, _UNKNOWN = ItemState.WATCHED, ItemState.UNKNOWN


@pytest.mark.parametrize(
    ("recorded", "state"),
    [
        ("owed", ItemState.OPEN),
        ("not started", ItemState.OPEN),
        ("unproven", ItemState.UNPROVEN),
        ("owed (unproven)", ItemState.UNPROVEN),
        ("reserved", ItemState.RESERVED),
        ("recorded", ItemState.NOTED),
        ("watched", ItemState.WATCHED),
        ("in-train (carried by shop#9)", ItemState.WATCHED),
        ("open, handed to the next session", ItemState.WATCHED),
        ("landed", ItemState.DONE),
        ("repaired by this run", ItemState.DONE),
        ("not_owed", ItemState.DONE),
        ("a new word", ItemState.UNKNOWN),
        (None, ItemState.UNKNOWN),
    ],
)
def test_older_runs_wrote_a_few_words_instead_of_one_state(
    recorded: str | None, state: ItemState
) -> None:
    evidence = {"owed_items": [{"item": "the docs", "state": recorded}]}
    assert items_of(evidence) == [Item(state, "the docs")]


@pytest.mark.parametrize(
    ("evidence", "items"),
    [
        ({"owed_items": {"item": "a", "state": "owed"}}, [Item(_OPEN, "a")]),
        (
            {"self_action": [{"did": "a", "state_after": "landed"}, {"read": "b"}]},
            [Item(_DONE, "a")],
        ),
        # What the run listed as its items counts before what it did.
        (
            {
                "owed_items": [{"item": "a", "state": "owed"}],
                "self_action": [{"item": "b", "state_after": "landed"}],
            },
            [Item(_OPEN, "a")],
        ),
        ({"owed_items": "nothing", "owed_item": "a"}, [Item(_UNKNOWN, "a")]),
        ({"owed_work": "a", "owed": "b"}, [Item(_UNKNOWN, "a")]),
        ({"owed": "a", "handed_off_to": "a session"}, [Item(_WATCHED, "a")]),
        ({"owed": "a", "handoff": {"to": "a session"}}, [Item(_WATCHED, "a")]),
        ({"owed": "a", "wait_gates": ["gate-1"]}, [Item(_WATCHED, "a")]),
        ({"owed": "a", "capture": {"store": "gate"}}, [Item(_WATCHED, "a")]),
        ({"owed": "a", "capture": {"store": "finding"}}, [Item(_UNKNOWN, "a")]),
        ({}, []),
    ],
)
def test_older_runs_wrote_their_items_in_other_places(
    evidence: dict[str, Any], items: list[Item]
) -> None:
    assert items_of(evidence) == items
