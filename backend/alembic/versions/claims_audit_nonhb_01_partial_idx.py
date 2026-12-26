"""coord.claims_audit: a partial index that skips heartbeat rows

Revision ID: claims_audit_nonhb_01_partial_idx
Revises: coord_foldhist_01_dossier_head_history
Create Date: 2026-12-23

Phase 2 of plan
``2026-12-07-coords-claim-holder-tenant-read-scans-every-heartbeat-row-of-a-long-held-key-and-runs-to-the-60-s-statement-timeout``.
coord authors zero ``coord.*`` DDL (``[policy: alembic-sole-authorship]``), so
the index lands here. Hand-authored; ``alembic revision --autogenerate`` was
not run.

The read it serves
==================

To name a held claim's tenant, coord reads the newest ``acquire`` row of the
claim's key (``resolve_holder_tenants`` in ``qontinui-coord``
``crates/coord/src/claims.rs``)::

    SELECT DISTINCT ON (ca.claim_kind, ca.resource_key) ...
      FROM coord.claims_audit ca
      JOIN unnest($1::text[], $2::text[]) AS k(...) ON ...
     WHERE ca.event = 'acquire'
     ORDER BY ca.claim_kind, ca.resource_key, ca.occurred_at DESC

``claims::heartbeat`` writes one row per renewal, and a runner supervisor
renews its slot every 5 s, so nearly every row of a long-held key is a
heartbeat. The only index that leads on the key,
``idx_claims_audit_resource (claim_kind, resource_key, occurred_at DESC)``,
has no ``event``, so the read fetches every heartbeat row to throw it away.
Measured in production on 2026-12-23 for one ``merge_shepherd`` slot key: 349
rows matched, 914,177 were removed by the filter, 884,018 buffers were touched,
and ``GET /coord/claims/by-resource`` took between 1.7 s and 29.5 s.

The predicate is ``event <> 'heartbeat'`` rather than ``event = 'acquire'`` so
that one index can also serve reads of the key's other events; whether it is
chosen there is the planner's call. PostgreSQL proves ``event = 'acquire'`` (and
an ``IN`` list of other constants) implies it, so no coord change is needed; the
migration test EXPLAINs one read of each spelling.

``idx_claims_audit_resource`` stays: coord's claim-list status read wants the
newest ``acquire`` OR ``heartbeat`` row, which this index cannot serve.

Lock posture
============

``CONCURRENTLY`` in an autocommit block, so the build never blocks coord's
audit INSERTs. It does block VACUUM, ANALYZE and other DDL on the table while it
runs, and it waits, with no time limit, first for every open transaction that
has written the table (an idle one included) and then for every transaction
whose snapshot is older than its own. If a deploy hangs here, read
``pg_stat_progress_create_index`` and ``pg_stat_activity``.

Not checked here: an INVALID leftover
=====================================

A killed ``CONCURRENTLY`` build leaves an INVALID index that ``IF NOT EXISTS``
then skips. As in ``coord_subprojects_06``, there is no in-migration guard:
coord's fail-closed migration classifier rejects a catalog read and any ``DROP``
on the upgrade path. The check runs after the deploy and must be recorded::

    SELECT i.indisvalid
      FROM pg_index i
     WHERE i.indexrelid = 'coord.idx_claims_audit_resource_nonheartbeat'::regclass;

False while ``pg_stat_progress_create_index`` still lists a build on the table
means the build has not finished. False with no build running means an INVALID
leftover: a FOLLOW-UP revision runs ``DROP INDEX CONCURRENTLY IF EXISTS
coord.idx_claims_audit_resource_nonheartbeat`` (unqualified, it would drop
nothing and say so only as a notice) and repeats the CREATE; this revision is
already stamped, so re-running it does nothing. An INVALID index never serves a
query, so until then the read is slow rather than wrong. Once its first build
pass is done (``indisready``), every audit write its predicate covers maintains
it as well.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "claims_audit_nonhb_01_partial_idx"
down_revision: str | Sequence[str] | None = "coord_foldhist_01_dossier_head_history"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Build the index CONCURRENTLY, so coord's audit INSERTs are never blocked."""
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_claims_audit_resource_nonheartbeat
                ON coord.claims_audit (claim_kind, resource_key, occurred_at DESC)
                WHERE event <> 'heartbeat'
            """
        )


def downgrade() -> None:
    """Drop the index. Exact reverse of upgrade(); no row is touched."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.idx_claims_audit_resource_nonheartbeat"
        )
