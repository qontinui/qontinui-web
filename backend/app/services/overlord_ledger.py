"""Coord's ledger of the overlord's decisions, read page by page."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable
from dataclasses import dataclass
from datetime import datetime
from itertools import count
from typing import Any, Protocol
from uuid import UUID

import httpx
import structlog
from fastapi import HTTPException, status
from pydantic import BaseModel, ValidationError

from app.services.kept_values import KeptValues
from app.services.overlord_decision import (
    EVIDENCE_KEYS,
    Decision,
    looks_after,
    object_of,
    time_of,
)
from app.services.overlord_verdicts import FinishCounts

logger = structlog.get_logger(__name__)

LEDGER_PATH = "/coord/overlord/interventions"
#: The most decisions that coord serves at once.
PAGE = 200
COORD_TIMEOUT = httpx.Timeout(10.0)
#: How many reads of coord run at the same time for one answer.
AT_ONCE = 6


class CoordDoors(Protocol):
    """One operator's way to coord. A read that fails raises."""

    tenant_id: UUID

    async def overlord(self, path: str, params: dict[str, Any]) -> Any:
        """The overlord's own records: they open to web's service credential."""

    async def operator(self, path: str, params: dict[str, Any] | None = None) -> Any:
        """Everything else: it opens to the operator's own credential only."""


#: A read that coord refused or did not answer, or an answer in another shape.
_FAILED = (
    HTTPException,
    httpx.RequestError,
    TimeoutError,
    ValueError,
    LookupError,
    TypeError,
    AttributeError,
)


async def or_none[T](what: str, reading: Awaitable[T]) -> T | None:
    """What a read brings, or None when it fails."""
    try:
        return await reading
    except _FAILED as exc:
        logger.warning(
            "overlord_activity_read_failed",
            what=what,
            error=type(exc).__name__,
            status=getattr(exc, "status_code", None),
        )
        return None


def _decision_of(row: Any) -> Decision | None:
    """One row of the list. None: web cannot read it, and the log says why."""
    try:
        return Decision.model_validate(row)
    except ValidationError as exc:
        logger.warning(
            "overlord_decision_unreadable",
            intervention_id=object_of(row).get("intervention_id"),
            fields=[".".join(map(str, error["loc"])) for error in exc.errors()],
        )
        return None


class _Served(BaseModel):
    """A page as coord serves it."""

    interventions: list[Any]
    total_matching: int
    finish_counts: FinishCounts | None = None


@dataclass(frozen=True)
class Page:
    decisions: list[Decision]
    #: How many more stand on it that web cannot read.
    broken: int
    #: How many the whole list held when the page was read.
    total: int
    finish_counts: FinishCounts | None

    def reaches_behind(self, moment: datetime) -> bool:
        return any(decision.observed_at < moment for decision in self.decisions)


class Ledger:
    """Coord's list of decisions, newest first."""

    def __init__(self, doors: CoordDoors, *, short: bool) -> None:
        self._doors = doors
        #: False: this coord serves whole chains only, and knows no window.
        self.short = short

    async def page(
        self, offset: int = 0, *, since: datetime | None = None, **asked: Any
    ) -> Page:
        """The decisions from a place in the list on. Trial runs are left out."""
        params: dict[str, Any] = {"mode": "live", "limit": PAGE, "offset": offset}
        if self.short:
            params |= {"history": "false", "evidence_keys": ",".join(EVIDENCE_KEYS)}
            if since is not None:
                params["observed_since"] = since.isoformat()
        served = await self._read(params | asked)
        decisions, broken = [], 0
        for row in served.interventions:
            if decision := _decision_of(row):
                decisions.append(decision)
            elif since is None or not _was_before(row, since):
                broken += 1
        return Page(decisions, broken, served.total_matching, served.finish_counts)

    async def _read(self, params: dict[str, Any]) -> _Served:
        try:
            answer = await self._doors.overlord(LEDGER_PATH, params)
        except HTTPException as failure:
            if failure.status_code < 500:
                raise
            answer = await self._doors.overlord(LEDGER_PATH, params)
        try:
            return _Served.model_validate(answer)
        except ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail={
                    "error": "coord_malformed_interventions_page",
                    "message": "coord's decisions came back in a shape web cannot read",
                },
            ) from exc

    async def window(self, first: Page, since: datetime) -> tuple[list[Decision], int]:
        """Every decision since a time, and about how many could not be read."""
        pages, missing, offset = [first], first.broken, PAGE
        # Only a coord that knows no window lists older ones: there the next page may
        # lie behind it.
        at_once = AT_ONCE if self.short else 2
        while offset < pages[-1].total and not pages[-1].reaches_behind(since):
            offsets = range(offset, pages[-1].total, PAGE)[:at_once]
            read = await asyncio.gather(
                *(or_none("decisions", self.page(o, since=since)) for o in offsets)
            )
            for place, page in zip(offsets, read, strict=True):
                if pages[-1].reaches_behind(since):
                    break
                if page is None:
                    missing += min(PAGE, pages[-1].total - place)
                else:
                    missing += page.broken
                    pages.append(page)
            offset = offsets[-1] + PAGE
        if offset > PAGE:
            # What changed while the rest was read stands at the top now.
            again = await or_none("decisions", self.page(since=since))
            pages += [again] if again else []
        decisions = [decision for page in pages for decision in page.decisions]
        if self.short:
            different = {decision.intervention_id for decision in decisions}
            missing = max(0, pages[-1].total - len(different))
        return decisions, missing

    async def asked(self) -> tuple[list[Decision], int]:
        """Every decision that needs the operator, however old it is, and how many
        more web cannot read."""
        decisions: list[Decision] = []
        broken = 0
        for offset in count(0, PAGE):
            page = await self.page(offset, stop_class="B")
            decisions += page.decisions
            broken += page.broken
            if offset + PAGE >= page.total:
                break
        return decisions, broken

    async def after(self, decision: Decision, moment: datetime) -> list[Decision]:
        """The looks at the decision's session after a time."""
        named: dict[str, Any]
        if decision.claude_code_session_id:
            named = {"claude_code_session_id": decision.claude_code_session_id}
        elif decision.session_id:
            named = {"session_id": decision.session_id}
        else:
            return []
        page = await self.page(since=moment, **named)
        return looks_after(page.decisions, decision, moment)


def _was_before(row: Any, moment: datetime) -> bool:
    observed_at = time_of(object_of(row).get("observed_at"))
    return observed_at is not None and observed_at < moment


#: Set while coord is known to have no filters for a window.
older_coord: KeptValues[str, bool] = KeptValues(seconds=600.0, most=1)


def _unknown_filter(refusal: HTTPException) -> bool:
    """Coord's answer to the name of a filter that it does not have."""
    return (
        refusal.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
        and isinstance(refusal.detail, dict)
        and refusal.detail.get("error") == "invalid_overlord_intervention_body"
    )


async def open_ledger(doors: CoordDoors, since: datetime) -> tuple[Ledger, Page]:
    """The list in the form that this coord serves, with its first page."""
    if not older_coord.get(LEDGER_PATH):
        ledger = Ledger(doors, short=True)
        try:
            return ledger, await ledger.page(since=since, finish_counts="true")
        except HTTPException as refusal:
            if not _unknown_filter(refusal):
                raise
            older_coord.put(LEDGER_PATH, True)
    ledger = Ledger(doors, short=False)
    return ledger, await ledger.page(since=since)
