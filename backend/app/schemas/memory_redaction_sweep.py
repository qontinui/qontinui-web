"""Request and response of ``POST /memory/redaction-sweep``.

Nothing here can carry stored text: the response holds counts, ids and line
numbers.
"""

from __future__ import annotations

from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.services.secret_shape import SecretShape

MAX_SWEEP_LIMIT = 500
DEFAULT_SWEEP_LIMIT = 100

MemoryRowState = Literal["live", "superseded", "expired", "deleted"]

#: Redaction class, then shape, then the number of matches.
MatchCounts = dict[str, dict[SecretShape, int]]


class RedactionSweepRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    apply: bool = Field(
        default=False,
        description="Rewrite the matching rows. False only counts them.",
    )
    limit: int = Field(
        default=DEFAULT_SWEEP_LIMIT,
        ge=1,
        le=MAX_SWEEP_LIMIT,
        description=(
            "The most memories, jobs, links and bridge sources to read, each."
        ),
    )
    after: str | None = Field(
        default=None,
        max_length=500,
        description="The `next_after` of the page before. No other value is accepted.",
    )
    expect_rows: int | None = Field(
        default=None,
        ge=0,
        description=(
            "Required with `apply`: the `rows_matched` a dry run gave for the "
            "same `after` and `limit`. Any other number found is a 409."
        ),
    )
    approval_ref: UUID | None = Field(
        default=None,
        description=(
            "Required with `apply`: the id of the gate or question that holds "
            "the operator's yes. It is logged with the counts."
        ),
    )

    @model_validator(mode="after")
    def _apply_is_approved_and_counted(self) -> Self:
        if self.apply and self.approval_ref is None:
            raise ValueError(
                "apply rewrites stored text and cannot be undone: pass "
                "approval_ref, the id of the operator's recorded yes"
            )
        if self.apply and self.expect_rows is None:
            raise ValueError("apply needs expect_rows, from a dry run of this page")
        return self


class RowStateCounts(BaseModel):
    """The memories of one state on this page."""

    rows_read: int = 0
    rows_matched: int = 0
    held_rows_matched: int = Field(
        default=0, description="How many of `rows_matched` have a lifecycle hold."
    )
    matches: MatchCounts = Field(default_factory=dict)


class MatchedRow(BaseModel):
    """A memory whose title or content holds a match."""

    memory_id: UUID
    state: MemoryRowState
    held: bool
    lines: list[int] = Field(
        description=(
            "Lines of the content that hold a match, from 1. 0 is the title. "
            "At most 20."
        )
    )


class CopyCounts(BaseModel):
    """Another place that holds text of memories."""

    read: int = 0
    matched: int = 0
    matches: MatchCounts = Field(default_factory=dict)


class JobCounts(CopyCounts):
    claimed_matched: int = Field(
        default=0,
        description=(
            "How many of `matched` a runner holds now. An apply leaves these, "
            "and every row they target, for a later run."
        ),
    )


class UnresolvedPair(BaseModel):
    """Two live memories that would become equal and cannot be merged."""

    memory_id: UUID = Field(description="The row left as it is.")
    twin_id: UUID


class SweepApplied(BaseModel):
    """What an apply wrote."""

    rows_rewritten: int = 0
    rows_merged: int = Field(
        default=0,
        description="Rows superseded because redaction made two live rows equal.",
    )
    rows_skipped_claimed: int = Field(
        default=0, description="Rows left because a claimed job targets them."
    )
    rows_unresolved: int = Field(
        default=0,
        description=(
            "Rows left because they would equal a live row of another owner, one "
            "that is held like they are, or one that everyone can read while a "
            "private row has anchors it lacks."
        ),
    )
    rows_contended: int = Field(
        default=0,
        description="Rows left because another write took the same content first.",
    )
    vectors_cleared: int = Field(
        default=0,
        description=(
            "Rows whose vector was cleared because a finished job had made it "
            "from text that held a match. Rows of other owners are included."
        ),
    )
    unresolved: list[UnresolvedPair] = Field(
        default_factory=list,
        description="The unresolved pairs of which this caller may read both rows.",
    )
    jobs_rewritten: int = 0
    links_rewritten: int = 0


class RedactionSweepResponse(BaseModel):
    apply: bool
    next_after: str | None = Field(
        description=(
            "Pass as `after` for the next page. Null on the last one. Encrypted, "
            "because a page can end at a row the caller may not read."
        )
    )
    rows_matched: int = Field(
        description="Memories with a match in title or content, hidden ones too."
    )
    rows_hidden: int = Field(
        description="How many of `rows_matched` this caller may not read. Not named."
    )
    by_state: dict[MemoryRowState, RowStateCounts]
    rows: list[MatchedRow]
    source: CopyCounts = Field(description="`source` of the memories. Never rewritten.")
    anchors: CopyCounts = Field(
        description="`anchors` of the memories. Never rewritten."
    )
    source_or_anchor_rows: list[UUID] = Field(
        description="Readable memories with a match in `source` or `anchors`."
    )
    jobs: JobCounts
    links: CopyCounts
    memories_latest: CopyCounts = Field(
        description="The memories the bridge copies from. Never rewritten here."
    )
    applied: SweepApplied | None = Field(description="Null on a dry run.")
