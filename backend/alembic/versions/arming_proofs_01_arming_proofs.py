"""coord.arming_proofs and coord.arming_proof_results - what each arming proof found

Revision ID: arming_proofs_01
Revises: plan_library_14_edge_correction
Create Date: 2026-12-27

Phase 1 of plan
``2026-12-24-test-runs-that-prove-nothing-leave-no-row-the-twin-can-read``
(D1). DDL ONLY. coord's half - ``POST /coord/arming-proofs`` and the counts-only
``GET /coord/arming-proofs/summary`` - is the plan's Phase 2, in qontinui-coord.
The sender is Phase 3, in qontinui-claude-config.

A *proof* is one run of ``arming-record.sh prove``: it runs each declared test
at the head, again with the change's production hunks reverted, and at the head
again. Until now coord learned of a proof only through a pull-request trailer,
which exists for ARMED proofs alone, so an inert or unknown proof left no row.

What this revision stands up
============================

``coord.arming_proofs`` - one row per proof, including one that had nothing to
prove:

* ``client_proof_id`` is minted once by the prover. It is the idempotency key,
  unique per tenant, because the spool is flushed at-least-once.
* ``proof_verdict`` is the prover's own fold. ``symbols`` counts what the record
  declared, ``discharged`` those of class ``none`` and ``results`` the rest, so
  ``results = 0`` marks a proof with nothing to prove, and fewer result rows
  than ``results`` marks one that arrived in part.
* ``base_sha`` is NULL when the prover found no merge-base to revert to (a
  shallow clone, no origin default branch); that proof is kept too.
* ``device_id`` and ``agent_id`` come from the verified credential, never the
  request body. ``session_id`` is the client's claim; NULL means "not proven".
* ``measured_at`` is the prover's clock, ``recorded_at`` is coord's.

``coord.arming_proof_results`` - one row per symbol the prover proved, that is
every symbol of the seven classes other than ``none``:

* ``settled_by`` is the step of the proof that settled the symbol. It stands
  where the prover's free-text reason stood; the reason is never sent.
* ``head_runs`` / ``head_outcome`` describe the runs at the unchanged head,
  ``revert_runs`` / ``revert_outcome`` / ``revert_tier`` the reverted ones. An
  outcome is NULL exactly when nothing ran on that side. ``head_outcome`` is
  the FIRST head run's word, so a row settled by ``rerun`` holds GREEN. A
  reach run and a control run count on neither side.
* ``outcome_copied`` marks a symbol that shared another symbol's proof and did
  not run. Executed outcomes are the rows where it is false.
* ``arming_test`` / ``enters_via`` are NULL where the class declares none (a
  probe-proved symbol). An installed entry
  ``<repo-script>@<installed-abs-path>`` is stored up to the ``@`` only. The
  CHECKs refuse a value that starts as a POSIX absolute, home or drive path,
  and an uncut ``@/`` tail. They are not a full host-path filter: a UNC path, a
  ``file:`` URL or ``@C:/`` passes, and keeping those out is the sender's job.

Design notes
============

* Every closed vocabulary is a CHECK. Widening one is a web migration ordered
  ahead of the coord deploy that accepts the new value.
* ``head_runs`` is 0..2 and ``revert_runs`` 0..6, the most the prover makes.
* The drive-letter arm of the shape CHECKs does not match ``x::``, so a Rust
  test path whose first module is one letter is still accepted.
* The one foreign key is result -> proof, ``ON DELETE CASCADE``: coord prunes
  ``coord.arming_proofs`` by ``recorded_at`` and the results go with it. Nothing
  references ``coord.devices`` or ``coord.sessions``; a row outlives both.
* ``coord_tenant`` / ``coord_tenant_preflight`` get their privileges from
  ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES``; the companion test asserts it.
* Every statement is a static literal under ``IF NOT EXISTS`` / ``IF EXISTS``,
  so a re-run over an applied schema is a no-op. Hand-written: ``alembic
  revision --autogenerate`` is never run in this repo.

Deploy order
============

This revision must be APPLIED in production before the coord image carrying the
door deploys. Until it is, the door must answer a typed 503 and the sender must
keep the record.

``down_revision`` is main's single head at authoring
(``scripts/ci/count_alembic_heads.py``, 2026-12-27). If main moves first,
re-chain onto the live head and re-point ``Revises:`` in the same edit; do not
author an ``alembic merge``.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "arming_proofs_01"
down_revision: str | Sequence[str] | None = "plan_library_14_edge_correction"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create both tables, their CHECKs and their indexes."""
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.arming_proofs (
            id               UUID NOT NULL DEFAULT gen_random_uuid(),
            tenant_id        UUID NOT NULL,
            client_proof_id  UUID NOT NULL,
            repo             TEXT NOT NULL,
            head_sha         TEXT NOT NULL,
            base_sha         TEXT,
            session_id       UUID,
            device_id        UUID,
            agent_id         UUID,
            measured_at      TIMESTAMPTZ NOT NULL,
            proof_verdict    TEXT NOT NULL,
            symbols          INTEGER NOT NULL,
            discharged       INTEGER NOT NULL,
            results          INTEGER NOT NULL,
            recorded_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

            CONSTRAINT arming_proofs_pkey PRIMARY KEY (id),
            CONSTRAINT arming_proofs_repo_length_check
                CHECK (char_length(repo) BETWEEN 1 AND 200),
            CONSTRAINT arming_proofs_head_sha_shape_check
                CHECK (head_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT arming_proofs_base_sha_shape_check
                CHECK (base_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT arming_proofs_proof_verdict_check
                CHECK (proof_verdict IN ('ARMED', 'INERT_OR_VACUOUS', 'UNKNOWN')),
            CONSTRAINT arming_proofs_nonnegative_check
                CHECK (discharged >= 0 AND results >= 0),
            CONSTRAINT arming_proofs_symbols_sum_check
                CHECK (symbols = discharged + results)
        )
        """
    )

    # Idempotency key, and the target of the result table's foreign key.
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS "
        "uq_arming_proofs_tenant_client_proof "
        "ON coord.arming_proofs (tenant_id, client_proof_id)"
    )
    # The retention sweep.
    op.execute(
        "CREATE INDEX IF NOT EXISTS "
        "idx_arming_proofs_recorded_at "
        "ON coord.arming_proofs (recorded_at)"
    )
    # The proofs of one landed head.
    op.execute(
        "CREATE INDEX IF NOT EXISTS "
        "idx_arming_proofs_tenant_repo_head "
        "ON coord.arming_proofs (tenant_id, repo, head_sha)"
    )
    # Per-tenant time-ordered counts.
    op.execute(
        "CREATE INDEX IF NOT EXISTS "
        "idx_arming_proofs_tenant_measured_at "
        "ON coord.arming_proofs (tenant_id, measured_at DESC)"
    )

    op.execute(
        r"""
        CREATE TABLE IF NOT EXISTS coord.arming_proof_results (
            id               UUID NOT NULL DEFAULT gen_random_uuid(),
            tenant_id        UUID NOT NULL,
            client_proof_id  UUID NOT NULL,
            position         INTEGER NOT NULL,
            seam_class       TEXT NOT NULL,
            arming_test      TEXT,
            enters_via       TEXT,
            verdict          TEXT NOT NULL,
            settled_by       TEXT NOT NULL,
            head_outcome     TEXT,
            head_runs        INTEGER NOT NULL,
            revert_outcome   TEXT,
            revert_runs      INTEGER NOT NULL,
            revert_tier      TEXT,
            outcome_copied   BOOLEAN NOT NULL,

            CONSTRAINT arming_proof_results_pkey PRIMARY KEY (id),
            CONSTRAINT arming_proof_results_proof_fkey
                FOREIGN KEY (tenant_id, client_proof_id)
                REFERENCES coord.arming_proofs (tenant_id, client_proof_id)
                ON DELETE CASCADE,
            CONSTRAINT arming_proof_results_position_check
                CHECK (position >= 0),
            CONSTRAINT arming_proof_results_seam_class_check
                CHECK (seam_class IN (
                    'gate',
                    'sentinel',
                    'sweep_narrowing',
                    'convention',
                    'detect_deliver',
                    'counter',
                    'library'
                )),
            CONSTRAINT arming_proof_results_verdict_check
                CHECK (verdict IN ('ARMED', 'INERT_OR_VACUOUS', 'UNKNOWN')),
            CONSTRAINT arming_proof_results_settled_by_check
                CHECK (settled_by IN (
                    'counter',
                    'probe',
                    'library',
                    'setup',
                    'reach',
                    'static',
                    'head',
                    'control',
                    'no_production_hunk',
                    'revert',
                    'rerun',
                    'error'
                )),
            CONSTRAINT arming_proof_results_head_outcome_check
                CHECK (head_outcome IN (
                    'GREEN', 'RED', 'RED_BY_COMPILE', 'NOT_ONE', 'UNAVAILABLE'
                )),
            CONSTRAINT arming_proof_results_revert_outcome_check
                CHECK (revert_outcome IN (
                    'GREEN', 'RED', 'RED_BY_COMPILE', 'NOT_ONE', 'UNAVAILABLE'
                )),
            CONSTRAINT arming_proof_results_revert_tier_check
                CHECK (revert_tier IN ('plain', 'd', 'e')),
            CONSTRAINT arming_proof_results_head_runs_check
                CHECK (head_runs BETWEEN 0 AND 2),
            CONSTRAINT arming_proof_results_revert_runs_check
                CHECK (revert_runs BETWEEN 0 AND 6),
            CONSTRAINT arming_proof_results_head_outcome_iff_runs_check
                CHECK ((head_outcome IS NULL) = (head_runs = 0)),
            CONSTRAINT arming_proof_results_revert_outcome_iff_runs_check
                CHECK ((revert_outcome IS NULL) = (revert_runs = 0)),
            CONSTRAINT arming_proof_results_revert_tier_iff_runs_check
                CHECK ((revert_tier IS NULL) = (revert_runs = 0)),
            CONSTRAINT arming_proof_results_arming_test_bytes_check
                CHECK (octet_length(arming_test) BETWEEN 1 AND 300),
            CONSTRAINT arming_proof_results_enters_via_bytes_check
                CHECK (octet_length(enters_via) BETWEEN 1 AND 300),
            CONSTRAINT arming_proof_results_arming_test_shape_check
                CHECK (arming_test !~ '^[/~]'
                       AND arming_test !~ '^[A-Za-z]:([^:]|$)'
                       AND arming_test !~ '@/'
                       AND arming_test !~ '[\n\v\f\r\u0085\u2028\u2029]'),
            CONSTRAINT arming_proof_results_enters_via_shape_check
                CHECK (enters_via !~ '^[/~]'
                       AND enters_via !~ '^[A-Za-z]:([^:]|$)'
                       AND enters_via !~ '@/'
                       AND enters_via !~ '[\n\v\f\r\u0085\u2028\u2029]')
        )
        """
    )

    # Idempotency key for one result; its prefix also serves the cascade.
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS "
        "uq_arming_proof_results_tenant_proof_position "
        "ON coord.arming_proof_results (tenant_id, client_proof_id, position)"
    )

    op.execute(
        """
        COMMENT ON TABLE coord.arming_proofs IS
        'One row per arming proof (arming-record.sh prove), including a proof '
        'with nothing to prove. Evidence for its own head_sha and no other. '
        'Owned by coord: rows are never updated, and are pruned by recorded_at.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.arming_proofs.results IS
        'Symbols the prover proved (symbols minus discharged). 0 = nothing to '
        'prove; more than the result rows held = the proof arrived in part.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.arming_proof_results IS
        'One row per symbol an arming proof proved. Deleted with its proof.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.arming_proof_results.settled_by IS
        'The step of the proof that settled this symbol. Read it before the '
        'verdict: INERT_OR_VACUOUS shows an inert test only where '
        'revert_outcome is GREEN. Count every other such row apart by this '
        'column, never as an inert test.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.arming_proof_results.head_outcome IS
        'What the first run at the unchanged head did. A row settled by rerun '
        'holds GREEN: the second head run was the one that differed. '
        'head_runs counts neither reach runs nor control runs.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.arming_proof_results.revert_outcome IS
        'What the last reverted run did; revert_tier names the tree it ran on. '
        'NULL exactly when revert_runs = 0. RED_BY_COMPILE reads as unknown: '
        'the test did not run without the change.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.arming_proof_results.outcome_copied IS
        'True when this symbol shared another symbol''s proof and did not run '
        'itself. Count executed outcomes over the rows where it is false.'
        """
    )


def downgrade() -> None:
    """Drop the results, then the proofs (indexes and CHECKs go with them)."""
    op.execute("DROP TABLE IF EXISTS coord.arming_proof_results")
    op.execute("DROP TABLE IF EXISTS coord.arming_proofs")
