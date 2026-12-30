"""Every email template a sender names exists, and the sharing emails use theirs.

``EmailTemplateService.render_template`` swallows ``TemplateNotFound`` and
returns a stub body reading "Notification". A sender naming a template that was
never written therefore delivers a blank email and reports success. The
organisation-invitation and project-share senders did exactly that from the day
they were added, because nothing compared the names in the code with the files
on disk. The first class here is that comparison; the rest drive the two
senders over the REAL template service, with only the transport stubbed.
"""

import ast
import html
from collections import defaultdict
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest
import yaml

from app.core.config import settings
from app.services.collaboration.sharing_service import SharingService

BACKEND_DIR = Path(__file__).resolve().parents[2]
APP_DIR = BACKEND_DIR / "app"
TEMPLATE_DIR = BACKEND_DIR / "templates" / "emails"

#: Method name -> the template halves a call to it needs on disk.
TEMPLATE_METHODS = {
    "render_template": {".html"},
    "render_text_template": {".html", ".txt"},
    "template_exists": {".html", ".txt"},
}

#: Names the walk must find. Fewer means the walk is broken, not that the
#: templates are fine.
KNOWN_TEMPLATES = {
    "beta_welcome",
    "member_added",
    "notification",
    "organization_invitation",
    "project_shared",
}

FALLBACK_MARKER = "<h2>Notification</h2>"


def _templates_named_in_code() -> dict[str, set[str]]:
    """Template name -> the file suffixes the code under ``app/`` needs."""
    needed: dict[str, set[str]] = defaultdict(set)
    for path in APP_DIR.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in TEMPLATE_METHODS
                and node.args
                and isinstance(node.args[0], ast.Constant)
                and isinstance(node.args[0].value, str)
            ):
                needed[node.args[0].value] |= TEMPLATE_METHODS[node.func.attr]
    return needed


class TestEveryNamedTemplateExists:
    def test_every_template_named_in_code_is_on_disk(self):
        needed = _templates_named_in_code()

        unseen = KNOWN_TEMPLATES - needed.keys()
        assert not unseen, f"the walk is broken: it did not find {sorted(unseen)}"

        missing = sorted(
            f"{name}{suffix}"
            for name, suffixes in needed.items()
            for suffix in suffixes
            if not (TEMPLATE_DIR / f"{name}{suffix}").is_file()
        )
        assert not missing, f"named in backend/app but not in {TEMPLATE_DIR}: {missing}"


def _service(sent: bool = True) -> tuple[SharingService, AsyncMock]:
    service = SharingService()
    send_email = AsyncMock(return_value=sent)
    service.email_transport = MagicMock(send_email=send_email)
    return service, send_email


async def _send_invitation(service: SharingService, name: str = "Acme Ops") -> bool:
    invitation: Any = SimpleNamespace(
        id="invitation-1",
        email="invitee@example.com",
        token="tok-123",
        role="member",
        expires_at=datetime(2030, 3, 9, tzinfo=UTC),
    )
    organization: Any = SimpleNamespace(
        id="org-1", name=name, description="DESCRIPTION-MUST-NOT-APPEAR"
    )
    return await service.send_invitation_email(invitation, organization)


PROJECT_ID = UUID("7d9f3f5e-2b60-4c55-9a51-0d1a8f1f3c11")


async def _send_share(
    service: SharingService,
    name: str = "Checkout Flow",
    to_name: str = "robin",
    shared_by_name: str = "sam",
) -> bool:
    return await service.send_project_share_email(
        to_email="recipient@example.com",
        to_name=to_name,
        project_id=PROJECT_ID,
        project_name=name,
        shared_by_name=shared_by_name,
        permission_level="edit",
    )


Sender = Callable[..., Awaitable[bool]]

both_senders = pytest.mark.parametrize(
    "send", [_send_invitation, _send_share], ids=["invitation", "share"]
)


