"""No log line around an email send holds the recipient, the subject or an
exception's text.

Each sender runs with the real ``EmailTransportService`` over a fake SES client
and a fake SMTP send, on every path the transport has. Every value planted in a
send is searched for in every captured log line, so a new field that carries one
fails here whatever it is called.
"""

import ast
import importlib.util
from collections.abc import Awaitable, Callable, Iterator, MutableMapping
from pathlib import Path
from types import SimpleNamespace
from typing import Any, get_args
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import aiosmtplib
import pytest
from botocore.exceptions import ClientError, ConnectTimeoutError
from structlog.testing import capture_logs

import app
from app.services.collaboration.sharing_service import SharingService
from app.services.email import email_transport_service
from app.services.email.email_composers import (
    BetaWelcomeEmailComposer,
    FeedbackEmailComposer,
    MemberAddedNoticeComposer,
)
from app.services.email.email_template_service import EmailTemplateService
from app.services.email.email_transport_service import EmailKind, EmailTransportService
from app.services.notifications.email import NotificationEmailService

RECIPIENT = "planted.recipient@example.com"
OTHER_ADDRESS = "planted.other@example.com"
NAME = "PlantedName"
TITLE = "PlantedTitle"
BODY = "PlantedBody"
PLANTED = ("planted", TITLE.lower())
RECORD_ID = UUID("11111111-1111-4111-8111-111111111111")

Logs = list[MutableMapping[str, Any]]
Sender = Callable[[EmailTransportService], Awaitable[bool]]

HAS_CLOUD_CONTROL = importlib.util.find_spec("qontinui_cloud_control") is not None
needs_cloud_control = pytest.mark.skipif(
    not HAS_CLOUD_CONTROL, reason="qontinui_cloud_control is not installed"
)


# --- The transport's paths ---------------------------------------------------


def _ses_refusal() -> ClientError:
    return ClientError(
        {
            "Error": {
                "Code": "MessageRejected",
                "Message": f"Email address is not verified: {RECIPIENT}",
            }
        },
        "SendEmail",
    )


def _smtp_refusal() -> aiosmtplib.SMTPRecipientsRefused:
    return aiosmtplib.SMTPRecipientsRefused(
        [aiosmtplib.SMTPRecipientRefused(550, f"no mailbox {RECIPIENT}", RECIPIENT)]
    )


