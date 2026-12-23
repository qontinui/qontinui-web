"""coord.operator_inputs: source, session_initiator and act_class for the transcript backfill

Revision ID: coordinput_02_transcript_backfill_columns
Revises: coord_improvement_01_ledger
Create Date: 2026-12-23

Phase 38 of plan
``2026-12-08-the-factory-runs-a-month-without-the-operator``.

Phase 4 of that plan gives coord a device-authed bulk route that stores the
operator inputs read back from session transcripts, for the weeks before any
runner emitted them. ``coordinput_01`` has no place for three facts those rows
carry. This revision adds them and writes no rows. It must be applied in
production BEFORE the coord change that reads or writes the columns ships
(served policy ``production-and-cost`` ``alembic-sole-authorship``).

Columns
=======

``source TEXT NOT NULL DEFAULT 'emitted'``
    How the row reached the store: ``emitted`` (recorded by a live door when the
    input happened) or ``transcript_backfill`` (derived later from a transcript).
    ``channel`` cannot say this: it names the door the human used, and a
    backfilled terminal prompt came through a terminal too. The default is true
    of every row already stored and of every writer that exists today, all of
    which are live doors, so coord's current INSERT stays correct unchanged. A
    backfill writer must name its source, or its rows would count as emitted
    coverage.

``session_initiator TEXT NULL``
    Who started the session the input went to: ``operator``, ``runner`` or
    ``unknown`` (the transcript was read and does not say). NULL means the writer
    did not report it, which is every emitted row today. It is stored on the
    input because a backfilled session may have no ``coord.sessions`` row to join.

``act_class TEXT NULL``
    What kind of act it was: ``work``, ``touch``, ``slash``, ``wake``,
    ``broadcast``, ``permission`` or ``interrupt``. NULL means not classified,
    which is every emitted row today. It is part of the backfill's dedup key;
    without a column, a reader could only recover it by parsing that key.

The dedup key needs no schema change. (device, session, timestamp, class) is a
deterministic string, so it fits ``idempotency_key`` and its UNIQUE constraint.

The privacy rule still holds
============================

``coordinput_01`` allows a row to record the event and its class, never its
content. All three columns are closed vocabulary words. The transcript reader's
account label, entrypoint and fan-out are deliberately not stored.

As in ``coordinput_01``, the vocabularies close at coord's write boundary, so
there is no CHECK. No index is added: the window reads already use
``ix_operator_inputs_tenant_occurred_at``.

Locking: a constant default and nullable columns make this a catalog-only
change, with no table rewrite. It still needs a brief ACCESS EXCLUSIVE lock, so
``lock_timeout`` makes it fail rather than queue every later query behind it.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coordinput_02_transcript_backfill_columns"
down_revision: str | Sequence[str] | None = "coord_improvement_01_ledger"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the three columns, with their comments."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.operator_inputs
            ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'emitted',
            ADD COLUMN IF NOT EXISTS session_initiator TEXT NULL,
            ADD COLUMN IF NOT EXISTS act_class TEXT NULL
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.operator_inputs.source IS
            'How the row reached the store: emitted (a live door, when the '
            'input happened) or transcript_backfill (derived later from a '
            'session transcript). A backfill writer must name it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.operator_inputs.session_initiator IS
            'Who started the session: operator, runner or unknown. NULL = the '
            'writer did not report it; read as Unavailable, never as operator.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.operator_inputs.act_class IS
            'Kind of act: work, touch, slash, wake, broadcast, permission or '
            'interrupt. NULL = not classified. Never what was typed.'
        """
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Delete the backfilled rows, then drop the three columns.

    A backfilled row kept without ``source`` would read ``emitted`` after a
    re-upgrade, and a re-post could not repair it: its idempotency key is already
    taken. The rows can be posted again from the transcript ledgers they came
    from. Emitted rows are kept.
    """
    op.execute("SET LOCAL lock_timeout = '3s'")
    # Before the DELETE, so no backfill post can commit a row in between.
    op.execute("LOCK TABLE coord.operator_inputs IN ACCESS EXCLUSIVE MODE")
    op.execute("DELETE FROM coord.operator_inputs WHERE source = 'transcript_backfill'")
    op.execute(
        """
        ALTER TABLE coord.operator_inputs
            DROP COLUMN IF EXISTS act_class,
            DROP COLUMN IF EXISTS session_initiator,
            DROP COLUMN IF EXISTS source
        """
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
