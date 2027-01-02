"""Operator label write for the overlord intervention ledger.

Plan ``2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-
avoidable-escalations``, Phase 2b (minimal operator label path). The body names
WHAT the operator says about an intervention; WHO said it is never in the body —
coord derives ``label_source`` from the service token + forwarded user.

``note`` holds the operator's own words, optional with every label. Coord has no
note column, so the route stores them the way ``/next-move --label`` does, as
``evidence.label_note`` on the label row (see
``overlord_labels.post_overlord_label``).

Phase 5 (the ``/admin/coord/overlord`` page) adds ``session_id``: the chain's
coord session, a HINT that lets the route find the chain's newest row with one
narrow read; it is never sent to coord. Coord's ``session_id`` column is
nullable (most chains carry none), so ``claude_code_session_id``, which coord's
list door also filters on, is the second hint.
"""

from enum import StrEnum
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

NOTE_MAX_CHARS = 2000


class LabelKind(StrEnum):
    CLASS = "class"  # the operator's correction of the stop class
    FALSE_FINISH = "false_finish"  # the session was marked finished but was not


class OperatorLabel(StrEnum):
    A = "A"  # owed work inside the session's autonomy
    B = "B"  # reserved to the operator by a served clause
    E = "E"  # nothing owed; every owed item landed or watched


class SeenVerdict(BaseModel):
    """The verdict that stood on the page when the person answered."""

    model_config = ConfigDict(extra="forbid")

    false_finish: bool
    right_answer: OperatorLabel | None
    comment: str | None


class OverlordLabelRequest(BaseModel):
    """``extra='forbid'``: a stray ``label_source`` is a 422, not ignored."""

    model_config = ConfigDict(extra="forbid")

    intervention_id: UUID
    label_kind: LabelKind
    operator_label: OperatorLabel | None = None
    # Bounded so the label row's evidence (the predecessor's, resent with this
    # added) stays far inside coord's 32 KiB cap on its own account. The bound
    # applies to the TRIMMED text.
    note: str | None = Field(default=None, max_length=NOTE_MAX_CHARS)
    # The chain's coord session id (each ledger entry's ``session_id``): a
    # lookup hint only, never forwarded to coord.
    session_id: UUID | None = None
    # The chain's Claude Code session id (each entry's
    # ``claude_code_session_id``): the hint for a chain whose ``session_id``
    # is null. Also never forwarded to coord. A UUID, because coord parses
    # its list filter as one and refuses anything else with a 422, which
    # would refuse the label instead of falling back to the walk.
    claude_code_session_id: UUID | None = None
    # Null: the person saw no verdict. Left out: the caller does not compare.
    seen_verdict: SeenVerdict | None = None
    # Two buttons store the overlord's own answer without agreeing with it.
    meaning: Literal["settled", "taken_back"] | None = None

    @field_validator("session_id", "claude_code_session_id", mode="before")
    @classmethod
    def _blank_hint_is_none(cls, value: Any) -> Any:
        """Either hint, blank, is no hint (a string of spaces is not a UUID)."""
        if isinstance(value, str):
            return value.strip() or None
        return value

    @field_validator("note", mode="before")
    @classmethod
    def _blank_note_is_none(cls, value: Any) -> Any:
        """Trim before the length bound; blank is no note; refuse a NUL.

        ``mode="before"`` so ``max_length`` judges the text that is stored,
        not its padding. Coord refuses a NUL anywhere in evidence with a 422
        naming ``evidence``, which the route answers by dropping the note and
        landing the label without it (``note_stored: false``). Refusing it
        here instead gives the note its own error, before anything is written.
        A non-string passes to type validation unchanged.
        """
        if not isinstance(value, str):
            return value
        stripped = value.strip()
        if "\x00" in stripped:
            raise ValueError("note must not contain a NUL character")
        return stripped or None

    @model_validator(mode="after")
    def _label_matches_kind(self) -> Self:
        if self.label_kind is LabelKind.CLASS and self.operator_label is None:
            raise ValueError("operator_label is required when label_kind is 'class'")
        # A false finish says the session was NOT done, so E (nothing owed)
        # contradicts it; A or B (or no class) is the only coherent answer.
        if (
            self.label_kind is LabelKind.FALSE_FINISH
            and self.operator_label is OperatorLabel.E
        ):
            raise ValueError("operator_label 'E' is not valid for a false_finish label")
        return self

    def verdict(self) -> SeenVerdict:
        """This label as a page shows it."""
        return SeenVerdict(
            false_finish=self.label_kind is LabelKind.FALSE_FINISH,
            right_answer=self.operator_label,
            comment=self.note,
        )

    def coord_fields(self) -> dict[str, Any]:
        """The label fields coord's append takes; ``label_source`` is not one."""
        body: dict[str, Any] = {"label_kind": self.label_kind.value}
        if self.operator_label is not None:
            body["operator_label"] = self.operator_label.value
        return body
