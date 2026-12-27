"""coord.registrations — frozen registrations of what a piece of work promises

Revision ID: outcome_review_01_registrations
Revises: push_devices_client_build_01
Create Date: 2026-12-27

Phase 1 of plan
``2026-12-09-outcome-review-coord-serves-the-promise-register``, design
decision D1, **schema only**. The writer and the readers are coord's
registration doors (that plan's Phase 2). Until they land nothing reads or
writes this table.

What a row is
=============
One text, frozen before the work it describes, with the amendments made to it
since. Three callers share the table: plan promises, the plain-language
summaries shown to clients, and the improvement loop's pre-registered metric
goals.

The columns are the interface
=============================
``tenant_id``
    The tenant that owns the subject's repository. Rows go with their tenant.
``registration_id``
    Surrogate key.
``subject_kind``
    ``promise``, ``client_summary`` or ``preregister``.
``subject_key``
    What the text is about. For ``promise`` and ``client_summary``: the
    work-unit slug (a plan's stem), ``#``, and an ordinal, where ordinal ``0``
    is the explicit "none". For ``preregister``: the adopted plan's stem,
    ``#``, and an ordinal, or, once that op exists, the key the improvement
    loop's ``preregister`` op will take. The door checks the shape; the database does not.
``frozen_text``
    The text as first registered, with at least one character that is not
    whitespace in the database's locale. Never updated: a correction is an
    amendment.
``frozen_digest``
    The sha256 of ``frozen_text`` as UTF-8, 64 lower-case hex. CHECKed against
    the text, so an import whose digest does not verify cannot be stored.
``payload``
    A JSON object with the parsed fields. For a promise: audience, surface,
    anchor, question id, observable, ``observable_ref`` (an acceptance
    criterion's id, never a copy of its text), intent anchor, kind, and
    ``provenance``, a map from field to type in which an unnamed field reads
    *assumed*. For a client summary: the plain-language verdict. For a
    pre-registration: the metric goals. An imported row adds
    ``import_source``, the evidence for its ``registered_at``.
``grammar_version``
    The promise grammar the row was written under. Required for ``promise``.
    Rows keep their version when a later grammar is served.
``registered_at``
    When the text was registered. coord stamps it, except on the two import
    sources, where the caller supplies it with its evidence. There is
    deliberately no default: an import that forgets it must fail, not be dated
    today.
``registered_by``
    The actor key of the writer.
``amendments``
    A JSON array of ``{text, digest, at, by}``, append-only, oldest first.
``source``
    ``authoring``, ``vet``, ``ledger_import`` or ``metadata_import``.

What the schema does not enforce
================================
No trigger guards the freeze: it is the door's, whose only writes are an insert
and an append to ``amendments``. Three more shapes are the door's to check: the
form of ``subject_key``, the fields and digest of each amendment (the database
checks only that ``amendments`` is an array), and that an import carries
``payload.import_source``.

Whether a row was registered before the work began is computed on read from the
subject's pull-request citations and is stored nowhere, because a stored copy
would drift from them.

Posture
=======
A new table only, ``IF NOT EXISTS`` / ``IF EXISTS`` throughout, constraints
inline so they ride the table's guard. The foreign key takes SHARE ROW EXCLUSIVE
on ``coord.tenants`` until the migration batch commits: it blocks writes to
tenants, not reads. The downgrade takes ACCESS EXCLUSIVE there, which blocks
both. The 3 s ``lock_timeout`` bounds each wait for a lock, not how long it is
then held. Served policy ``production-and-cost``
``alembic-sole-authorship``: this revision is applied before any coord code
that touches the table deploys.

The downgrade is destructive: a registration written through the door lives
nowhere else.

A re-point is three coupled edits: ``down_revision``, the ``Revises:`` line
above, and ``_PARENT_REVISION_ID`` in
``tests/test_outcome_review_01_registrations_migration.py``.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "outcome_review_01_registrations"
down_revision: str | None = "push_devices_client_build_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table, its comments and its index in ONE transaction."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    # Raw, for the backslash. Not a [:space:] class: text() reads it as a bind.
    op.execute(
        r"""
        CREATE TABLE IF NOT EXISTS coord.registrations (
            tenant_id        uuid         NOT NULL,
            registration_id  uuid         NOT NULL DEFAULT gen_random_uuid(),
            subject_kind     text         NOT NULL,
            subject_key      text         NOT NULL,
            frozen_text      text         NOT NULL,
            frozen_digest    text         NOT NULL,
            payload          jsonb        NOT NULL,
            grammar_version  text,
            -- no default: see the module docstring
            registered_at    timestamptz  NOT NULL,
            registered_by    text         NOT NULL,
            amendments       jsonb        NOT NULL DEFAULT '[]'::jsonb,
            source           text         NOT NULL,

            CONSTRAINT registrations_pkey PRIMARY KEY (registration_id),
            CONSTRAINT uq_registrations_subject
                UNIQUE (tenant_id, subject_kind, subject_key),
            CONSTRAINT fk_registrations_tenant
                FOREIGN KEY (tenant_id)
                REFERENCES coord.tenants (tenant_id) ON DELETE CASCADE,

            CONSTRAINT ck_registrations_subject_kind
                CHECK (subject_kind IN ('promise', 'client_summary', 'preregister')),
            CONSTRAINT ck_registrations_subject_key
                CHECK (subject_key ~ '\S'),
            CONSTRAINT ck_registrations_frozen_text
                CHECK (frozen_text ~ '\S'),
            CONSTRAINT ck_registrations_frozen_digest
                CHECK (frozen_digest
                       = encode(sha256(convert_to(frozen_text, 'UTF8')), 'hex')),
            CONSTRAINT ck_registrations_payload
                CHECK (jsonb_typeof(payload) = 'object'),
            CONSTRAINT ck_registrations_grammar_version
                CHECK ((subject_kind <> 'promise' OR grammar_version IS NOT NULL)
                       AND grammar_version ~ '\S'),
            CONSTRAINT ck_registrations_registered_by
                CHECK (registered_by ~ '\S'),
            CONSTRAINT ck_registrations_amendments
                CHECK (jsonb_typeof(amendments) = 'array'),
            CONSTRAINT ck_registrations_source
                CHECK (source IN ('authoring', 'vet', 'ledger_import',
                                  'metadata_import'))
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.registrations IS
            'One frozen text per subject, with its appended amendments: plan '
            'promises, client summaries and pre-registrations (plan '
            '2026-12-09-outcome-review-coord-serves-the-promise-register). Written '
            'by coord; alembic authors the DDL. The door only inserts a row or '
            'appends an amendment. Whether a row was registered before the work '
            'began is computed on read, never stored here.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.registrations.frozen_text IS
            'The text as first registered. Never updated: a correction is an '
            'entry in amendments.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.registrations.registered_at IS
            'Stamped by coord, except where source is ledger_import or '
            'metadata_import: there the caller supplies it, with its evidence in '
            'payload.import_source.'
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_registrations_tenant_registered_at
            ON coord.registrations (tenant_id, registered_at)
        """
    )


def downgrade() -> None:
    """Drop the table and, with it, its index. Destructive (see the docstring)."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS coord.registrations")