class _Wire:
    """The two network calls the transport makes, and the settings it reads."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.ses = MagicMock()
        self.ses.send_email.return_value = {"MessageId": "ses-id-1"}
        self.smtp = AsyncMock(return_value=({}, "Ok 0100018f-smtp-000000"))
        self.settings = SimpleNamespace(
            USE_SES_API=True,
            AWS_REGION="eu-central-1",
            SMTP_HOST="smtp.example.com",
            SMTP_PORT=587,
            SMTP_TLS=True,
            SMTP_USER="",
            SMTP_PASSWORD="",
            SMTP_FROM_EMAIL="no-reply@example.com",
        )
        monkeypatch.setattr(email_transport_service, "settings", self.settings)
        monkeypatch.setattr(
            email_transport_service.boto3, "client", lambda *a, **k: self.ses
        )
        monkeypatch.setattr(email_transport_service.aiosmtplib, "send", self.smtp)

    def ses_succeeds(self) -> None:
        pass

    def ses_fails_smtp_succeeds(self) -> None:
        self.ses.send_email.side_effect = _ses_refusal()

    def both_fail(self) -> None:
        self.ses.send_email.side_effect = _ses_refusal()
        self.smtp.side_effect = _smtp_refusal()

    def no_transport(self) -> None:
        self.settings.USE_SES_API = False
        self.settings.SMTP_HOST = ""


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> _Wire:
    return _Wire(monkeypatch)


def _assert_clean(logs: Logs) -> None:
    assert logs, "nothing was logged, so nothing was checked"
    for line in logs:
        text = repr(line).lower()
        for value in PLANTED:
            assert value not in text, line


def _line(logs: Logs, event: str) -> MutableMapping[str, Any]:
    (line,) = [entry for entry in logs if entry["event"] == event]
    return line


# --- Every sender ------------------------------------------------------------


async def _send_plain(transport: EmailTransportService) -> bool:
    return await transport.send_email(
        RECIPIENT, TITLE, BODY, f"<p>{BODY}</p>", email_kind="feedback"
    )


async def _send_beta_welcome(transport: EmailTransportService) -> bool:
    user = SimpleNamespace(id=RECORD_ID, email=RECIPIENT, username=NAME, full_name=NAME)
    composer = BetaWelcomeEmailComposer(_templates(), transport)
    return await composer.send(user, "planted-password")  # type: ignore[arg-type]


async def _send_member_added(transport: EmailTransportService) -> bool:
    composer = MemberAddedNoticeComposer(EmailTemplateService(), transport)
    return await composer.send(email=RECIPIENT, role="operator", tenant_name=NAME)


async def _send_feedback(transport: EmailTransportService) -> bool:
    composer = FeedbackEmailComposer(_templates(), transport)
    return await composer.send(NAME, RECIPIENT, BODY)


def _templates() -> MagicMock:
    templates = MagicMock()
    templates.template_exists.return_value = True
    templates.render_template.return_value = f"<p>{BODY}</p>"
    templates.render_text_template.return_value = BODY
    return templates


async def _send_notification(transport: EmailTransportService) -> bool:
    service = NotificationEmailService()
    service.email_transport = transport
    service.email_templates = _templates()
    user = SimpleNamespace(id=RECORD_ID, email=RECIPIENT, full_name=NAME, username=NAME)
    db = MagicMock()
    db.execute = AsyncMock(
        return_value=MagicMock(scalar_one_or_none=MagicMock(return_value=user))
    )
    notification = SimpleNamespace(
        id=RECORD_ID,
        user_id=RECORD_ID,
        actor_id=None,
        project_id=None,
        title=TITLE,
        message=BODY,
        notification_metadata=None,
    )
    return await service.send_notification_email(
        db,
        notification,  # type: ignore[arg-type]
        SimpleNamespace(value="share"),  # type: ignore[arg-type]
    )


def _sharing(transport: EmailTransportService) -> SharingService:
    service = SharingService()
    service.email_transport = transport
    service.email_templates = _templates()
    return service


async def _send_invitation(transport: EmailTransportService) -> bool:
    invitation = SimpleNamespace(
        id=RECORD_ID,
        email=RECIPIENT,
        token="planted-token",
        role="member",
        expires_at=MagicMock(),
    )
    organization = SimpleNamespace(id=RECORD_ID, name=NAME)
    return await _sharing(transport).send_invitation_email(
        invitation,  # type: ignore[arg-type]
        organization,  # type: ignore[arg-type]
    )


async def _send_project_share(transport: EmailTransportService) -> bool:
    return await _sharing(transport).send_project_share_email(
        to_email=RECIPIENT,
        to_name=NAME,
        project_id=RECORD_ID,
        project_name=NAME,
        shared_by_name=NAME,
        permission_level="view",
    )


def _admin_service(transport: EmailTransportService) -> Any:
    from qontinui_cloud_control.services.admin_notification_service import (
        AdminNotificationService,
    )

    service = AdminNotificationService()
    service.email_transport = transport
    service.email_templates = _templates()
    service.get_settings = AsyncMock(return_value=_admin_settings())
    return service


def _admin_settings() -> SimpleNamespace:
    return SimpleNamespace(
        id=RECORD_ID,
        notification_email=RECIPIENT,
        notifications_enabled=True,
        notify_on_user_signup=True,
        notify_on_project_created=True,
    )


async def _send_admin_signup(transport: EmailTransportService) -> bool:
    sent: bool = await _admin_service(transport).notify_user_signup(
        db=MagicMock(), user_email=OTHER_ADDRESS, username=NAME, user_id=RECORD_ID
    )
    return sent


async def _send_admin_project(transport: EmailTransportService) -> bool:
    sent: bool = await _admin_service(transport).notify_project_created(
        db=MagicMock(),
        project_name=NAME,
        project_id=RECORD_ID,
        owner_email=OTHER_ADDRESS,
        owner_username=NAME,
        owner_id=RECORD_ID,
    )
    return sent


async def _send_admin_test(transport: EmailTransportService) -> bool:
    from fastapi import HTTPException
    from qontinui_cloud_control.routes.admin import notifications

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(
            notifications.admin_notification_service,
            "get_or_create_settings",
            AsyncMock(return_value=_admin_settings()),
        )
        # The route builds its own transport from the class it imports.
        patch.setattr(
            email_transport_service, "EmailTransportService", lambda: transport
        )
        admin = SimpleNamespace(id=RECORD_ID, email=OTHER_ADDRESS, username=NAME)
        try:
            await notifications.send_test_notification(
                db=MagicMock(),
                current_user=admin,  # type: ignore[arg-type]
            )
        except HTTPException:
            return False
    return True


#: ``(email_kind, sender)``. ``_send_plain`` is the transport on its own.
SENDERS = [
    pytest.param("feedback", _send_plain, id="transport"),
    pytest.param("beta_welcome", _send_beta_welcome, id="beta_welcome"),
    pytest.param("member_added", _send_member_added, id="member_added"),
    pytest.param("feedback", _send_feedback, id="feedback"),
    pytest.param("notification", _send_notification, id="notification"),
    pytest.param("organization_invitation", _send_invitation, id="invitation"),
    pytest.param("project_share", _send_project_share, id="project_share"),
    pytest.param(
        "admin_user_signup",
        _send_admin_signup,
        id="admin_user_signup",
        marks=needs_cloud_control,
    ),
    pytest.param(
        "admin_project_created",
        _send_admin_project,
        id="admin_project_created",
        marks=needs_cloud_control,
    ),
    pytest.param(
        "admin_test", _send_admin_test, id="admin_test", marks=needs_cloud_control
    ),
]

#: ``(path, whether the send succeeds, the transport events it logs)``
PATHS = [
    pytest.param(
        _Wire.ses_succeeds,
        True,
        ["ses_api_send_start", "ses_api_send_success"],
        id="ses",
    ),
    pytest.param(
        _Wire.ses_fails_smtp_succeeds,
        True,
        [
            "ses_api_send_start",
            "ses_api_send_failed",
            "ses_api_failed_trying_smtp",
            "smtp_send_start",
            "smtp_send_success",
        ],
        id="ses-fails-smtp-succeeds",
    ),
    pytest.param(
        _Wire.both_fail,
        False,
        [
            "ses_api_send_start",
            "ses_api_send_failed",
            "ses_api_failed_trying_smtp",
            "smtp_send_start",
            "smtp_send_failed",
        ],
        id="both-fail",
    ),
    pytest.param(
        _Wire.no_transport,
        False,
        ["no_email_transport_configured", "would_send_email"],
        id="no-transport",
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("kind", "send"), SENDERS)
@pytest.mark.parametrize(("path", "succeeds", "events"), PATHS)
async def test_a_send_logs_its_kind_and_nothing_personal(
    wire: _Wire,
    path: Callable[[_Wire], None],
    succeeds: bool,
    events: list[str],
    kind: str,
    send: Sender,
) -> None:
    path(wire)
    transport = EmailTransportService()

    with capture_logs() as logs:
        assert await send(transport) is succeeds

    _assert_clean(logs)
    transport_lines = [line for line in logs if line["event"] in events]
    assert [line["event"] for line in transport_lines] == events
    assert {line["email_kind"] for line in transport_lines} == {kind}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("send", "event", "ids"),
    [
        pytest.param(
            _send_notification,
            "send_notification_email_failed",
            {"notification_id"},
            id="notification",
        ),
        pytest.param(
            _send_invitation,
            "invitation_email_error",
            {"invitation_id", "organization_id"},
            id="invitation",
        ),
        pytest.param(
            _send_project_share,
            "project_share_email_error",
            {"project_id"},
            id="project_share",
        ),
        pytest.param(
            _send_admin_signup,
            "admin_user_signup_notification_error",
            {"user_id"},
            id="admin_user_signup",
            marks=needs_cloud_control,
        ),
        pytest.param(
            _send_admin_project,
            "admin_project_created_notification_error",
            {"project_id"},
            id="admin_project_created",
            marks=needs_cloud_control,
        ),
    ],
)
async def test_a_send_that_raises_logs_ids_and_the_error_type(
    send: Sender, event: str, ids: set[str]
) -> None:
    transport = MagicMock()
    transport.send_email = AsyncMock(side_effect=RuntimeError(f"no {RECIPIENT}"))

    with capture_logs() as logs:
        assert await send(transport) is False

    _assert_clean(logs)
    line = _line(logs, event)
    assert line["error_type"] == "RuntimeError"
    assert {str(line[name]) for name in ids} == {str(RECORD_ID)}


# --- What a failure still says -----------------------------------------------


@pytest.mark.asyncio
async def test_failure_lines_carry_the_provider_code(wire: _Wire) -> None:
    wire.both_fail()
    transport = EmailTransportService()

    with capture_logs() as logs:
        await _send_plain(transport)

    assert _line(logs, "ses_api_send_failed")["error_code"] == "MessageRejected"
    assert _line(logs, "ses_api_failed_trying_smtp")["error_code"] == "MessageRejected"
    assert _line(logs, "smtp_send_failed")["error_code"] == [550]


@pytest.mark.asyncio
async def test_smtp_refusal_and_connection_failure_codes(wire: _Wire) -> None:
    wire.ses.send_email.side_effect = ConnectTimeoutError(endpoint_url="https://ses")
    wire.smtp.side_effect = aiosmtplib.SMTPAuthenticationError(535, "bad login")
    transport = EmailTransportService()

    with capture_logs() as logs:
        await _send_plain(transport)

    ses = _line(logs, "ses_api_send_failed")
    assert (ses["error_type"], ses["error_code"]) == ("ConnectTimeoutError", None)
    smtp = _line(logs, "smtp_send_failed")
    assert (smtp["error_type"], smtp["error_code"]) == ("SMTPAuthenticationError", 535)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reply", "message_id"),
    [
        ("Ok 0100018f-abcd-000000", "0100018f-abcd-000000"),
        ("2.0.0 Ok: queued as 4XyZ12AbCd", "4XyZ12AbCd"),
        ("OK", None),
        ("Ok accepted", None),
        (f"Ok {RECIPIENT}", None),
        (f"2.0.0 Ok: queued as 4XyZ12AbCd for {RECIPIENT}", None),
    ],
)
async def test_smtp_success_logs_only_a_recognised_message_id(
    wire: _Wire, reply: str, message_id: str | None
) -> None:
    wire.settings.USE_SES_API = False
    wire.smtp.return_value = (
        {RECIPIENT: aiosmtplib.SMTPResponse(450, f"later {RECIPIENT}")},
        reply,
    )

    with capture_logs() as logs:
        assert await _send_plain(EmailTransportService()) is True

    _assert_clean(logs)
    assert _line(logs, "smtp_send_success")["message_id"] == message_id


# --- Every call site ---------------------------------------------------------


def _send_email_calls(package: Path) -> Iterator[tuple[str, ast.Call]]:
    for source in sorted(package.rglob("*.py")):
        for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "send_email"
                # `self.ses_client.send_email` is boto3's, handed to a thread.
                and not ast.unparse(node.func.value).endswith("ses_client")
            ):
                yield f"{source.relative_to(package)}:{node.lineno}", node


def _literal_kinds(package: Path) -> list[str]:
    kinds = []
    for where, call in _send_email_calls(package):
        values = [kw.value for kw in call.keywords if kw.arg == "email_kind"]
        assert len(values) == 1, f"{where} passes no email_kind"
        assert isinstance(values[0], ast.Constant), f"{where}: not a literal"
        kinds.append(str(values[0].value))
    return sorted(kinds)


WEB_KINDS = [
    "beta_welcome",
    "feedback",
    "member_added",
    "notification",
    "organization_invitation",
    "project_share",
]
CLOUD_CONTROL_KINDS = ["admin_project_created", "admin_test", "admin_user_signup"]


def test_every_web_call_site_names_its_kind() -> None:
    assert _literal_kinds(Path(app.__path__[0])) == WEB_KINDS


@needs_cloud_control
def test_every_cloud_control_call_site_names_its_kind() -> None:
    import qontinui_cloud_control

    package = Path(qontinui_cloud_control.__path__[0])
    assert _literal_kinds(package) == CLOUD_CONTROL_KINDS


def test_the_type_lists_exactly_the_kinds_in_use() -> None:
    assert sorted(get_args(EmailKind)) == sorted(WEB_KINDS + CLOUD_CONTROL_KINDS)
