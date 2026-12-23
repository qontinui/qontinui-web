"""Projection provenance — which build derived what from which plan body.

Phase 5 (design decision D3) of
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.
Mirrors alembic revision ``plan_library_14_projection_provenance``; read that
migration's docstring for why there are two tables and why nothing expires.
"""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

#: The build stamp's own vocabulary for "was the tree dirty?". A string, not a
#: boolean: a build that could not tell is a third answer.
GIT_DIRTY_VALUES: tuple[str, ...] = ("true", "false", "unknown")

#: What the build stamp reads when the build could not name its commit.
UNKNOWN_GIT_SHA = "unknown"

#: The two identities the writes' ``ON CONFLICT`` arms name.
PROJECTION_IDENTITY = "uq_work_artifact_projections_identity"
BUILD_IDENTITY = "uq_work_artifact_projection_builds_identity"


class WorkArtifactProjection(Base):
    """One distinct output derived from one body of one artifact."""

    __tablename__ = "work_artifact_projections"
    __table_args__ = (
        UniqueConstraint(
            "artifact_id",
            "content_sha256",
            "projection_sha256",
            name=PROJECTION_IDENTITY,
        ),
        {"schema": "agent"},
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        default=uuid4,
        server_default=text("gen_random_uuid()"),
    )
    artifact_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("agent.work_artifacts.id", ondelete="CASCADE"),
        nullable=False,
    )
    #: sha256 of the body this was derived from — the artifact's digest at the
    #: push, so it names a row of the version log rather than the current head.
    content_sha256: Mapped[str] = mapped_column(Text, nullable=False)
    #: sha256 of the canonical JSON, computed by this server.
    projection_sha256: Mapped[str] = mapped_column(Text, nullable=False)
    projection: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )


class WorkArtifactProjectionBuild(Base):
    """One producer build, sent by one writer, that derived a projection."""

    __tablename__ = "work_artifact_projection_builds"
    __table_args__ = (
        UniqueConstraint(
            "projection_id",
            "producer",
            "producer_src_hash",
            "git_sha",
            "git_dirty",
            "rust_src_hash",
            "writer_device_id",
            name=BUILD_IDENTITY,
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint(
            "git_dirty IN (" + ", ".join(f"'{v}'" for v in GIT_DIRTY_VALUES) + ")",
            name="ck_work_artifact_projection_builds_git_dirty",
        ),
        CheckConstraint(
            "push_count >= 1", name="ck_work_artifact_projection_builds_push_count"
        ),
        Index("ix_work_artifact_projection_builds_walk", "first_seen_at", "id"),
        Index(
            "ix_work_artifact_projection_builds_git_sha_walk",
            "git_sha",
            "first_seen_at",
            "id",
        ),
        {"schema": "agent"},
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        default=uuid4,
        server_default=text("gen_random_uuid()"),
    )
    projection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("agent.work_artifact_projections.id", ondelete="CASCADE"),
        nullable=False,
    )
    producer: Mapped[str] = mapped_column(Text, nullable=False)
    #: Content hash of the producer's OWN sources: unlike the stamps below it
    #: does not move when unrelated code in the same binary does.
    producer_src_hash: Mapped[str] = mapped_column(Text, nullable=False)
    git_sha: Mapped[str] = mapped_column(Text, nullable=False)
    git_dirty: Mapped[str] = mapped_column(Text, nullable=False)
    rust_src_hash: Mapped[str] = mapped_column(Text, nullable=False)
    #: The verified token's ``device_id`` claim, never a payload field. NULL
    #: for a caller that is not a device. No FK: coord owns that registry.
    writer_device_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), nullable=True
    )
    #: Immutable once written — the read route's keyset walk sorts on it.
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
    push_count: Mapped[int] = mapped_column(
        BigInteger, nullable=False, server_default=text("1")
    )
