"""coord.ci_runs — repair an INVALID ix_ci_runs_repo_head_sha left by a failed build

Revision ID: coord_ci_runs_head_sha_idx_02
Revises: bizclient_01
Create Date: 2026-12-18

Why a new revision
==================

``coord_ci_runs_head_sha_idx_01`` builds ``ix_ci_runs_repo_head_sha`` with
``CREATE INDEX CONCURRENTLY IF NOT EXISTS``. A killed or failed CONCURRENTLY
build leaves an INVALID index of that name, and ``IF NOT EXISTS`` skips it and
reports success, so the database keeps an index the planner never uses.

The repair cannot live in ``_01`` itself: every database that already ran
``_01`` would never run an edited ``upgrade()`` again, and the Migration
Reversal gate refuses an executable edit to a landed revision. This revision
therefore re-runs ``_01``'s build in a form that repairs: when the index is
INVALID it is dropped ``CONCURRENTLY`` and rebuilt; a VALID index is left
untouched (same oid), and a missing one is built.

Never repair by hand with a plain ``DROP INDEX``: its ACCESS EXCLUSIVE lock
queues behind any long reader and stalls every coord read and write on the
table behind it. A live build also reads ``indisvalid = false``, and this
revision does not guard against one. Other alembic upgrades are serialised by
``env.py``'s migration lock (``app/db/migration_lock.py``), but an operator
following ``_01``'s docstring, which says to re-run its
``CREATE INDEX CONCURRENTLY`` by hand, takes no such lock. Do not hand-build
this index during a deploy.

``down_revision`` is this repo's LOCAL single alembic head and is re-pointed,
never merged, when another revision lands first (``alembic-graph-pr.yml``).
The ``DROP INDEX CONCURRENTLY`` in ``upgrade()`` is a repair of an invalid
object, not a data drop. It does not force a hand re-point: coord has
re-pointed this file itself.

Downgrade
=========

A no-op. The index belongs to ``_01`` (whose ``downgrade`` drops it); this
revision only restores it to the VALID state ``_01`` intended, and there is no
earlier state worth restoring — an INVALID index is not one.
"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_ci_runs_head_sha_idx_02"
down_revision: str | Sequence[str] | None = "bizclient_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _index_is_invalid(index_name: str) -> bool:
    """True when ``coord.<index_name>`` exists and is INVALID (a failed build)."""
    return bool(
        op.get_bind()
        .execute(
            text(
                """
                SELECT NOT i.indisvalid
                  FROM pg_index i
                  JOIN pg_class c ON c.oid = i.indexrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'coord' AND c.relname = :idx
                """
            ),
            {"idx": index_name},
        )
        .scalar()
    )


def upgrade() -> None:
    """Rebuild ``ix_ci_runs_repo_head_sha`` when INVALID; keep it when VALID."""
    with op.get_context().autocommit_block():
        # A failed earlier CONCURRENTLY build leaves an INVALID index that
        # IF NOT EXISTS would keep. Drop it so the CREATE below rebuilds it.
        if _index_is_invalid("ix_ci_runs_repo_head_sha"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS coord.ix_ci_runs_repo_head_sha"
            )
        # Plain literal, never an f-string: the `alembic-schema-arg-gate`
        # pre-commit hook statically checks that every CREATE/DROP names its
        # schema.
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_runs_repo_head_sha
            ON coord.ci_runs (repo, head_sha)
            """
        )


def downgrade() -> None:
    """No-op: the index is ``coord_ci_runs_head_sha_idx_01``'s to drop."""
