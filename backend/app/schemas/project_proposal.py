"""Request and response shapes of the public sign-up page's project proposals.

The routes are ``app/api/v1/endpoints/project_proposals.py``. Everything in
:class:`ProjectProposalCreate` is typed by a visitor nobody knows, so it is
cleaned before it is measured: the bounds below hold for what is stored.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any
from uuid import UUID

from pydantic import ConfigDict, EmailStr, Field, field_validator, model_validator

from app.schemas.base import BaseORMSchema, BaseSchema, IsoDatetime

#: ZERO WIDTH NON-JOINER and ZERO WIDTH JOINER. They print nothing themselves,
#: but Persian and Indic words are misspelled without them, and an emoji made
#: of several falls apart.
_JOINERS = "\u200c\u200d"

#: Something for a joiner to join: neither whitespace nor another joiner.
_JOINABLE = re.compile(rf"[^\s{_JOINERS}]")


def _printable(text: str, *, keep: str) -> str:
    """``text`` without control characters, format characters and lone
    surrogates, except those in ``keep``. Empty when only joiners and
    whitespace are left, because a reader would see nothing.

    PostgreSQL cannot store a NUL. A right-to-left override makes a line read
    as something else, and a zero-width space hides text from the person
    reading it. Half a surrogate pair cannot be encoded.
    """
    kept = "".join(
        ch
        for ch in text
        if ch in keep or unicodedata.category(ch) not in ("Cc", "Cf", "Cs")
    )
    return kept if _JOINABLE.search(kept) else ""


def _one_line(text: str) -> str:
    """``text`` as one trimmed line with single spaces."""
    # Line breaks and tabs turn into spaces first, so that dropping the other
    # controls never glues two words together.
    spaced = re.sub(r"\s", " ", text)
    return " ".join(_printable(spaced, keep=_JOINERS).split())


def _paragraphs(text: str) -> str:
    """``text`` trimmed, with every kind of line break as one newline."""
    return _printable("\n".join(text.splitlines()), keep="\n\t" + _JOINERS).strip()


class ProjectProposalCreate(BaseSchema):
    """What the sign-up page sends. A key it does not name is refused."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    email: EmailStr = Field(max_length=254)
    company: str | None = Field(default=None, max_length=160)
    proposal: str = Field(min_length=20, max_length=8000)
    #: The honeypot: a hidden field that people never see and form-filling
    #: programs fill in. See ``submit_project_proposal``.
    website: str = ""
    #: The page's random id for one submission. Sent again with the same id,
    #: after an answer that got lost, a proposal is stored and mailed once.
    submission_id: UUID | None = None

    @model_validator(mode="before")
    @classmethod
    def _few_keys(cls, data: Any) -> Any:
        # Refused with one error. Each unknown key is an error of its own
        # otherwise, and a body under the size cap has room for 17,000. The
        # rate limit does not stop that: it counts valid bodies only.
        if isinstance(data, dict) and len(data) > 2 * len(cls.model_fields):
            raise ValueError("too many keys")
        return data

    @field_validator("name", "company", mode="before")
    @classmethod
    def _clean_line(cls, value: Any) -> Any:
        return _one_line(value) if isinstance(value, str) else value

    @field_validator("proposal", mode="before")
    @classmethod
    def _clean_paragraphs(cls, value: Any) -> Any:
        return _paragraphs(value) if isinstance(value, str) else value

    @field_validator("company")
    @classmethod
    def _blank_company_is_none(cls, value: str | None) -> str | None:
        return value or None


class ProjectProposalReceipt(BaseORMSchema):
    """What the visitor is told: the code to quote and when it arrived."""

    reference: str
    received_at: IsoDatetime


class ProjectProposalRow(BaseORMSchema):
    """One stored proposal, as a superuser reads it."""

    reference: str
    name: str
    # A plain ``str``: the write path has validated it, and a read must not
    # fail on a stored address that a later validator version refuses.
    email: str
    company: str | None
    proposal: str
    received_at: IsoDatetime
    notified_at: IsoDatetime | None = Field(
        description="When the team's email went out; null when it did not."
    )


class ProjectProposalPage(BaseSchema):
    """One page of stored proposals, newest first."""

    items: list[ProjectProposalRow]
    next_before: str | None = Field(
        description=(
            "Pass back as `?before=` for the next, older page. Null when there is none."
        )
    )
