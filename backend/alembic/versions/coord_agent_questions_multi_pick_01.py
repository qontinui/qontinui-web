"""coord.agent_questions — a question that takes a set of its options

Revision ID: coord_agent_questions_multi_pick_01
Revises: coordinput_02_transcript_backfill_columns
Create Date: 2026-12-23

Phase 1 of plan
``2026-12-09-an-operator-question-takes-one-answer-so-a-list-cannot-be-marked``.

Today a question takes exactly one answer, stored as text in ``response``. A
list the operator marks (any subset of its options, including none) would come
back as prose, and "none of these" would have no shape. Two columns give the
set a type:

* ``multi_pick BOOLEAN NOT NULL DEFAULT FALSE`` — the question takes a set.
  Every existing row, and every writer that does not name the column, is an
  ordinary question.
* ``response_picks JSONB`` — the picked option labels, as a JSON array. ``[]``
  is "none of these", a deliberate answer. NULL is "no set": an unanswered
  list, or an ordinary question.

What each CHECK refuses
=======================

* ``ck_agent_questions_multi_pick_options`` — a list whose ``options`` is not a
  JSON array.
* ``ck_agent_questions_response_picks`` — on a list: an answer with text but no
  set, a set with no text, and a set that is not a JSON array (JSON ``null``
  included). On an ordinary question: any set at all. So a writer that knows
  only ``response`` cannot answer a list; it fails with 23514 instead of
  recording an answer nobody can read as a set.

Neither CHECK reads ``responded_at``: a list stamped as responded with neither
text nor set is accepted, as it is on an ordinary question today.

``response`` stays populated on an answered list, as display text rendered from
the set. That the picks are option labels, each at most once, is coord's to
validate at its door; a CHECK cannot compare the two JSON values without a
helper function.

Nothing reads or writes these columns yet. The qontinui-coord change that will
is Phase 2 of the same plan, and it treats both as OPTIONAL: ordinary questions
keep working where the columns are missing.

Locking
=======

Both ``ADD COLUMN`` s are catalog-only on PG 11+ (a constant default, and no
default), but the inline CHECKs make PostgreSQL scan the table under ACCESS
EXCLUSIVE to validate them. The scan grows with the row count (measured
2026-08-28: about 23,700 pending rows, 43 ever answered). The wait for the
lock, which stalls every reader and writer queued behind it, is bounded with
``SET LOCAL lock_timeout = '3s'``. On a timeout the migration fails whole and
the deploy stops: nothing is half-applied, and nothing retries it, so someone
re-runs the deploy. No ``RESET`` follows: env.py's ``on_version_apply`` hook
restores ``lock_timeout`` after every step, and coord's migration classifier
fails any ``RESET`` closed.

The CHECKs are written inside ``ADD COLUMN IF NOT EXISTS`` so that a second run
skips them with their column. A separate ``ADD CONSTRAINT`` has no
``IF NOT EXISTS`` form.

Ordering
========

Served policy ``production-and-cost`` ``alembic-sole-authorship``: this
revision lands (and deploys) BEFORE the qontinui-coord change that reads or
writes the columns; that PR carries ``coord:downstream-of`` this one.

``down_revision`` is this repo's single alembic head at authoring. If another
revision lands ahead of this one, re-point this line — together with the
``Revises:`` line above and the migration test's ``_PARENT_REVISION_ID`` pin —
at the new head, not an ``alembic merge``.

Both directions are idempotent. The downgrade drops both columns and, with
them, both CHECKs; a recorded set is lost, its display text in ``response`` is
not.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_agent_questions_multi_pick_01"
down_revision: str | Sequence[str] | None = "coordinput_02_transcript_backfill_columns"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add ``multi_pick`` and ``response_picks``, each with its CHECK."""
    # Bound the DDL's lock wait; see the docstring's Locking section.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            ADD COLUMN IF NOT EXISTS multi_pick BOOLEAN NOT NULL DEFAULT FALSE
                CONSTRAINT ck_agent_questions_multi_pick_options
                CHECK (NOT multi_pick OR jsonb_typeof(options) = 'array'),
            ADD COLUMN IF NOT EXISTS response_picks JSONB
                CONSTRAINT ck_agent_questions_response_picks
                CHECK (CASE WHEN multi_pick
                            THEN ((response IS NULL) = (response_picks IS NULL))
                                 AND (response_picks IS NULL
                                      OR jsonb_typeof(response_picks) = 'array')
                            ELSE response_picks IS NULL END)
        """
    )


def downgrade() -> None:
    """Drop both columns; each CHECK goes with its column."""
    # Bounded as in upgrade(); env.py's hook restores lock_timeout after it too.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            DROP COLUMN IF EXISTS response_picks,
            DROP COLUMN IF EXISTS multi_pick
        """
    )
