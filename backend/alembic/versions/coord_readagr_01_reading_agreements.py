"""coord.reading_agreements: who may read which counts of a tenant.

Revision ID: coord_readagr_01_reading_agreements
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2027-01-02

Plan ``2027-01-02-one-outside-operator-runs-the-published-product-for-four-weeks``
Phase 4 (D3).

A row is one agreement: an admin of ``tenant_id`` lets ``reader_tenant_id`` read
the counts named in ``counts``, for the time from ``starts_at`` and until
``ends_at``, or until an admin of that tenant withdraws it. Nothing is read
without a row in force, so an empty table means nobody may read.

- ``counts`` is a closed vocabulary: the names coord's ``Count`` enum serves
  (``crates/coord/src/api/agreed_counts.rs``). A new count needs a revision
  here as well as a reader there.
- ``recorded_by`` and ``withdrawn_by`` are the ``auth.users`` ids behind the
  credential. They carry no foreign key, so deleting a user leaves the record
  of what was agreed intact.
- An agreement has an end, at most 366 days after its start. coord checks the
  same limit; the table holds it too, because a row without an end would let
  the reader read for ever.
- coord deletes no row; a withdrawn or ended one stays as the record until one
  of the two tenants is deleted.

Ordering (served policy ``alembic-sole-authorship``): this lands and is applied
BEFORE the coord reader. Until it is applied, coord's two tools and
``GET /coord/agreed-counts`` answer a typed ``schema_migration_pending`` and
serve no count.

No GRANT: ``coordrls_01`` set default privileges for the ``coord_tenant`` roles.
No row-level-security policy either: a policy on ``tenant_id`` alone would be
enough for the writes, and coord's reader runs in its audited system scope, but
policies are enabled in separate waves and this table is not in one yet.
"""

from alembic import op

revision = "coord_readagr_01_reading_agreements"
down_revision = "coord_hooks_04_drop_attempt_audits"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.reading_agreements (
            id                UUID NOT NULL DEFAULT gen_random_uuid(),
            tenant_id         UUID NOT NULL,
            reader_tenant_id  UUID NOT NULL,
            counts            TEXT[] NOT NULL,
            recorded_by       UUID NOT NULL,
            recorded_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
            starts_at         TIMESTAMPTZ NOT NULL,
            ends_at           TIMESTAMPTZ NOT NULL,
            withdrawn_at      TIMESTAMPTZ NULL,
            withdrawn_by      UUID NULL,
            CONSTRAINT reading_agreements_pkey PRIMARY KEY (id),
            CONSTRAINT fk_reading_agreements_tenant
                FOREIGN KEY (tenant_id)
                REFERENCES coord.tenants (tenant_id) ON DELETE CASCADE,
            CONSTRAINT fk_reading_agreements_reader_tenant
                FOREIGN KEY (reader_tenant_id)
                REFERENCES coord.tenants (tenant_id) ON DELETE CASCADE,
            CONSTRAINT ck_reading_agreements_two_tenants
                CHECK (reader_tenant_id <> tenant_id),
            CONSTRAINT ck_reading_agreements_counts
                CHECK (cardinality(counts) > 0
                       AND counts <@ ARRAY[
                           'landed_pull_requests', 'trust_calibration',
                           'operator_inputs_per_shipped_unit', 'sessions',
                           'runner_versions', 'coord_build', 'last_lane_cycle',
                           'input_emitting_devices'
                       ]::text[]),
            CONSTRAINT ck_reading_agreements_window
                CHECK (CASE WHEN isfinite(starts_at) AND isfinite(ends_at)
                            THEN ends_at > starts_at
                                 AND ends_at - starts_at <= interval '366 days'
                            ELSE false END),
            CONSTRAINT ck_reading_agreements_withdrawn_pair
                CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL))
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.reading_agreements IS
        'One row per agreement that lets reader_tenant_id read the named counts of tenant_id through GET /coord/agreed-counts, until ends_at or its withdrawal. No row in force means nobody may read. Written only by coord, for an admin of tenant_id. Plan 2027-01-02-one-outside-operator-runs-the-published-product-for-four-weeks (D3).'
        """
    )
    # Last, because the autocommit block ends the transaction and with it the
    # lock timeout. A static literal, CONCURRENTLY, in an autocommit_block: the
    # form coord's migration classifier admits.
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_reading_agreements_tenant_reader
            ON coord.reading_agreements (tenant_id, reader_tenant_id)
            """
        )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS coord.reading_agreements")
    op.execute("SET LOCAL lock_timeout = DEFAULT")
