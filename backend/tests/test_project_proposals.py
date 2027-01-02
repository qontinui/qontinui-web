"""``/api/v1/project-proposals``: what visitors send in from the sign-up page.

Every request here goes through the REAL app (``app.main.app``), so the body
cap, the rate limiter, the headers and the error shapes are the production
ones. The sessions commit for real, because the order of things is part of what
is tested: the row has to be there for another connection before the email is
attempted. Each test deletes the rows it stored.

Only the mail transport is replaced: :class:`_Mailbox` stands in for
``EmailTransportService``. The composer, the templates and the hourly bound on
these emails are the real ones.
"""

from __future__ import annotations

import asyncio
import contextlib
import email.policy
import html
import json
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import aiosmtplib
import httpx
import pytest
import pytest_asyncio
import structlog
from fastapi import FastAPI
from limits import parse
from sqlalchemy import delete, event, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from structlog.testing import capture_logs

from app.api.deps import get_async_db
from app.auth import cognito_user
from app.core.audit import audit_logger
from app.core.config import Settings, settings
from app.crud import project_proposal as crud
from app.db.session import AsyncSessionLocal
from app.middleware.rate_limit import user_limiter
from app.models.audit_log import AuditLog
from app.models.project_proposal import ProjectProposal
from app.models.user import User
from app.schemas.project_proposal import ProjectProposalCreate
from app.services import project_proposal_notice as notice
from app.services.email import (
    EmailTemplateService,
    EmailTransportService,
    ProjectProposalNoticeComposer,
)

PATH = "/api/v1/project-proposals"
TEAM = "team@example.com"
#: What the contract promises the visitor: no I, O, 0 or 1 to misread.
REFERENCE = re.compile(r"QP-[A-HJ-NP-Z2-9]{6}")
#: Documentation addresses, which nothing else in a log line could contain by
#: accident.
PEER = "198.51.100.23"
OTHER_PEER = "203.0.113.7"

#: In everything the visitor of these tests types. It finds their rows among
#: any others in the table, and their words among the log lines.
_TOKEN = uuid4().hex

Sessions = async_sessionmaker[AsyncSession]


def _submission(**changes: Any) -> dict[str, Any]:
    return {
        "name": f"Nadia {_TOKEN}",
        "email": f"nadia.{_TOKEN}@example.com",
        "company": f"Kiln {_TOKEN}",
        "proposal": f"A booking page for our kiln.\n\nIt shows free slots. {_TOKEN}",
        "website": "",
        **changes,
    }


# ---------------------------------------------------------------------------
# Substrate
# ---------------------------------------------------------------------------


@dataclass
class _Mail:
    to_email: str
    subject: str
    text_body: str
    html_body: str


class _Mailbox:
    """Stands in for ``EmailTransportService`` and keeps what it is given."""

    def __init__(self) -> None:
        self.mails: list[_Mail] = []
        #: What a send answers. An exception is raised instead.
        self.outcome: bool | Exception = True
        #: Awaited while the send is under way.
        self.while_sending: Callable[[], Awaitable[None]] | None = None

    async def send_email(
        self, to_email: str, subject: str, text_body: str, html_body: str
    ) -> bool:
        self.mails.append(_Mail(to_email, subject, text_body, html_body))
        if self.while_sending is not None:
            await self.while_sending()
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


@pytest_asyncio.fixture
async def sessions(test_engine: AsyncEngine) -> AsyncIterator[Sessions]:
    # The app's own session options, on the test's engine.
    maker = async_sessionmaker(**(AsyncSessionLocal.kw | {"bind": test_engine}))
    yield maker
    async with maker() as db:
        await db.execute(
            delete(ProjectProposal).where(ProjectProposal.email.contains(_TOKEN))
        )
        await db.commit()


@pytest.fixture(autouse=True)
def mailbox(monkeypatch: pytest.MonkeyPatch) -> _Mailbox:
    """Autouse, so that no test here can reach a real mail server."""
    box = _Mailbox()
    monkeypatch.setattr(notice, "EmailTransportService", lambda: box)
    monkeypatch.setattr(settings, "PROJECT_PROPOSAL_EMAIL", TEAM)
    return box


