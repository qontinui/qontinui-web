"""coord.agent_questions — the policy void and the operator's answer to it

Revision ID: coord_agent_questions_policy_void_01
Revises: devenv_11_ci_node_dispatch_verdict
Create Date: 2026-12-02

Phase 1 (qontinui-web half) of plan
``2026-12-02-operator-questions-carry-a-policy-void-and-the-question-page-answers-it``.

Adds five nullable columns to ``coord.agent_questions`` so a question an agent
escalates to the operator carries the asker's statement of WHY served fleet
policy could not answer it (the "policy void"), and so the operator's answer to
that void is recorded beside the answer to the question itself.

What each column means
======================

* ``policy_void JSONB`` — the asker-authored record, persisted verbatim:
  ``{why_policy_cannot_answer, clauses_consulted: [{doc, clause, version?}],
  suggestions: [{label, doc, clause_name, clause_text, rationale?}]}``.
  **NULL means the asker sent none** — the page renders that as unknown, never
  as "policy was applied".
* ``policy_void_response TEXT`` — ``"none"`` (do nothing with policy, the
  default) or ``"suggestion:<i>"``.
* ``policy_void_responded_at TIMESTAMPTZ`` — when the void was answered.
* ``policy_void_responded_by TEXT`` — the operator who answered it.
* ``policy_void_proposal_id UUID`` — the PENDING
  ``coord.prompt_document_proposals`` row a suggestion choice opened. Answering
  the void never edits policy; the operator approves the proposal on its own
  page. No foreign key: in the in-flight coord design the proposal and this
  pointer are written by separate statements, and the proposal table's
  lifecycle is its own.

No default, no backfill: a historic row honestly carries no void record.

Nothing reads or writes these columns yet. The qontinui-coord change that
will is in flight (same plan, D1/D3), and its DESIGN is: read and write them
with coord's existing 42P01/42703 degrade, appended LAST to its ``COLS``
projection so the prefix-chain narrowing holds. That is the plan's intent, not
a property of any landed coord build. The column NAMES and TYPES are the
interface that change is written against, which is why the migration test
reads them back from the catalogue.

Locking
=======

``ADD COLUMN`` with no default is catalog-only on PG 11+, but a queued ACCESS
EXCLUSIVE request blocks every reader and writer behind it and this table is
written continuously, so the wait is bounded with ``SET LOCAL lock_timeout =
'3s'``. No ``RESET`` follows: env.py's ``on_version_apply`` hook restores
``lock_timeout`` after every step, and coord's migration classifier fails any
``RESET`` closed (see ``coord_agent_questions_recommendation`` for the history).

No index: the coord design above reaches these rows by primary key
(``question_id``) — the respond door and the single-question read — and
filters on none of the five columns. Add one with the coord change if that
stops being true.

Ordering
========

Served policy ``production-and-cost`` ``alembic-sole-authorship``: this
revision lands (and deploys) BEFORE the qontinui-coord change that reads or
writes the columns; that PR carries ``coord:downstream-of`` this one.

Both directions are idempotent (``IF NOT EXISTS`` / ``IF EXISTS``).

``down_revision`` is this repo's single alembic head at authoring
(``devenv_11_ci_node_dispatch_verdict``, from ``alembic heads``). If another
revision lands ahead of this one, re-point this line — together with the
``Revises:`` line above and the migration test's ``_PARENT_REVISION_ID`` pin —
at the new head, not an ``alembic merge``.

Downgrade drops all five columns; every value in them would be written by the
coord change this revision unblocks.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_agent_questions_policy_void_01"
down_revision: str | Sequence[str] | None = "devenv_11_ci_node_dispatch_verdict"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the five nullable policy-void columns."""
    # Bound the DDL's lock wait; see the docstring's Locking section. No RESET
    # follows: env.py's on_version_apply hook restores lock_timeout after this
    # step, and coord's migration classifier fails any RESET here closed.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            ADD COLUMN IF NOT EXISTS policy_void              JSONB,
            ADD COLUMN IF NOT EXISTS policy_void_response     TEXT,
            ADD COLUMN IF NOT EXISTS policy_void_responded_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS policy_void_responded_by TEXT,
            ADD COLUMN IF NOT EXISTS policy_void_proposal_id  UUID
        """
    )


def downgrade() -> None:
    """Drop the five columns."""
    # Bounded as in upgrade(); env.py's hook restores lock_timeout after it too.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            DROP COLUMN IF EXISTS policy_void_proposal_id,
            DROP COLUMN IF EXISTS policy_void_responded_by,
            DROP COLUMN IF EXISTS policy_void_responded_at,
            DROP COLUMN IF EXISTS policy_void_response,
            DROP COLUMN IF EXISTS policy_void
        """
    )
