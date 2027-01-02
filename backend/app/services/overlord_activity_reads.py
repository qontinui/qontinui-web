"""Ask coord for everything behind the overlord's Activity page.

Without the first page of decisions there is no answer. Every other read only adds
to it: when one fails, the answer says what is not known.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterable, Sequence
from datetime import datetime, timedelta
from itertools import batched
from typing import Any
from uuid import UUID

from app.schemas.overlord_activity import (
    ActivityAnswer,
    ActivityHours,
    CouldNotStart,
)
from app.services.kept_values import KeptValues
from app.services.overlord_activity import (
    MAX_WRONG_ONES,
    CoordRecords,
    Question,
    Questions,
    needs_you,
    question_of,
    waiting_from_before,
)
from app.services.overlord_decision import (
    Decision,
    looks_after,
    looks_since,
    newest_looks,
)
from app.services.overlord_ledger import CoordDoors, Ledger, open_ledger, or_none
from app.services.overlord_verdicts import found_wrong

_TEN_MINUTES = 600.0

# ---- What the decisions name -------------------------------------------------


async def _waiting_questions(doors: CoordDoors) -> dict[str, Question]:
    """Every question that waits for the operator."""
    found: dict[str, Question] = {}
    most = 500
    for offset in range(0, 10 * most, most):
        page = await doors.operator(
            "/coord/agent-questions/pending",
            {"audience": "operator", "limit": most, "offset": offset},
        )
        rows = page["questions"]
        found |= {row["question_id"]: question_of(row) for row in rows}
        if len(rows) < most:
            return found
    raise ValueError("more questions wait than are read")


async def _read_singly(
    doors: CoordDoors, decisions: Iterable[Decision], known: Questions
) -> Questions:
    """The same questions, with what only the read of a single one tells: what was
    advised, and how it ended when the list of those that wait could not be read."""
    ids = {
        id for d in decisions for id in d.question_ids if known.waits(id) is not False
    }

    async def read(question_id: str) -> Question:
        return question_of(
            await doors.operator(f"/coord/agent-questions/{question_id}")
        )

    found = await asyncio.gather(*(or_none("question", read(id)) for id in ids))
    told = {id: question for id, question in zip(ids, found, strict=True) if question}
    return Questions({**known.by_id, **told}, all_waiting=known.all_waiting)


async def _wrong_finishes(
    ledger: Ledger, looks: Sequence[Decision], since: datetime
) -> list[tuple[Decision, datetime | None]] | None:
    """The newest wrong finishes, each with the next look at its session.

    None: this coord cannot list them.
    """
    if not ledger.short:
        return None

    async def looked_again(wrong: Decision) -> datetime | None:
        found = found_wrong(wrong)
        if found is None:
            return None
        if found.at < since:
            later = await ledger.after(wrong, found.at)
        else:
            later = looks_after(looks, wrong, found.at)
        return min((look.at for look in later), default=None)

    page = await ledger.page(limit=MAX_WRONG_ONES, wrong_finish="true", history="true")
    again = await asyncio.gather(*map(looked_again, page.decisions))
    return list(zip(page.decisions, again, strict=True))


async def _passes(doors: CoordDoors) -> list[datetime]:
    """When the newest pass over the open tabs began; empty: there was none."""
    answer = await doors.overlord("/coord/overlord/passes", {"limit": 1})
    return [datetime.fromisoformat(p["started_at"]) for p in answer["passes"]]


_REFUSED_RUN = "next-move reads manifest refused"
#: How long coord serves a note, and how long the answer waits for all of them.
_NOTES_SERVED = timedelta(days=14)
_NOTES_SECONDS = 5.0


async def _could_not_start(doors: CoordDoors, since: datetime) -> CouldNotStart:
    """How many runs could not read their rules. All they leave is a note."""
    number = 0
    params: dict[str, Any] = {
        "resource_keys": "overlord-gap:overlord-info-gaps",
        "limit": 100,
    }
    async with asyncio.timeout(_NOTES_SECONDS):
        while True:
            page = await doors.operator("/coord/findings", params)
            if not page["available"]:
                raise ValueError("coord has no notes to read")
            for note in page["findings"]:
                if datetime.fromisoformat(note["created_at"]) < since:
                    return CouldNotStart(count=number, since=since)
                own = note["tenant_id"] == str(doors.tenant_id)
                if own and note["title"].startswith(_REFUSED_RUN):
                    number += 1
            if not page["next_cursor"]:
                return CouldNotStart(count=number, since=since)
            params["cursor"] = page["next_cursor"]


computers: KeptValues[UUID, dict[str, str]] = KeptValues(seconds=_TEN_MINUTES, most=50)


async def _computers(doors: CoordDoors) -> dict[str, str]:
    """The name of the computer behind each device."""
    names = computers.get(doors.tenant_id)
    if names is None:
        answer = await doors.operator("/coord/computers")
        names = {
            device["device_id"]: device["hostname"]
            for device in answer["unreported_devices"] or []
        }
        for computer in answer["computers"]:
            for device in computer["devices"]:
                names[device["device_id"]] = computer["hostname"] or device["hostname"]
        computers.put(doors.tenant_id, names)
    return names


titles: KeptValues[tuple[UUID, str], str] = KeptValues(seconds=_TEN_MINUTES, most=10000)


async def _titles(doors: CoordDoors, decisions: Iterable[Decision]) -> dict[str, str]:
    """What each session is about, for the sessions that coord can name."""
    ids = {d.claude_code_session_id for d in decisions if d.claude_code_session_id}
    found = {id: title for id in ids if (title := titles.get((doors.tenant_id, id)))}

    async def read(some: Iterable[str]) -> dict[str, str]:
        answer = await doors.operator(
            "/coord/subprojects/by-sessions", {"ids": ",".join(some)}
        )
        return {id: item["title"] for id, item in answer["items"].items()}

    parts = batched(sorted(ids - found.keys()), 200)
    for named in await asyncio.gather(*(or_none("titles", read(p)) for p in parts)):
        for id, title in (named or {}).items():
            titles.put((doors.tenant_id, id), title)
            found[id] = title
    return found


# ---- All of it ---------------------------------------------------------------


async def _without_later_look(
    ledger: Ledger, older: Sequence[Decision]
) -> tuple[list[Decision], set[str]]:
    """Those whose session was not looked at again with another answer, and the ids of
    those of which that could not be read: they stay."""
    later = await asyncio.gather(
        *(or_none("later looks", ledger.after(d, d.at)) for d in older)
    )
    still = [
        decision
        for decision, looks in zip(older, later, strict=True)
        if all(k.mapped_class is ActivityAnswer.NEEDS_OPERATOR for k in looks or [])
    ]
    unread = {
        decision.intervention_id
        for decision, looks in zip(older, later, strict=True)
        if looks is None
    }
    return still, unread


def _gaps(missing: int, *, older_known: bool, unsettled: int) -> list[str]:
    """What could not be read, one sentence each."""
    gaps = []
    if missing:
        gaps.append(
            "One decision could not be read."
            if missing == 1
            else f"About {missing} decisions could not be read."
        )
    if not older_known:
        gaps.append("Older sessions that wait for you are not known.")
    if unsettled:
        gaps.append(
            "For one session it is not known whether it still waits for you."
            if unsettled == 1
            else f"For {unsettled} sessions it is not known whether they still wait "
            "for you."
        )
    return gaps


async def read_records(
    doors: CoordDoors, hours: ActivityHours, now: datetime
) -> CoordRecords:
    """What coord holds on a window. Raises when its decisions cannot be read."""
    ledger, first = await open_ledger(doors, now - timedelta(hours=hours))
    longest = ActivityHours.MONTH if ledger.short else ActivityHours.WEEK
    hours = min(hours, longest)
    since = now - timedelta(hours=hours)

    (
        (decisions, missing),
        asked,
        pending,
        passes,
        could_not_start,
        names,
    ) = await asyncio.gather(
        ledger.window(first, since),
        or_none("decisions that need the operator", ledger.asked()),
        or_none("questions", _waiting_questions(doors)),
        or_none("passes", _passes(doors)),
        or_none("notes", _could_not_start(doors, max(since, now - _NOTES_SERVED))),
        or_none("computers", _computers(doors)),
    )
    looks = looks_since(decisions, since)
    newest = newest_looks(looks).values()
    asking, broken = asked or ([], 0)
    questions = Questions(pending or {}, all_waiting=pending is not None)
    older = waiting_from_before(asking, looks, questions, now)
    questions, wrong = await asyncio.gather(
        _read_singly(doors, [*newest, *older], questions),
        or_none("wrong finishes", _wrong_finishes(ledger, looks, since)),
    )
    older = waiting_from_before(asking, looks, questions, now)
    (older, unread), named = await asyncio.gather(
        _without_later_look(ledger, older),
        _titles(doors, [*looks, *older, *(decision for decision, _ in wrong or [])]),
    )
    unread |= {
        decision.intervention_id
        for decision in [*newest, *older]
        if decision.question_ids and needs_you(decision, questions, now) is None
    }
    return CoordRecords(
        read_at=now,
        hours=hours,
        longest=longest,
        decisions=decisions,
        all_read=not missing,
        gaps=_gaps(
            missing, older_known=asked is not None, unsettled=len(unread) + broken
        ),
        questions=questions,
        older=older,
        computers=names or {},
        titles=named,
        finishes=first.finish_counts,
        wrong=wrong,
        passes=passes,
        could_not_start=could_not_start,
    )
