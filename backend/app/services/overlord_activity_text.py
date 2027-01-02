"""Plain sentences for the overlord's Activity page.

A run of the overlord records what it found as items that agents wrote for
agents: ids, commit hashes, names of plans. The functions here turn such a
record into one short sentence that a person understands at first sight. Pure:
no reads and no clock.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any, NamedTuple

from app.schemas.overlord_activity import FollowUpResult
from app.services.overlord_items import (
    ItemState,
    handed_on,
    items_of,
    own_deeds,
    own_items,
)

SENTENCE_MAX = 100
MESSAGE_MAX = 160
QUESTION_MAX = 240
#: How much of a plan's name a sentence spends on it.
_PLAN_NAME_MAX = 44
#: A text of this length, or one that names a pull request or a plan, does not
#: need the ids beside it.
_SAYS_ENOUGH = 20

# ---- Ids in a text -----------------------------------------------------------

UUID_PATTERN = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
#: A commit or the start of an id: it holds a digit and a letter, so that
#: neither a number nor a word is taken for one.
_SHORT_ID = r"(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?:-[0-9a-f]{4})?"
_ID = rf"(?<![\w#-])(?:{UUID_PATTERN}|{_SHORT_ID})(?![\w-])"
_IDS = rf"{_ID}(?:(?:, | and |, and |/| \+ ){_ID})*"
_SIDE_NOTE = re.compile(
    "|".join(
        (
            # "gate 1a2b3c4d follow-up: vet the plan" is about "vet the plan".
            rf"^(?:its |own |the )?(?:gate|finding) {_ID}[^:()]{{0,30}}: (?=\S+ \S)",
            rf"\s*[(\[][^()\[\]]*{_ID}[^()\[\]]*[)\]]",
            rf"(?:,| /| and) (?:its )?(?:gates?|findings?) {_IDS}",
            rf"(?:\s+(?:at|@|=)(?:\s+head)?|(?<=\d)\s+head)\s*{_IDS}",
        )
    )
)
_ANY_ID = re.compile(_ID)
#: "decision on candidate 1a2b3c4d" says little to a reader.
_ABOUT_AN_ID = re.compile(rf"[^#“]*{_ID}")
_SPACE_BEFORE_MARK = re.compile(r"\s+([,;:.)])")

_PLAN_STEM = re.compile(r"(?<![\w/-])\d{4}-\d{2}-\d{2}-([a-z0-9]+(?:-[a-z0-9]+)+)")
_PULL_REQUEST = re.compile(r"(?<![\w./-])[\w.-]+/([\w.-]+#\d+)")
_LANE = re.compile(r"(?<=lane )[\w.-]+/(?=[\w.-]+/)")
_ONLY_PULL_REQUEST = re.compile(r"(?:PR )?([\w.-]+#\d+)")

#: The page speaks to the operator.
_TO_YOU = re.compile(r"\b(ask|by|for|from|to|with) the operator\b(?!')")
_YOURS = re.compile(
    r"\bthe operator's\b|^operator(?:'s)?(?= (?:answer|approval|decision|ruling))"
)


def one_line(text: str) -> str:
    """The text without line breaks and without the marks of its formatting."""
    return " ".join(text.replace("`", "").replace("**", "").split())


def cut(text: str, limit: int) -> str:
    """At most ``limit`` characters, ended at a word, with "…" when cut."""
    if len(text) <= limit:
        return text
    head = text[: limit - 2]
    if not text[limit - 2].isspace() and " " in head:
        head = head.rsplit(" ", 1)[0]
    bracket = head.rfind("(")
    if bracket > limit // 3 and ")" not in head[bracket:]:
        head = head[:bracket]
    head = head.rstrip(" ,;:.(“-")
    if head.endswith("…”"):
        return head
    return head + ("…”" if head.count("“") > head.count("”") else "…")


def _plan_name(stem: re.Match[str]) -> str:
    return f"“{cut(stem[1].replace('-', ' '), _PLAN_NAME_MAX)}”"


def _tidy(text: str) -> str:
    return _SPACE_BEFORE_MARK.sub(r"\1", text).strip(" ,;:.-+")


def _with_short_ids(text: str) -> str:
    """Without the ids that only say where to look, unless little is left then."""
    bare = _tidy(_SIDE_NOTE.sub("", text))
    if len(bare) < _SAYS_ENOUGH and not re.search("[#“]", bare):
        bare = _tidy(text)
    return _ANY_ID.sub(lambda id: id[0][:8], bare)


def plain_text(text: str) -> str:
    """What an agent wrote, as a person would say it, on one line."""
    plain = _with_short_ids(_PLAN_STEM.sub(_plan_name, one_line(text)))
    return _LANE.sub("", _PULL_REQUEST.sub(r"\1", plain))


def _plain_item(text: str) -> str:
    plain = _YOURS.sub("your", _TO_YOU.sub(r"\1 you", plain_text(text)))
    alone = _ONLY_PULL_REQUEST.fullmatch(plain)
    return f"pull request {alone[1]}" if alone else plain


# ---- One sentence per answer -------------------------------------------------


def _named(opening: str, texts: Iterable[str]) -> str:
    """The opening and as many different texts as fit, with "(and 2 more)" for the
    rest. Those that are little more than an id come last."""
    plain = sorted(
        dict.fromkeys(map(_plain_item, texts)),
        key=lambda text: _ABOUT_AN_ID.fullmatch(text) is not None,
    )
    for shown in range(len(plain), 0, -1):
        rest = len(plain) - shown
        ending = f" (and {rest} more)" if rest else ""
        sentence = f"{opening}: {'; '.join(plain[:shown])}{ending}"
        if len(sentence) <= SENTENCE_MAX:
            return sentence
    room = SENTENCE_MAX - len(f"{opening}: {ending}")
    return f"{opening}: {cut(plain[0], room)}{ending}"


def _first_of(
    evidence: Mapping[str, Any], states: Iterable[ItemState]
) -> tuple[ItemState, list[str]] | None:
    """The first of these states that an item has, and the items that have it."""
    items = items_of(evidence)
    for state in states:
        texts = [item.text for item in items if item.state is state]
        if texts:
            return state, texts
    return None


def _told(
    evidence: Mapping[str, Any], openings: Mapping[ItemState, str], otherwise: str
) -> str:
    found = _first_of(evidence, openings)
    return _named(openings[found[0]], found[1]) if found else otherwise


_STILL_OPEN = {
    ItemState.OPEN: "Still to do",
    ItemState.UNPROVEN: "Could not prove",
    ItemState.RESERVED: "Still to do",
}
_SETTLED = {
    ItemState.DONE: "done",
    ItemState.WATCHED: "handed on",
    ItemState.NOTED: "written down for later",
}
_NOT_KNOWN = "Not known whether it was done"


def work_left_sentence(evidence: Mapping[str, Any]) -> str:
    others = (ItemState.NOTED, ItemState.WATCHED, ItemState.UNKNOWN)
    return _told(
        evidence,
        _STILL_OPEN | dict.fromkeys(others, "Still to do"),
        "Work is left; the record does not say what.",
    )


def finished_sentence(evidence: Mapping[str, Any], *, already: bool) -> str:
    """``already``: a follow-up found it so, and did nothing itself."""
    settled = {
        state: f"Was already {words}" if already else words.capitalize()
        for state, words in _SETTLED.items()
    }
    return _told(
        evidence,
        _STILL_OPEN | settled | {ItemState.UNKNOWN: _NOT_KNOWN},
        "Nothing was left to do.",
    )


def needs_you_sentence(evidence: Mapping[str, Any], *, waits: bool, asked: bool) -> str:
    """``asked``: it put a question to the operator."""
    opening = "Waiting for you" if waits else "Was waiting for you"
    left = (
        ItemState.RESERVED,
        ItemState.OPEN,
        ItemState.UNPROVEN,
        ItemState.UNKNOWN,
    )
    for_what = (
        " to answer a question" if asked else "; the record does not say for what"
    )
    return _told(evidence, dict.fromkeys(left, opening), f"{opening}{for_what}.")


def went_on_sentence(evidence: Mapping[str, Any]) -> str:
    """What a run did in the session it was in."""
    items = [item.text for item in own_items(evidence)]
    return _named("Worked on", items) if items else _named("Did", own_deeds(evidence))


class FollowUp(NamedTuple):
    """What became of work that a gate should have started and did not."""

    result: FollowUpResult
    sentence: str


#: The first of these states that an item has decides.
_BECAME: Mapping[ItemState, tuple[FollowUpResult, str]] = {
    ItemState.OPEN: (FollowUpResult.OPEN, "Still to do"),
    ItemState.UNPROVEN: (FollowUpResult.OPEN, "Could not prove"),
    ItemState.RESERVED: (FollowUpResult.OPEN, "Still to do"),
    ItemState.NOTED: (FollowUpResult.OPEN, "Still to do"),
    ItemState.DONE: (FollowUpResult.DONE, "Done"),
    ItemState.WATCHED: (FollowUpResult.HANDED_ON, "Handed on"),
    ItemState.UNKNOWN: (FollowUpResult.NOT_RECORDED, _NOT_KNOWN),
}


def follow_up(evidence: Mapping[str, Any]) -> FollowUp:
    if found := _first_of(evidence, _BECAME):
        state, texts = found
        result, opening = _BECAME[state]
        return FollowUp(result, _named(opening, texts))
    if handed_on(evidence):
        return FollowUp(
            FollowUpResult.HANDED_ON, "Handed on; the record does not say what."
        )
    return FollowUp(
        FollowUpResult.NOT_RECORDED, "The record does not say what became of it."
    )


_COMPUTER = re.compile(
    r"\b(?:session(?: ran)? on|transcript is on)(?: host)? (?!host\b|device\b)([a-z][\w-]*)",
    re.I,
)
_INPUT_NAME = re.compile(r"^B\d+\w*(?: [\w-]+)?: ")


def unreadable_sentence(unreadable: Sequence[Any]) -> str:
    """The first input that the run could not read, in plain words."""
    reason = next((one_line(r) for r in unreadable if isinstance(r, str) and r), "")
    if not reason:
        return "Could not read the session; the record does not say why."
    if "transcript" not in reason.lower():
        return _named("Could not read the session", [_INPUT_NAME.sub("", reason)])
    computer = _COMPUTER.search(reason)
    if computer and not re.fullmatch(_SHORT_ID, computer[1]):
        return f"Could not read the session: its transcript is on {computer[1]}"
    if "not on th" in reason:
        return "Could not read the session: its transcript is on another computer"
    return "Could not read the session: its transcript was not found"


# ---- Messages and checks -----------------------------------------------------

#: Some records only say where the message is kept, or that none was sent.
_NO_MESSAGE = re.compile(
    r"\(?(?:n/a\b|not sent|own[- ]session|self\b|(?:sent|stored)\b.*?\bmessage\b"
    r"|full text is\b)",
    re.I,
)
#: How the closing paragraph begins that every message carries.
_CLOSING = re.compile(
    r"If nothing stops you, continue|Do not wait for CI|Before you act, read"
    r"|— /next-move "
)


def message_text(drafted: Any) -> str | None:
    """The first words of a message, or None when the record does not hold them."""
    if not isinstance(drafted, str) or _NO_MESSAGE.match(drafted.strip()):
        return None
    text = plain_text(_CLOSING.split(drafted, maxsplit=1)[0])
    return cut(text, MESSAGE_MAX) or None


#: What a wrong finish had overlooked, by the check that failed.
_MISSED = {
    "phase-1-owed-items-union": "It had overlooked work that was still open",
    "phase-1-default-deny-e": "It had no proof",
    "phase-2-gate-watch-verdict": "It relied on a gate that does not move the work",
    "phase-2-pr-watch-verdict": "It relied on a pull request that nobody watched",
    "phase-4-recheck-dispatch": "A second look could not prove it",
    "next-move-reopen": "A later look found work that was still open",
}
_NOT_ALL_READ = "phase-3-obligations-coverage"


def missed_sentence(audit: Mapping[str, Any]) -> str:
    """What the overlord had overlooked when it marked a session finished."""
    check = audit.get("failed_check")
    if check == _NOT_ALL_READ:
        return "It had not read every place where open work can be listed."
    opening = _MISSED.get(str(check), "The check found work that was still open")
    recorded = audit.get("items")
    failed = [
        item["item"]
        for item in (recorded if isinstance(recorded, list) else [])
        if isinstance(item, dict)
        and item.get("failed_check")
        and isinstance(item.get("item"), str)
    ]
    return _named(opening, failed) if failed else f"{opening}."
