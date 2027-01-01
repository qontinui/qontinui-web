"""
UI Bridge Transition Model

Stores transitions between UI Bridge states. Transitions define how to navigate
from one set of active states to another, including the actions to execute.
"""

from datetime import UTC, datetime
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base

if TYPE_CHECKING:
    from app.models.ui_bridge_state import UIBridgeStateConfig


class UIBridgeTransition(Base):
    """
    A transition between UI Bridge states.

    Defines how to move from one state configuration to another,
    including the actions to execute and the cost for pathfinding.
    """

    # Not ``ui_bridge_transitions``: that table belongs to the runner and has another
    # shape.
    __tablename__ = "ui_bridge_config_transitions"
    __table_args__ = (
        Index("ix_ui_bridge_config_transitions_config_id", "config_id"),
        {"schema": "project"},
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )

    # Link to config
    config_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("project.ui_bridge_state_configs.id", ondelete="CASCADE"),
        nullable=False,
    )

    # Transition identifier (user-defined or auto-generated)
    transition_id: Mapped[str] = mapped_column(Text, nullable=False)

    # Human-readable name
    name: Mapped[str] = mapped_column(String(255), nullable=False)

    # State references (stored as JSON lists of state_id strings)
    from_states: Mapped[list] = mapped_column(
        JSON, default=list, nullable=False, server_default="[]"
    )
    activate_states: Mapped[list] = mapped_column(
        JSON, default=list, nullable=False, server_default="[]"
    )
    exit_states: Mapped[list] = mapped_column(
        JSON, default=list, nullable=False, server_default="[]"
    )

    # Actions to execute for this transition (JSON array)
    # SDK actions: click, doubleClick, rightClick, type, clear, select, focus, blur,
    # hover, scroll, check, uncheck, toggle, setValue, drag, submit, reset
    # Workflow actions: wait, navigate
    # Each action: {"type": "<action>", "target": "element_id", ...params}
    actions: Mapped[list] = mapped_column(
        JSON, default=list, nullable=False, server_default="[]"
    )

    # Path cost for pathfinding (lower = preferred)
    path_cost: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)

    # Whether the triggering element stays visible after transition
    stays_visible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # Additional metadata
    extra_metadata: Mapped[dict] = mapped_column(
        JSON, default=dict, nullable=False, server_default="{}"
    )

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )

    # Relationships
    config: Mapped["UIBridgeStateConfig"] = relationship(
        "UIBridgeStateConfig", back_populates="transitions"
    )

    def __repr__(self) -> str:
        """Return string representation."""
        return f"<UIBridgeTransition(id={self.id}, transition_id='{self.transition_id}', name='{self.name}')>"
