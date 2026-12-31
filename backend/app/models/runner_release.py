"""The newest runner release ever verified (``web.runner_release_high_water``).

Mirrors alembic revision ``runner_release_hw_01``; its docstring says why this is
a table and not a Redis key.
"""

from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class RunnerReleaseHighWater(Base):
    """The newest version one updater key has signed, as far as we verified.

    Written only through ``app.services.runner_release_marks``, which never
    lowers it.
    """

    __tablename__ = "runner_release_high_water"
    __table_args__ = (
        CheckConstraint(
            "key_id ~ '^[0-9A-F]{16}$'", name="ck_runner_release_high_water_key_id"
        ),
        CheckConstraint(
            "major >= 0 AND minor >= 0 AND patch >= 0",
            name="ck_runner_release_high_water_version",
        ),
        {"schema": "web"},
    )

    key_id: Mapped[str] = mapped_column(Text, primary_key=True)
    major: Mapped[int] = mapped_column(BigInteger, nullable=False)
    minor: Mapped[int] = mapped_column(BigInteger, nullable=False)
    patch: Mapped[int] = mapped_column(BigInteger, nullable=False)
    #: GitHub's id of the release that carried it.
    release_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("now()")
    )
