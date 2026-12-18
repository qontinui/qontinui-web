"""coord.overlord_interventions.label_written — did this row write its own label

Revision ID: overlord_06_label_written
Revises: coordtouch_03_drop_open_touch_index
Create Date: 2026-11-22

Phase 1 of plan ``2026-11-22-overlord-intervention-label-written-marker``.

coord authors **zero** DDL (``[policy: alembic-sole-authorship]``), so the
column and its CHECK land here, in qontinui-web, before the coord PR that
writes and reads them.

The gap
=======

``verify_relay_is_fresh`` (qontinui-coord
``crates/coord/src/overlord_interventions.rs``) refuses a relayed operator
answer with ``RELAY_NOT_NEWER`` when the answer is not newer than the chain's
newest operator decision. The label columns are INHERITED by a row that writes
no label, while ``recorded_by_user_id`` is bound from the writer, so an
unlabelled operator-page successor (an outcome row, say) carries
``label_source = 'operator_page'`` and a user exactly as a labelling row does.
No stored column tells the two apart, so the rule's ``operator_page`` arm has
to guess, and each guess so far is wrong for one of them:

* Until qontinui-coord dd229f0f5 (landed 2026-11-25) the arm counted every row
  with ``label_source = 'operator_page' AND recorded_by_user_id IS NOT NULL``.
  An outcome row then counted as a decision dated at its own ``recorded_at``,
  and a genuinely newer answer was refused.
* Since dd229f0f5 the arm also requires the row to have written or changed
  the label: its predecessor's ``label_source`` is not ``operator_page``, or
  its ``label_kind`` or ``operator_label`` differs from the predecessor's. An
  outcome row no longer counts. This is the cheap fix -- skip a row whose label
  equals its predecessor's -- that was rejected at qontinui-coord bb4cf4a6a
  (the ``verify_relay_is_fresh`` docstring, recorded on qontinui-coord#4319 as
  a Coord-Handoff-Rejected line), and it has the cost that rejection named: an
  operator who RE-AFFIRMS the same label writes a row identical in its label
  columns to an inheriting one, so the re-affirmation no longer counts either.
  An answer older than the re-affirmation, but newer than the label it
  re-affirms, is accepted and overwrites it. For that row the rule no longer
  fails closed. (The function's own docstring at dd229f0f5 still describes the
  earlier rule; the SQL is what runs.)

The two cases differ only in whether the write path chose the label, which
``resolve_label`` knows at write time and never stored. This column stores it,
so the freshness rule can count exactly the rows that wrote their label (plan
Phase 2) and fail closed again.

The column (this docstring is its authority)
============================================

``coord.overlord_interventions.label_written BOOLEAN NULL``
    Whether THIS row wrote its own label columns.

    * ``true`` -- the row wrote its label: ``resolve_label`` took its
      labelling branch, whatever the source (``operator_page``, ``agent`` or a
      verified ``operator_relayed`` relay).
    * ``false`` -- the row inherited its predecessor's label columns
      (``inherited_label``), or wrote none at all (an unlabelled root, or a
      class change that resets the label to empty).
    * ``NULL`` -- the row was written by a coord build that predates the
      marker: every row written before this revision, and every row written
      before coord's Phase 2 deploys (the reverse window under Ordering). The
      marker is UNKNOWN. Once Phase 2 deploys, coord's freshness rule counts
      such a row as a decision (``label_written IS NOT FALSE``), so the rule
      keeps failing closed: it may refuse an answer that is in fact newer,
      and it never accepts an older one. Until then coord reads no
      ``label_written`` at all, and dd229f0f5's rule (above) applies to every
      row.

    The marker is never inherited from the predecessor row, the same rule
    ``overlord_05_label_question_id`` applies to ``label_question_id``.

    The NULL definition departs from the plan's Phase 1 COMMENT text, which
    calls a NULL row one "written before this revision". That is false for the
    reverse window, so the COMMENT uses the definition above.

Why no DEFAULT and no backfill
==============================

The plan's Design decision weighed four shapes and resolved on this one
(option A: nullable, no DEFAULT, no backfill):

* **B. ``NOT NULL DEFAULT false``** would read every legacy row as
  "inherited", so every legacy operator-page label would silently stop
  counting as a decision -- the fail-closed rule would drop exactly the rows
  it must keep. Rejected.
* **C. ``NOT NULL DEFAULT true``** would store a claim nobody made: inherited
  legacy rows would read as written forever, indistinguishable from real
  writes (``[policy: unknown-must-not-render-as-a-default]``). Rejected.
* **D. A plus a partial backfill** of the decidable rows (label differs from
  the predecessor's, a labelled root, or a ``label_question_id``) still leaves
  the identical-label rows undecidable, so NULL stays necessary; and it is DML
  in a migration, inspected by coord's migration classifier, that changes no
  decision on today's data -- production held 335 interventions (362 history
  rows), none labelled by any source, on 2026-11-16 (finding
  ``8d4f3678-2064-49d8-b7f6-f03fd8adb9ef``). Rejected.

NULL is therefore not a permanent shim: once coord stores the marker on every
new row (Phase 2), NULL rows are exactly the rows written before it did, and the
NULL arm of coord's query is their fail-closed path.

The CHECK
=========

``ck_overlord_interventions_label_written_has_source``:
``label_written IS NOT TRUE OR label_source IS NOT NULL``. "Wrote a label"
implies a stored source. ``resolve_label`` always sets a source on its
labelling branch, so the CHECK refuses only a writer bug. ``false`` and NULL
are unconstrained: an unlabelled row has no source. ``label_source`` and its
value set are ``overlord_02_four_class_vocabulary``'s.

The CHECK is declared INLINE on the ``ADD COLUMN IF NOT EXISTS``, not as a
separate ``ADD CONSTRAINT``, so the upgrade can run again over the schema it
built: ``IF NOT EXISTS`` skips a present column together with its inline
constraints. A separate ``ADD CONSTRAINT`` has no ``IF NOT EXISTS`` form, so
an unguarded re-run fails on the existing name (``DuplicateObject``).
Guarding it takes code around the statement: a ``DO`` block, which coord's
migration classifier refuses, or Python in the revision, such as a
reflection read through ``sa.inspect(op.get_bind())`` or a savepoint that
catches ``DuplicateObject``. The classifier admits those two (not a catalog
query sent through ``op.get_bind().execute``), but each adds a code path the
inline form does not need. The re-run is not hypothetical:
``tests/test_plan_library_13_search_tsv_and_slug_trgm_migration.py`` stamps a
database back to an older revision and upgrades it to head again, replaying
every later revision, this one included.

PostgreSQL validates an inline CHECK when it adds the column: one scan of the
rows already in the table, under the ADD's ACCESS EXCLUSIVE lock, with no
rewrite. The column is new, so every one of those rows holds NULL, which
satisfies the CHECK, and the table is small (a few hundred rows on
2026-11-16, per the finding above). PostgreSQL does not confine a column CHECK
to its own column, so this one can name ``label_source``.

Safety
======

The statements run in alembic's transaction, bounded by
``SET LOCAL lock_timeout = '3s'``: ``alembic/env.py`` runs a whole upgrade
batch in one transaction and resets lock_timeout after each revision. The
``ADD COLUMN`` rewrites no row: nullable, no DEFAULT. Its inline CHECK reads
the existing rows once to validate them (above). It takes ACCESS EXCLUSIVE on
the table, held until the batch commits: brief when this revision is the last
in its batch, longer when slower revisions run after it in the same batch.

Every ``op.execute`` is one static literal, and the upgrade uses only forms
coord's migration classifier (qontinui-coord
``crates/coord/src/pr_merge/migration_classifier.rs``) proves additive-safe.
The classifier refuses an ``ADD COLUMN`` without ``IF NOT EXISTS``, a
separate ``ADD CONSTRAINT`` without ``NOT VALID``, and a ``DO`` block. It
admits a CHECK inline on an ``ADD COLUMN IF NOT EXISTS`` (read at
qontinui-coord ``4163b8893``, whose source marks that admission open to
tightening, so the verdict can change without this file changing);
``cinode_03_dispatch_pr_head_base_sha`` and
``ciagent_identity_01_pin_and_runner_claim_refusal`` land the same shape. A
refused revision is held on coord's escalate path until a reviewer clears it.
The plan's Phase 1 spells the ``ADD COLUMN`` without ``IF NOT EXISTS`` and the
CHECK as a separate ``ADD CONSTRAINT``; this revision guards the column and
declares the CHECK inline on it, so the upgrade both classifies additive-safe
and re-runs. The plan's design is unchanged: nullable, no DEFAULT, no backfill,
and a CHECK every new write must pass.

Re-runs: every statement re-runs as a no-op. ``IF NOT EXISTS`` skips the
present column with its inline CHECK, and ``COMMENT ON`` sets the same text
again. That covers a run that died partway (it left nothing: the statements
commit in one transaction with the version stamp) and a re-run after an
``alembic stamp`` back to an older revision. A re-run repairs no column that
is already present: ``IF NOT EXISTS`` skips it whatever its shape (without
the CHECK, another type, a DEFAULT). No revision creates such a column: this
one adds the column and its CHECK in one statement.

Ordering
========

This revision must be APPLIED in production before the coord PR (Phase 2)
that stores and reads the column deploys. That coord PR's ``schema.manifest``
bump to this revision is gated on it being the migrator head, which coord's CI
checks against a database its pinned migrator image builds, not against
production. What holds Phase 2 until production has the column is the plan's
``schema_object_exists`` gate on ``coord.overlord_interventions.label_written``,
which coord evaluates against its own serving database. The reverse window
(column live, old coord) is safe: old coord neither writes nor reads the
column, so its rows store NULL, and once Phase 2 deploys NULL fails closed.
``down_revision`` names main's single head as of this revision's last rebase,
and is re-pointed, not merged, if another revision lands first.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "overlord_06_label_written"
down_revision: str | Sequence[str] | None = "coordtouch_03_drop_open_touch_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Names as data; the migration test pins these against the static SQL below,
# which spells them as STATIC literals because coord's migration classifier can
# only inspect static op.execute literals.
_ADDED_COLUMN: tuple[str, str, str] = (
    "overlord_interventions",
    "label_written",
    "BOOLEAN",
)
_CHECK_NAME = "ck_overlord_interventions_label_written_has_source"


def upgrade() -> None:
    """Add the column with its inline CHECK, then the column's comment."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.overlord_interventions
            ADD COLUMN IF NOT EXISTS label_written BOOLEAN
                CONSTRAINT ck_overlord_interventions_label_written_has_source
                CHECK (label_written IS NOT TRUE OR label_source IS NOT NULL)
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.overlord_interventions.label_written IS
            'Whether THIS row wrote its own label (plan 2026-11-22-overlord-'
            'intervention-label-written-marker). true = this row wrote its '
            'label (operator page, agent or relay); false = it inherited its '
            'predecessor''s label columns, or wrote none; NULL = unknown: '
            'written by a coord build that predates the marker (every row '
            'before this revision, and rows written before coord stores it); '
            'once plan Phase 2 deploys, coord''s freshness rule counts it as a '
            'decision. Never inherited.'
        """
    )


def downgrade() -> None:
    """Drop the CHECK, then the column."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.overlord_interventions
            DROP CONSTRAINT IF EXISTS
                ck_overlord_interventions_label_written_has_source
        """
    )
    op.execute(
        """
        ALTER TABLE coord.overlord_interventions
            DROP COLUMN IF EXISTS label_written
        """
    )