class TestEachSenderSendsItsContent:
    @pytest.mark.asyncio
    async def test_the_invitation_carries_name_link_role_and_expiry(self):
        service, send_email = _service()

        assert await _send_invitation(service) is True

        kwargs = send_email.await_args.kwargs
        url = f"{settings.FRONTEND_URL}/invitations/accept?token=tok-123"
        assert kwargs["to_email"] == "invitee@example.com"
        assert (
            kwargs["subject"]
            == "You've been invited to join an organization on Qontinui"
        )
        for part in (html.unescape(kwargs["html_body"]), kwargs["text_body"]):
            for expected in (url, "Acme Ops", "member", "March 09, 2030"):
                assert expected in part
            assert "DESCRIPTION-MUST-NOT-APPEAR" not in part
        assert f'href="{url}"' in html.unescape(kwargs["html_body"])
        assert FALLBACK_MARKER not in kwargs["html_body"]

    @pytest.mark.asyncio
    async def test_the_share_carries_names_permission_and_a_live_link(self):
        service, send_email = _service()

        assert await _send_share(service) is True

        kwargs = send_email.await_args.kwargs
        url = f"{settings.FRONTEND_URL}/tools/visual-automation?project={PROJECT_ID}"
        assert kwargs["to_email"] == "recipient@example.com"
        assert kwargs["subject"] == "A project has been shared with you on Qontinui"
        for part in (kwargs["html_body"], kwargs["text_body"]):
            for expected in (url, "Checkout Flow", "robin", "sam", "edit"):
                assert expected in part
        assert f'href="{url}"' in kwargs["html_body"]
        assert FALLBACK_MARKER not in kwargs["html_body"]

    def test_the_page_the_share_links_to_exists(self):
        page = "frontend/src/app/(app)/tools/visual-automation/page.tsx"
        assert (BACKEND_DIR.parent / page).is_file()

        # Moving the page touches nothing under backend/, so backend CI has to
        # name it or this test would not run on the change that breaks the link.
        workflow = yaml.safe_load(
            (BACKEND_DIR.parent / ".github/workflows/backend-ci.yml").read_text("utf-8")
        )
        # YAML 1.1 reads the bare key ``on`` as the boolean True.
        for trigger in ("pull_request", "push"):
            assert page in workflow[True][trigger]["paths"]

    @both_senders
    @pytest.mark.asyncio
    async def test_a_failed_send_is_reported_as_false(self, send: Sender):
        service, send_email = _service(sent=False)

        assert await send(service) is False
        send_email.assert_awaited_once()


class TestNamesAreUserControlled:
    """Any user can choose these names, and the email is genuinely ours."""

    HOSTILE = "\u202e" + "URGENT your password has expired, click here now please"

    @both_senders
    @pytest.mark.asyncio
    async def test_a_hostile_name_is_cleaned_and_stays_out_of_the_subject(
        self, send: Sender
    ):
        service, send_email = _service()

        await send(service, name=self.HOSTILE)

        kwargs = send_email.await_args.kwargs
        for part in (kwargs["html_body"], kwargs["text_body"]):
            assert "URGENT your password" in part
            assert "\u202e" not in part
            assert "now please" not in part
        assert "URGENT" not in kwargs["subject"]
        assert "\u202e" not in kwargs["subject"]

    @pytest.mark.asyncio
    async def test_the_greeting_keeps_the_recipients_dotted_username(self):
        service, send_email = _service()

        await _send_share(service, to_name="john.smith")

        kwargs = send_email.await_args.kwargs
        for part in (kwargs["html_body"], kwargs["text_body"]):
            assert "Hi john.smith," in part

    @pytest.mark.parametrize("field", ["to_name", "shared_by_name"])
    @pytest.mark.asyncio
    async def test_person_names_are_cleaned_too(self, field: str):
        service, send_email = _service()

        await _send_share(service, **{field: self.HOSTILE})

        kwargs = send_email.await_args.kwargs
        for part in (kwargs["html_body"], kwargs["text_body"]):
            assert "URGENT your password" in part
            assert "\u202e" not in part
            assert "now please" not in part
        assert "URGENT" not in kwargs["subject"]

    @pytest.mark.asyncio
    async def test_blank_names_fall_back_to_plain_words(self):
        service, send_email = _service()

        await _send_invitation(service, name="\u200b ")
        assert "an organization" in send_email.await_args.kwargs["text_body"]

        await _send_share(service, name=" ", to_name="", shared_by_name="\u202e")
        text_body = send_email.await_args.kwargs["text_body"]
        for fallback in ("a project", "Hi there", "Someone"):
            assert fallback in text_body

    @both_senders
    @pytest.mark.asyncio
    async def test_markup_in_a_name_is_escaped_in_the_html(self, send: Sender):
        service, send_email = _service()

        await send(service, name="<script>x</script>")

        html_body = send_email.await_args.kwargs["html_body"]
        assert "&lt;script&gt;" in html_body
        assert "<script>" not in html_body


class TestABlankEmailIsNeverSent:
    @both_senders
    @pytest.mark.asyncio
    async def test_a_missing_template_is_refused(self, send: Sender):
        service, send_email = _service()

        with patch.object(
            service.email_templates, "template_exists", return_value=False
        ):
            assert await send(service) is False

        send_email.assert_not_awaited()

    @both_senders
    @pytest.mark.parametrize("renderer", ["render_template", "render_text_template"])
    @pytest.mark.asyncio
    async def test_an_empty_render_is_refused(self, send: Sender, renderer: str):
        service, send_email = _service()

        with patch.object(service.email_templates, renderer, return_value=" \n "):
            assert await send(service) is False

        send_email.assert_not_awaited()