@pytest.fixture(autouse=True)
def _fresh_buckets(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Every test starts with empty rate-limit buckets, and leaves none behind."""
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    user_limiter.reset()
    yield
    user_limiter.reset()


@pytest.fixture
def real_app(sessions: Sessions, monkeypatch: pytest.MonkeyPatch) -> Iterator[FastAPI]:
    from app.main import app

    async def _db() -> AsyncIterator[AsyncSession]:
        async with sessions() as db:
            yield db

    monkeypatch.setattr(notice, "AsyncSessionLocal", sessions)
    app.dependency_overrides[get_async_db] = _db
    yield app
    app.dependency_overrides.pop(get_async_db, None)


def _browser(app: ASGIApp, peer: str = PEER) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=(peer, 4711)),
        base_url="http://testserver",
    )


@pytest_asyncio.fixture
async def client(real_app: ASGIApp) -> AsyncIterator[httpx.AsyncClient]:
    async with _browser(real_app) as c:
        yield c


async def _post(client: httpx.AsyncClient, body: Any, **headers: str) -> httpx.Response:
    # ``json.dumps`` and not httpx's ``json=``, which cannot send half a
    # surrogate pair. A client can.
    return await client.post(
        PATH,
        content=json.dumps(body),
        headers={"Content-Type": "application/json", **headers},
    )


async def _stored(sessions: Sessions) -> list[ProjectProposal]:
    """This visitor's rows, read on a connection of its own."""
    async with sessions() as db:
        rows = await db.scalars(
            select(ProjectProposal).where(ProjectProposal.email.contains(_TOKEN))
        )
        return list(rows)


# ---------------------------------------------------------------------------
# What is stored and answered
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_proposal_is_stored_and_answered_with_its_reference(
    client: httpx.AsyncClient, sessions: Sessions
) -> None:
    before = datetime.now(UTC)
    response = await _post(client, _submission())

    assert response.status_code == 201, response.text
    answer = response.json()
    assert set(answer) == {"reference", "received_at"}
    assert REFERENCE.fullmatch(answer["reference"])
    received_at = datetime.fromisoformat(answer["received_at"])
    assert received_at.utcoffset() == timedelta(0)
    assert before <= received_at <= datetime.now(UTC)

    [row] = await _stored(sessions)
    assert (row.reference, row.received_at) == (answer["reference"], received_at)
    typed = _submission()
    assert row.name == typed["name"]
    assert row.email == typed["email"]
    assert row.company == typed["company"]
    assert row.proposal == typed["proposal"]


@pytest.mark.parametrize(
    "company",
    [
        {"company": None},
        {"company": ""},
        {"company": " \t\n"},
        {"company": "\u200d"},
        {},
    ],
)
@pytest.mark.asyncio
async def test_a_company_left_blank_is_stored_as_null(
    client: httpx.AsyncClient, sessions: Sessions, company: dict[str, Any]
) -> None:
    body = _submission()
    del body["company"]
    response = await _post(client, body | company)

    assert response.status_code == 201, response.text
    [row] = await _stored(sessions)
    assert row.company is None


#: 254 characters, the longest address there is.
_LONGEST_EMAIL = f"{_TOKEN:a<64}@{'b' * 63}.{'c' * 63}.{'d' * 57}.com"


@pytest.mark.parametrize(
    ("field", "typed", "stored"),
    [
        ("name", "N", "N"),
        ("name", f"  {'n' * 120}\n", "n" * 120),
        ("email", _LONGEST_EMAIL, _LONGEST_EMAIL),
        ("company", f" {'c' * 160} ", "c" * 160),
        ("proposal", "p" * 20, "p" * 20),
        ("proposal", f"\n\n{'p' * 8000}\n", "p" * 8000),
        # Twelve bytes each on the wire, so also the largest valid body.
        ("proposal", "\U0001f600" * 8000, "\U0001f600" * 8000),
    ],
    ids=[
        "shortest_name",
        "longest_name",
        "longest_email",
        "longest_company",
        "shortest_proposal",
        "longest_proposal",
        "longest_proposal_of_emoji",
    ],
)
@pytest.mark.asyncio
async def test_a_value_at_its_bound_is_stored_whole(
    client: httpx.AsyncClient,
    sessions: Sessions,
    field: str,
    typed: str,
    stored: str,
) -> None:
    response = await _post(client, _submission(**{field: typed}))

    assert response.status_code == 201, response.text
    [row] = await _stored(sessions)
    assert getattr(row, field) == stored


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"name": " \n "}, "name"),
        ({"name": "\u200c \u200d"}, "name"),
        ({"name": "n" * 121}, "name"),
        ({"name": None}, "name"),
        ({"name": 7}, "name"),
        ({"email": "not an address"}, "email"),
        ({"email": ""}, "email"),
        ({"email": f"{_TOKEN}@example.com\r\nBcc: x@example.com"}, "email"),
        ({"email": "\ud800@example.com"}, "email"),
        ({"email": _LONGEST_EMAIL.replace(".com", "d.com")}, "email"),
        ({"company": "c" * 161}, "company"),
        ({"company": ["Kiln"]}, "company"),
        ({"proposal": f" {'p' * 19} "}, "proposal"),
        # Twenty characters, of which a reader would see none.
        ({"proposal": "\u200b" * 20}, "proposal"),
        ({"proposal": "\u200c\u200d" * 10}, "proposal"),
        ({"proposal": "\u3000" * 20}, "proposal"),
        ({"proposal": "p" * 8001}, "proposal"),
        ({"website": None}, "website"),
        ({"role": "admin"}, "role"),
    ],
)
@pytest.mark.asyncio
async def test_what_the_contract_does_not_allow_is_refused(
    client: httpx.AsyncClient,
    sessions: Sessions,
    mailbox: _Mailbox,
    changes: dict[str, Any],
    field: str,
) -> None:
    response = await _post(client, _submission(**changes))

    assert response.status_code == 422, response.text
    answer = response.json()
    assert answer["error"] == "VALIDATION_ERROR"
    assert [detail["field"] for detail in answer["details"]] == [f"body.{field}"]
    assert await _stored(sessions) == []
    assert mailbox.mails == []


@pytest.mark.parametrize("field", ["name", "email", "proposal"])
@pytest.mark.asyncio
async def test_a_missing_field_is_refused(
    client: httpx.AsyncClient, field: str
) -> None:
    body = _submission()
    del body[field]
    response = await _post(client, body)

    assert response.status_code == 422, response.text
    assert [d["field"] for d in response.json()["details"]] == [f"body.{field}"]


@pytest.mark.asyncio
async def test_a_body_of_many_keys_is_refused_once_and_not_key_by_key(
    client: httpx.AsyncClient,
) -> None:
    """No limit counts the refused bodies, so refusing one has to be cheap."""
    unknown = {f"key{n}": 0 for n in range(5000)}
    response = await _post(client, _submission(**unknown))

    assert response.status_code == 422, response.text[:200]
    [detail] = response.json()["details"]
    assert detail["field"] == "body"


