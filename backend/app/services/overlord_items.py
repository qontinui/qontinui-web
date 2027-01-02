"""The work that a run of the overlord wrote down, and how each piece of it stood.

A run lists its items with one of six states. Older runs used other words and
other places for the same; only this module knows them.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum
from typing import Any, NamedTuple


class ItemState(StrEnum):
    OPEN = "open"
    UNPROVEN = "unproven"
    RESERVED = "reserved"
    NOTED = "noted"
    WATCHED = "watched"
    DONE = "done"
    UNKNOWN = "unknown"


#: The states of work that nobody has done or taken over, and nobody wrote down.
STILL_OPEN = frozenset({ItemState.OPEN, ItemState.UNPROVEN, ItemState.RESERVED})


class Item(NamedTuple):
    state: ItemState
    text: str


#: How a recorded state begins. The first match counts: "not_owed" is done.
_STATE_BY_START: tuple[tuple[ItemState, tuple[str, ...]], ...] = (
    (ItemState.RESERVED, ("reserved",)),
    (ItemState.NOTED, ("recorded", "surfaced")),
    (
        ItemState.WATCHED,
        ("watched", "gated", "in-train", "in_train", "carried", "released"),
    ),
    (
        ItemState.DONE,
        (
            "landed",
            "done",
            "closed",
            "moot",
            "withdrawn",
            "retired",
            "repaired",
            "submitted",
            "not_owed",
            "dead remnant",
        ),
    ),
    (ItemState.OPEN, ("owed", "open", "not", "draft")),
)


def _state(recorded: Any) -> ItemState:
    state = str(recorded or "").lower()
    if "unproven" in state:
        return ItemState.UNPROVEN
    if "handed" in state:
        return ItemState.WATCHED
    for known, starts in _STATE_BY_START:
        if state.startswith(starts):
            return known
    return ItemState.UNKNOWN


def _entries(recorded: Any) -> list[Any]:
    """What a list holds. Some records hold one entry without a list around it."""
    return recorded if isinstance(recorded, list) else [recorded]


def _listed(recorded: Any) -> list[Item]:
    return [
        Item(_state(entry.get("state") or entry.get("state_after")), text)
        for entry in _entries(recorded)
        if isinstance(entry, dict)
        and (text := entry.get("item") or entry.get("did"))
        and isinstance(text, str)
    ]


def own_items(evidence: Mapping[str, Any]) -> list[Item]:
    """What a run did in the session it was in, and how each item stands now."""
    return _listed(evidence.get("self_action"))


def own_deeds(evidence: Mapping[str, Any]) -> list[str]:
    """What such a run did, where it wrote sentences and no items."""
    entries = _entries(evidence.get("self_action"))
    return [entry for entry in entries if isinstance(entry, str) and entry]


def has_gate(evidence: Mapping[str, Any]) -> bool:
    """A gate has the work, and starts it when its time comes."""
    capture = evidence.get("capture")
    in_gate = isinstance(capture, dict) and capture.get("store") == "gate"
    return in_gate or bool(evidence.get("wait_gates"))


def handed_on(evidence: Mapping[str, Any]) -> bool:
    """Somebody else has the work now."""
    return has_gate(evidence) or bool(
        evidence.get("handed_off_to") or evidence.get("handoff")
    )


def items_of(evidence: Mapping[str, Any]) -> list[Item]:
    """The work a run found, in the order of the record."""
    listed = _listed(evidence.get("owed_items")) or own_items(evidence)
    if listed:
        return listed
    state = ItemState.WATCHED if handed_on(evidence) else ItemState.UNKNOWN
    named = (evidence.get(key) for key in ("owed_item", "owed_work", "owed"))
    return [Item(state, text) for text in named if text and isinstance(text, str)][:1]