@pytest.mark.parametrize(
    ("field", "typed", "stored"),
    [
        ("name", "Nadia\r\nBcc: x@example.com", "Nadia Bcc: x@example.com"),
        ("name", "\tNadia \u00a0Visitor ", "Nadia Visitor"),
        # A NUL (which PostgreSQL cannot store), a right-to-left override, a
        # zero-width space and half a surrogate pair.
        ("name", "Na\x00di\u202ea\u200b\ud800", "Nadia"),
        # Every kind of line break is one newline; an empty line stays one.
        (
            "proposal",
            "One line.\r\nTwo.\rThree.\u2028\nX",
            "One line.\nTwo.\nThree.\n\nX",
        ),
        ("proposal", " Two things:\n\t- red\x1b[31m\x07\n", "Two things:\n\t- red[31m"),
    ],
)
def test_text_is_cleaned_before_it_is_measured_and_stored(
    field: str, typed: str, stored: str
) -> None:
    submitted = ProjectProposalCreate(**_submission(**{field: typed}))
    assert getattr(submitted, field) == stored


@pytest.mark.parametrize(
    "word",
    [
        # Persian, misspelled without the non-joiner in it.
        "\u0645\u06cc\u200c\u0631\u0648\u062f",
        # A Malayalam name in the older spelling, which ends with a joiner.
        "\u0d2e\u0d4b\u0d39\u0d28\u0d4d\u200d",
        # One family, which without its joiners is three people.
        "\U0001f468\u200d\U0001f469\u200d\U0001f467",
    ],
)
def test_joiners_are_part_of_a_word(word: str) -> None:
    proposal = f"Twenty characters or more, and then {word}"
    submitted = ProjectProposalCreate(**_submission(name=word, proposal=proposal))
    assert (submitted.name, submitted.proposal) == (word, proposal)


@pytest.mark.asyncio
async def test_a_reference_already_in_use_is_not_given_out_again(
    client: httpx.AsyncClient, sessions: Sessions, monkeypatch: pytest.MonkeyPatch
) -> None:
    taken = (await _post(client, _submission(name="First"))).json()["reference"]
    free = crud.new_reference()
    drawn = iter([taken, free])
    monkeypatch.setattr(crud, "new_reference", lambda: next(drawn))

    response = await _post(client, _submission(name="Second"))

    assert response.status_code == 201, response.text
    assert response.json()["reference"] == free
    assert {row.reference: row.name for row in await _stored(sessions)} == {
        taken: "First",
        free: "Second",
    }


@pytest.mark.asyncio
async def test_a_repeat_after_a_lost_answer_is_stored_and_mailed_once(
    client: httpx.AsyncClient, sessions: Sessions, mailbox: _Mailbox
) -> None:
    submission = _submission(submission_id=str(uuid4()))
    first, again = [await _post(client, submission) for _ in range(2)]
    assert first.status_code == again.status_code == 201, again.text
    assert again.json() == first.json()
    assert len(await _stored(sessions)) == len(mailbox.mails) == 1

    # Another submission is another proposal, whatever its words.
    other = await _post(client, submission | {"submission_id": str(uuid4())})
    assert other.json()["reference"] != first.json()["reference"]
    assert len(await _stored(sessions)) == len(mailbox.mails) == 2


@pytest.mark.asyncio
async def test_a_filled_honeypot_is_answered_as_usual_and_stores_and_sends_nothing(
    client: httpx.AsyncClient, sessions: Sessions, mailbox: _Mailbox
) -> None:
    trapped = await _post(client, _submission(website="https://example.com"))
    assert await _stored(sessions) == []
    assert mailbox.mails == []

    # Nothing in the answer tells the two apart.
    genuine = await _post(client, _submission())
    assert trapped.status_code == genuine.status_code == 201
    assert set(trapped.headers) == set(genuine.headers)
    assert set(trapped.json()) == set(genuine.json())
    assert REFERENCE.fullmatch(trapped.json()["reference"])
    received_at = datetime.fromisoformat(trapped.json()["received_at"])
    assert abs(datetime.now(UTC) - received_at) < timedelta(minutes=1)


# ---------------------------------------------------------------------------
# The email to the team
# ---------------------------------------------------------------------------


def test_the_teams_address_is_a_setting_with_a_default() -> None:
    default = Settings.model_fields["PROJECT_PROPOSAL_EMAIL"].default
    assert default == "info@qontinui.com"


@pytest.mark.asyncio
async def test_the_team_is_mailed_the_whole_proposal_and_the_visitor_nothing(
    client: httpx.AsyncClient, sessions: Sessions, mailbox: _Mailbox
) -> None:
    typed = _submission(
        name="Nadia <b>& Co</b>",
        company="Kiln & Sons",
        proposal="A booking page.\n\n\t- free slots\n\t- </pre><script>x()</script>",
    )
    reference = (await _post(client, typed)).json()["reference"]

    [mail] = mailbox.mails
    assert mail.to_email == TEAM
    assert mail.subject == f"New project proposal {reference}"
    for said in (
        reference,
        typed["name"],
        typed["email"],
        typed["company"],
        typed["proposal"],
    ):
        assert said in mail.text_body
        assert html.escape(said) in mail.html_body
    assert "<script" not in mail.html_body

    [row] = await _stored(sessions)
    assert row.notified_at is not None
    assert row.notified_at >= row.received_at


@pytest.mark.asyncio
async def test_the_email_gives_the_time_in_utc(mailbox: _Mailbox) -> None:
    two_hours_ahead = timezone(timedelta(hours=2))
    proposal = ProjectProposal(
        reference="QP-ABC234",
        **_stored_fields(),
        received_at=datetime(2026, 12, 1, 1, 30, tzinfo=two_hours_ahead),
    )
    composer = ProjectProposalNoticeComposer(
        EmailTemplateService(),
        mailbox,  # type: ignore[arg-type]
    )
    assert await composer.send(proposal) is True

    [mail] = mailbox.mails
    assert "2026-11-30 23:30 UTC" in mail.text_body
    assert "2026-11-30 23:30 UTC" in mail.html_body


@pytest.mark.parametrize(
    "outcome", [False, OSError("connection refused")], ids=["refused", "raises"]
)
@pytest.mark.asyncio
async def test_an_email_that_does_not_go_out_costs_the_visitor_nothing(
    client: httpx.AsyncClient,
    sessions: Sessions,
    mailbox: _Mailbox,
    outcome: bool | Exception,
) -> None:
    mailbox.outcome = outcome
    response = await _post(client, _submission())

    assert response.status_code == 201, response.text
    assert [mail.to_email for mail in mailbox.mails] == [TEAM]
    [row] = await _stored(sessions)
    assert row.reference == response.json()["reference"]
    assert row.notified_at is None


class _Server:
    """Runs the app the way a server does: the client has its answer once the
    last of it is out, whatever the app still does afterwards.
    (``httpx.ASGITransport`` alone returns when the app returns.)"""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app
        self.request: asyncio.Task[None]

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        answered = asyncio.Event()

        async def watched_send(message: Message) -> None:
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                answered.set()

        async def run() -> None:
            await self._app(scope, receive, watched_send)

        self.request = asyncio.create_task(run())
        await answered.wait()


@pytest.fixture
def connections_in_use(test_engine: AsyncEngine) -> Iterator[set[int]]:
    in_use: set[int] = set()

    def checkout(_connection: Any, record: Any, _proxy: Any) -> None:
        in_use.add(id(record))

    def checkin(_connection: Any, record: Any) -> None:
        in_use.discard(id(record))

    engine = test_engine.sync_engine
    event.listen(engine, "checkout", checkout)
    event.listen(engine, "checkin", checkin)
    yield in_use
    event.remove(engine, "checkout", checkout)
    event.remove(engine, "checkin", checkin)


@pytest.mark.asyncio
async def test_the_answer_does_not_wait_for_the_email(
    real_app: ASGIApp,
    sessions: Sessions,
    mailbox: _Mailbox,
    connections_in_use: set[int],
) -> None:
    sending, mail_server_answers = asyncio.Event(), asyncio.Event()
    in_use_while_sending: list[set[int]] = []

    async def _slow_mail_server() -> None:
        in_use_while_sending.append(set(connections_in_use))
        sending.set()
        await mail_server_answers.wait()

    mailbox.while_sending = _slow_mail_server
    server = _Server(real_app)
    async with _browser(server) as client:
        response = await asyncio.wait_for(_post(client, _submission()), timeout=30)
    assert response.status_code == 201, response.text

    await asyncio.wait_for(sending.wait(), timeout=30)
    assert not server.request.done()
    # Read on another connection while the email is under way: the row was
    # committed before the email was attempted.
    [row] = await _stored(sessions)
    assert row.reference == response.json()["reference"]
    assert row.notified_at is None

    mail_server_answers.set()
    await asyncio.wait_for(server.request, timeout=30)
    [row] = await _stored(sessions)
    assert row.notified_at is not None
    # And a slow mail server keeps no database connection from anyone.
    assert in_use_while_sending == [set()]


@pytest.mark.asyncio
async def test_a_flood_fills_the_table_and_not_the_mailbox(
    client: httpx.AsyncClient,
    sessions: Sessions,
    mailbox: _Mailbox,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert parse(notice.PROJECT_PROPOSAL_EMAIL_LIMIT).get_expiry() == 3600
    monkeypatch.setattr(notice, "PROJECT_PROPOSAL_EMAIL_LIMIT", "2 per hour")
    # Without the limit per address, one client stands in for a flood from
    # many. The bound on the emails holds all the same.
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", False)

    with _every_line_logged(caplog, capsys) as lines:
        answers = [await _post(client, _submission()) for _ in range(6)]

    assert [answer.status_code for answer in answers] == [201] * 6
    assert [mail.to_email for mail in mailbox.mails] == [TEAM] * 2
    references = [answer.json()["reference"] for answer in answers]
    mailed = {row.reference: bool(row.notified_at) for row in await _stored(sessions)}
    assert mailed == dict(zip(references, [True] * 2 + [False] * 4, strict=True))
    # Each email that was held back is in the log, by its reference.
    held_back = [line for line in lines if "project_proposal_email_over_bound" in line]
    assert [
        any(reference in line for line in held_back) for reference in references
    ] == [False] * 2 + [True] * 4


@pytest.mark.asyncio
async def test_emails_that_fail_spend_the_hourly_bound_too(
    client: httpx.AsyncClient, mailbox: _Mailbox, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A failed attempt may still have delivered (a timeout after the mail
    server took the message), so a flood must not get more of them."""
    monkeypatch.setattr(notice, "PROJECT_PROPOSAL_EMAIL_LIMIT", "2 per hour")
    mailbox.outcome = False
    for _ in range(4):
        assert (await _post(client, _submission())).status_code == 201
    assert [mail.to_email for mail in mailbox.mails] == [TEAM, TEAM]


async def _unmailed(sessions: Sessions, *ages: timedelta) -> list[str]:
    """Stores one proposal of each age that the team was not mailed."""
    references = [crud.new_reference() for _ in ages]
    async with sessions() as db:
        for reference, age in zip(references, ages, strict=True):
            db.add(
                ProjectProposal(
                    reference=reference,
                    **_stored_fields(),
                    received_at=datetime.now(UTC) - age,
                )
            )
        await db.commit()
    return references


@pytest.mark.asyncio
async def test_what_was_not_mailed_goes_out_together_once_an_hour(
    real_app: FastAPI,
    sessions: Sessions,
    mailbox: _Mailbox,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(notice, "WAITING_PER_EMAIL", 2)
    old, older, oldest, fresh = await _unmailed(
        sessions, *(timedelta(hours=h) for h in (1, 2, 3)), timedelta(seconds=5)
    )

    # A failed send marks nothing, so the next run has them all again.
    mailbox.outcome = False
    with pytest.raises(RuntimeError, match="3 project proposals are still not"):
        await notice.notify_team_of_waiting_proposals()
    mailbox.outcome = True
    assert await notice.notify_team_of_waiting_proposals() == {
        "waiting": 3,
        "mailed": 2,
    }
    mail = mailbox.mails[-1]
    assert (mail.to_email, mail.subject) == (TEAM, "3 project proposals waiting")
    for body in (mail.text_body, mail.html_body):
        assert body.index(oldest) < body.index(older)
        assert old not in body and fresh not in body
        assert body.count(html.escape(_stored_fields()["proposal"])) == 2

    await notice.notify_team_of_waiting_proposals()
    assert mailbox.mails[-1].subject == "1 project proposal waiting"
    assert old in mailbox.mails[-1].text_body
    # Nothing waits any more, so nothing is sent. The one that just came may
    # still be on its way in an email of its own.
    assert await notice.notify_team_of_waiting_proposals() == {
        "waiting": 0,
        "mailed": 0,
    }
    assert len(mailbox.mails) == 3
    unmailed = [r.reference for r in await _stored(sessions) if not r.notified_at]
    assert unmailed == [fresh]


async def _delete_stored(sessions: Sessions, reference: str) -> None:
    """Deletes one proposal on a connection of its own."""
    async with sessions() as db:
        await db.execute(
            delete(ProjectProposal).where(ProjectProposal.reference == reference)
        )
        await db.commit()


@pytest.mark.asyncio
async def test_a_proposal_deleted_while_its_email_goes_out_is_no_failure(
    real_app: FastAPI,
    sessions: Sessions,
    mailbox: _Mailbox,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    [reference] = await _unmailed(sessions, timedelta(0))
    mailbox.while_sending = lambda: _delete_stored(sessions, reference)

    with _every_line_logged(caplog, capsys) as lines:
        await notice.notify_team_of_proposal(reference)

    assert len(mailbox.mails) == 1
    written = "\n".join(lines)
    assert "project_proposal_email_sent" in written
    assert "project_proposal_notice_failed" not in written
    assert await _stored(sessions) == []


@pytest.mark.asyncio
async def test_the_only_waiting_proposal_deleted_during_the_send_fails_no_run(
    real_app: FastAPI, sessions: Sessions, mailbox: _Mailbox
) -> None:
    [reference] = await _unmailed(sessions, timedelta(hours=1))
    mailbox.while_sending = lambda: _delete_stored(sessions, reference)

    assert await notice.notify_team_of_waiting_proposals() == {
        "waiting": 1,
        "mailed": 1,
    }
    assert await _stored(sessions) == []


@pytest.mark.asyncio
async def test_one_waiting_proposal_deleted_during_the_send_leaves_the_others_mailed(
    real_app: FastAPI, sessions: Sessions, mailbox: _Mailbox
) -> None:
    first, deleted, last = await _unmailed(
        sessions, *(timedelta(hours=h) for h in (3, 2, 1))
    )
    mailbox.while_sending = lambda: _delete_stored(sessions, deleted)

    await notice.notify_team_of_waiting_proposals()

    rows = {row.reference: row.notified_at for row in await _stored(sessions)}
    assert set(rows) == {first, last}
    assert None not in rows.values()
    # Neither of them goes out a second time.
    await notice.notify_team_of_waiting_proposals()
    assert len(mailbox.mails) == 1


@pytest.mark.asyncio
async def test_the_waiting_email_escapes_what_visitors_typed(mailbox: _Mailbox) -> None:
    typed = _stored_fields() | {"name": "<b>Co</b>", "proposal": "</pre><script>x()"}
    proposal = ProjectProposal(
        reference="QP-ABC234", **typed, received_at=datetime.now(UTC)
    )
    composer = ProjectProposalNoticeComposer(
        EmailTemplateService(),
        mailbox,  # type: ignore[arg-type]
    )
    assert await composer.send_waiting([proposal], 1) is True
    [mail] = mailbox.mails
    assert "<script" not in mail.html_body and "<b>" not in mail.html_body
    assert typed["proposal"] in mail.text_body


def test_the_scheduler_runs_the_waiting_email_every_hour() -> None:
    from app.core.scheduler import SchedulerService, install_default_tasks

    service = SchedulerService()
    install_default_tasks(service)
    task = service._tasks["project_proposal_notice"]
    assert task.cron == "42 * * * *" and task.run_at_boot


async def _sent_by_smtp(
    proposal: ProjectProposal, monkeypatch: pytest.MonkeyPatch
) -> bytes:
    """The email about ``proposal``, through the real transport and up to the
    message that its SMTP client is handed."""
    handed_over: list[Any] = []

    async def _smtp_send(message: Any, **_connection: Any) -> None:
        handed_over.append(message)

    monkeypatch.setattr(aiosmtplib, "send", _smtp_send)
    monkeypatch.setattr(settings, "USE_SES_API", False)
    monkeypatch.setattr(settings, "SMTP_HOST", "mail.example.com")
    composer = ProjectProposalNoticeComposer(
        EmailTemplateService(), EmailTransportService()
    )
    assert await composer.send(proposal) is True
    [message] = handed_over
    return message.as_bytes()


@pytest.mark.asyncio
async def test_a_long_paragraph_is_mailed_in_lines_that_a_mail_server_takes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A line of an email is at most 998 characters long. A server may refuse
    the whole email for a longer one."""
    paragraph = "A booking page. " * 500
    typed = _stored_fields() | {"proposal": paragraph}
    proposal = ProjectProposal(
        reference="QP-ABC234", **typed, received_at=datetime.now(UTC)
    )

    sent = await _sent_by_smtp(proposal, monkeypatch)

    assert max(len(line) for line in sent.splitlines()) <= 998
    received = email.message_from_bytes(sent, policy=email.policy.default)
    for kind in ("plain", "html"):
        assert paragraph in received.get_body((kind,)).get_content()


@pytest.mark.asyncio
async def test_the_visitor_cannot_write_a_mail_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With a row that the schema's cleaning never saw."""
    injected = "Nadia\r\nBcc: everyone@example.com\r\n\r\nHello"
    proposal = ProjectProposal(
        reference="QP-ABC234",
        name=injected,
        email=injected,
        company=injected,
        proposal=injected,
        received_at=datetime.now(UTC),
    )

    received = email.message_from_bytes(await _sent_by_smtp(proposal, monkeypatch))
    headers = {name: str(value) for name, value in received.items()}
    del headers["Content-Type"]
    assert headers == {
        "MIME-Version": "1.0",
        "Subject": "New project proposal QP-ABC234",
        "From": settings.SMTP_FROM_EMAIL,
        "To": TEAM,
    }


@pytest.mark.asyncio
async def test_without_its_template_no_blank_email_is_sent(
    mailbox: _Mailbox, tmp_path: Path
) -> None:
    proposal = ProjectProposal(
        reference="QP-ABC234", **_stored_fields(), received_at=datetime.now(UTC)
    )
    composer = ProjectProposalNoticeComposer(
        EmailTemplateService(tmp_path),
        mailbox,  # type: ignore[arg-type]
    )
    assert await composer.send(proposal) is False
    assert mailbox.mails == []


def _stored_fields() -> dict[str, Any]:
    body = _submission()
    del body["website"]
    return body


# ---------------------------------------------------------------------------
# Rate limit, headers and logs
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_sixth_proposal_in_an_hour_from_one_address_is_refused(
    real_app: ASGIApp, client: httpx.AsyncClient, sessions: Sessions
) -> None:
    for _ in range(5):
        # A typing mistake costs the visitor nothing.
        assert (await _post(client, _submission(email="?"))).status_code == 422
        assert (await _post(client, _submission())).status_code == 201

    # Naming another address, or a token nobody checks, does not help either.
    disguise = {"X-Forwarded-For": OTHER_PEER, "Authorization": "Bearer made-up"}
    sixth = await _post(client, _submission(), **disguise)

    assert sixth.status_code == 429, sixth.text
    assert sixth.json()["error"] == "RATE_LIMIT_EXCEEDED"
    assert 60 < int(sixth.headers["Retry-After"]) <= 3600
    assert sixth.headers["X-RateLimit-Lane"] == "user:project-proposal-submit"
    assert sixth.headers["X-RateLimit-Key-Kind"] == "peer"
    # Somebody else is still served.
    async with _browser(real_app, OTHER_PEER) as somebody_else:
        seventh = await _post(somebody_else, _submission())
    assert seventh.status_code == 201, seventh.text
    accepted = {row.reference for row in await _stored(sessions)}
    assert len(accepted) == 5 + 1


@pytest.mark.asyncio
async def test_no_answer_may_be_cached(
    real_app: FastAPI, client: httpx.AsyncClient, signed_in: None
) -> None:
    """Every answer that the app itself gives: an unhandled 500 is Starlette's."""
    superuser = {"Authorization": "Bearer superuser"}
    ordinary = {"Authorization": "Bearer ordinary"}
    not_text = {"content": b"\xff", "headers": {"Content-Type": "application/json"}}
    answers = {
        201: await _post(client, _submission()),
        400: await client.post(PATH, **not_text),
        413: await _post(client, "x" * (128 * 1024)),
        422: await _post(client, {}),
        401: await client.get(PATH),
        403: await client.get(PATH, headers=ordinary),
        200: await client.get(PATH, headers=superuser),
        405: await client.delete(PATH),
    }
    for _ in range(4):
        await _post(client, _submission())
    answers[429] = await _post(client, _submission())

    async def _no_database() -> None:
        raise ConnectionRefusedError

    real_app.dependency_overrides[get_async_db] = _no_database
    answers[503] = await _post(client, _submission())

    assert [answer.status_code for answer in answers.values()] == list(answers)
    assert {
        status: answer.headers.get("Cache-Control")
        for status, answer in answers.items()
    } == dict.fromkeys(answers, "no-store")


@contextlib.contextmanager
def _every_line_logged(
    caplog: pytest.LogCaptureFixture, capsys: pytest.CaptureFixture[str]
) -> Iterator[list[str]]:
    """Fills the list, on exit, with every line written in between: structlog
    events with their bound context, stdlib records (all that a module logger
    structlog has cached still reaches), and what was printed."""
    lines: list[str] = []
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    capsys.readouterr()
    with capture_logs(processors=[structlog.contextvars.merge_contextvars]) as events:
        yield lines
    printed = capsys.readouterr()
    lines += [repr(event) for event in events]
    for output in (caplog.text, printed.out, printed.err):
        lines += output.splitlines()


@pytest.mark.asyncio
async def test_nothing_the_visitor_typed_is_logged(
    client: httpx.AsyncClient,
    mailbox: _Mailbox,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    with _every_line_logged(caplog, capsys) as lines:
        await _post(client, _submission())
        mailbox.outcome = False
        await _post(client, _submission())
        # An error's text can quote the message that caused it.
        mailbox.outcome = RuntimeError(f"cannot send {_submission()}")
        await _post(client, _submission())
        await _post(client, _submission(website=f"https://{_TOKEN}.example"))
        await _post(client, _submission(proposal=_TOKEN[:19]))
        await _post(client, _submission(**{_TOKEN: _TOKEN}))

    written = "\n".join(lines)
    assert _TOKEN not in written
    ours = [line for line in lines if "project_proposal_" in line]
    for expected in (
        "project_proposal_received",
        "project_proposal_email_sent",
        "project_proposal_email_not_sent",
        "project_proposal_notice_failed",
        "project_proposal_honeypot_filled",
    ):
        assert any(expected in line for line in ours), expected
    # Nor does any of these lines name the caller. The app's request log does,
    # for this path as for any other, which shows that this capture sees it.
    assert not [line for line in ours if PEER in line]
    assert PEER in written


# ---------------------------------------------------------------------------
# The superusers' list
# ---------------------------------------------------------------------------


@pytest.fixture
def users() -> dict[str, SimpleNamespace]:
    return {
        name: SimpleNamespace(
            id=uuid4(),
            email=f"{name}.{uuid4().hex}@example.com",
            is_active=True,
            is_verified=True,
            is_superuser=name == "superuser",
        )
        for name in ("superuser", "ordinary")
    }


@pytest.fixture
def signed_in(
    users: dict[str, SimpleNamespace], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Makes the bearer tokens ``superuser`` and ``ordinary`` name two users.

    Only the lowest layer is replaced, the verification of the Cognito token,
    so the route's own dependency decides who gets in."""

    async def _resolve(token: str, _session: Any) -> SimpleNamespace:
        if token not in users:
            raise cognito_user.CognitoAuthError("not a test token")
        return users[token]

    monkeypatch.setattr(cognito_user, "verify_cognito_token_and_resolve_user", _resolve)


async def _list(
    client: httpx.AsyncClient, token: str | None = "superuser", **query: Any
) -> httpx.Response:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return await client.get(PATH, params=query, headers=headers)


@pytest.mark.parametrize(
    ("token", "status"), [(None, 401), ("forged", 401), ("ordinary", 403)]
)
@pytest.mark.asyncio
async def test_the_list_is_for_superusers_only(
    client: httpx.AsyncClient, signed_in: None, token: str | None, status: int
) -> None:
    await _post(client, _submission())
    refused = await _list(client, token)

    assert refused.status_code == status, refused.text
    assert _TOKEN not in refused.text
    # The row that was kept from them is there to be read.
    assert _TOKEN in (await _list(client)).text


@pytest.mark.asyncio
async def test_a_superuser_reads_each_proposal_and_whether_it_was_mailed(
    client: httpx.AsyncClient, signed_in: None, mailbox: _Mailbox
) -> None:
    mailed = (await _post(client, _submission())).json()
    mailbox.outcome = False
    unmailed = (await _post(client, _submission(company=None))).json()

    response = await _list(client)

    assert response.status_code == 200, response.text
    newest, older = [i for i in response.json()["items"] if _TOKEN in i["email"]]
    assert (
        newest == {**_stored_fields(), "company": None, "notified_at": None} | unmailed
    )
    notified_at = older.pop("notified_at")
    assert older == _stored_fields() | mailed
    assert datetime.fromisoformat(notified_at) >= datetime.fromisoformat(
        mailed["received_at"]
    )


@pytest.mark.asyncio
async def test_paging_neither_skips_nor_repeats_a_proposal(
    real_app: FastAPI, client: httpx.AsyncClient, sessions: Sessions, signed_in: None
) -> None:
    async def _db_without_index_scans() -> AsyncIterator[AsyncSession]:
        async with sessions() as db:
            # Read off the index, the rows come in the right order even for a
            # query that does not ask for it. So PostgreSQL has to sort them.
            await db.execute(text("SET LOCAL enable_indexscan = off"))
            yield db

    real_app.dependency_overrides[get_async_db] = _db_without_index_scans

    noon = datetime(2026, 12, 1, 12, tzinfo=UTC)
    second = timedelta(seconds=1)
    # Eight were received at the same moment, and pages of two end among them.
    times = [noon - second, *[noon] * 8, noon + second]
    async with sessions() as db:
        rows = [
            ProjectProposal(
                reference=crud.new_reference(), **_stored_fields(), received_at=time
            )
            for time in times
        ]
        db.add_all(rows)
        await db.commit()

    read: list[dict[str, Any]] = []
    query: dict[str, Any] = {"limit": 2}
    while True:
        response = await _list(client, **query)
        assert response.status_code == 200, response.text
        page = response.json()
        assert len(page["items"]) <= 2
        read += [item for item in page["items"] if _TOKEN in item["email"]]
        if page["next_before"] is None:
            break
        query["before"] = page["next_before"]

    assert sorted(item["reference"] for item in read) == sorted(
        row.reference for row in rows
    )
    assert [datetime.fromisoformat(item["received_at"]) for item in read] == sorted(
        times, reverse=True
    )


@pytest.mark.parametrize(
    "query",
    [
        {"limit": 0},
        {"limit": 201},
        {"before": "2026-12-01T12:00:00Z"},
        {"before": "QP-AAAAAA"},
        {"offset": 50},
    ],
)
@pytest.mark.asyncio
async def test_a_question_the_list_cannot_answer_is_refused(
    client: httpx.AsyncClient, signed_in: None, query: dict[str, Any]
) -> None:
    """Never answered with the first page, which would read as "that is all"."""
    response = await _list(client, **query)
    assert response.status_code == 422, response.text


# ---------------------------------------------------------------------------
# Deleting a proposal because its sender asked
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def superuser(
    sessions: Sessions, users: dict[str, SimpleNamespace], signed_in: None
) -> AsyncIterator[SimpleNamespace]:
    """The signed-in superuser, with the stored account that an audit row names."""
    account = users["superuser"]
    async with sessions() as db:
        db.add(User(id=account.id, email=account.email, username=account.email))
        await db.commit()
    yield account
    async with sessions() as db:
        await db.execute(delete(AuditLog).where(AuditLog.user_id == account.id))
        await db.execute(delete(User).where(User.id == account.id))
        await db.commit()


async def _delete(
    client: httpx.AsyncClient, reference: str, token: str | None = "superuser"
) -> httpx.Response:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    response = await client.delete(f"{PATH}/{reference}", headers=headers)
    assert response.headers.get("Cache-Control") == "no-store", response.text
    return response


async def _audited(
    sessions: Sessions, account: SimpleNamespace
) -> list[dict[str, Any]]:
    """Every column of the audit rows that name ``account``."""
    async with sessions() as db:
        rows = await db.execute(
            select(AuditLog.__table__).where(AuditLog.user_id == account.id)
        )
        return [dict(row) for row in rows.mappings()]


@pytest.mark.asyncio
async def test_a_superuser_deletes_one_proposal_and_no_other(
    client: httpx.AsyncClient, sessions: Sessions, superuser: SimpleNamespace
) -> None:
    asked_for = (await _post(client, _submission())).json()["reference"]
    other = (await _post(client, _submission())).json()["reference"]

    response = await _delete(client, asked_for)

    assert (response.status_code, response.content) == (204, b"")
    assert [row.reference for row in await _stored(sessions)] == [other]


@pytest.mark.asyncio
async def test_a_reference_that_names_nothing_is_not_reported_as_deleted(
    client: httpx.AsyncClient, sessions: Sessions, superuser: SimpleNamespace
) -> None:
    deleted, kept = await _unmailed(sessions, timedelta(0), timedelta(0))
    assert (await _delete(client, deleted)).status_code == 204

    for reference in (deleted, crud.new_reference()):
        response = await _delete(client, reference)
        assert response.status_code == 404, response.text
        refusal = response.json()["refusal"]
        assert refusal["discriminator"] == "unknown_reference"

    assert [row.reference for row in await _stored(sessions)] == [kept]
    # Only the deletion that happened is on record.
    [audited] = await _audited(sessions, superuser)
    assert audited["resource_id"] == deleted


@pytest.mark.parametrize(
    "reference", ["qp-abc234", "QP-ABC2345", "QP-ABC23O", "QP-ABC230"]
)
@pytest.mark.asyncio
async def test_a_malformed_reference_is_refused(
    client: httpx.AsyncClient, signed_in: None, reference: str
) -> None:
    response = await _delete(client, reference)
    assert response.status_code == 422, response.text


@pytest.mark.parametrize(
    ("token", "status"), [(None, 401), ("forged", 401), ("ordinary", 403)]
)
@pytest.mark.asyncio
async def test_only_a_superuser_deletes(
    client: httpx.AsyncClient,
    sessions: Sessions,
    signed_in: None,
    token: str | None,
    status: int,
) -> None:
    [reference] = await _unmailed(sessions, timedelta(0))

    response = await _delete(client, reference, token)

    assert response.status_code == status, response.text
    assert [row.reference for row in await _stored(sessions)] == [reference]


@pytest.mark.asyncio
async def test_no_store_covers_what_is_below_the_path_and_not_what_is_beside_it(
    client: httpx.AsyncClient,
) -> None:
    below = await client.get(f"{PATH}/QP-ABC234")
    beside = await client.get(f"{PATH}-x")
    assert (below.status_code, beside.status_code) == (405, 404)
    assert below.headers.get("Cache-Control") == "no-store"
    assert "Cache-Control" not in beside.headers


@pytest.mark.asyncio
async def test_the_log_of_a_deletion_holds_its_reference_and_no_person(
    client: httpx.AsyncClient,
    sessions: Sessions,
    superuser: SimpleNamespace,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    [reference] = await _unmailed(sessions, timedelta(0))

    with _every_line_logged(caplog, capsys) as lines:
        assert (await _delete(client, reference)).status_code == 204

    ours = [line for line in lines if "project_proposal_deleted" in line]
    # The field itself: the bound request path holds the reference as well.
    assert ours and all(f"'reference': '{reference}'" in line for line in ours)
    for person in (PEER, superuser.email, str(superuser.id)):
        assert not [line for line in ours if person in line]
    assert _TOKEN not in "\n".join(lines)


@pytest.mark.asyncio
async def test_the_audit_log_says_who_deleted_which_proposal(
    client: httpx.AsyncClient, sessions: Sessions, superuser: SimpleNamespace
) -> None:
    [reference] = await _unmailed(sessions, timedelta(0))
    await _delete(client, reference)

    [audited] = await _audited(sessions, superuser)
    assert audited["action"] == "delete_project_proposal"
    assert audited["resource_type"] == "project_proposal"
    assert audited["resource_id"] == reference
    assert _TOKEN not in repr(audited)


@pytest.mark.asyncio
async def test_a_deletion_that_cannot_be_audited_does_not_happen(
    client: httpx.AsyncClient,
    sessions: Sessions,
    superuser: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _fail(**_event: Any) -> None:
        raise RuntimeError("no audit row")

    monkeypatch.setattr(audit_logger, "log_audit_event", _fail)
    [reference] = await _unmailed(sessions, timedelta(0))

    with pytest.raises(RuntimeError, match="no audit row"):
        await _delete(client, reference)

    assert [row.reference for row in await _stored(sessions)] == [reference]


@pytest.mark.asyncio
async def test_a_proposal_deleted_before_its_email_starts_is_not_mailed(
    client: httpx.AsyncClient,
    sessions: Sessions,
    superuser: SimpleNamespace,
    mailbox: _Mailbox,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    [reference] = await _unmailed(sessions, timedelta(0))
    await _delete(client, reference)

    with _every_line_logged(caplog, capsys) as lines:
        await notice.notify_team_of_proposal(reference)

    assert mailbox.mails == []
    [line] = [line for line in lines if reference in line]
    assert "project_proposal_gone_before_email" in line
    assert "'log_level': 'info'" in line
