"""coord.verification_runs admits the test-verify wrapper

Revision ID: verification_runs_wrapper_admits_test_verify
Revises: fpl_03
Create Date: 2026-12-16

Phase 9 of plan
``2026-11-06-what-the-fleet-records-and-advertises-matches-what-actually-ran``
("The run ledger counts non-Rust runs"). ``fpl_03`` closed the ``wrapper``
vocabulary to the two Rust wrappers (``cargo-guard``, ``cargo-verify``), so a
run of ``qontinui-claude-config/scripts/test-verify.sh`` (the pytest / vitest
wrapper, Phase 2 of the same plan) could never be stored. This revision widens
``verification_runs_wrapper_check`` to admit ``test-verify``, and re-words the two
comments that named only the Rust wrappers (the table's, and a new one on
``wrapper``). Nothing else on the table changes: not the ``outcome``
vocabulary, not any other column or CHECK.

Deploy order - load-bearing
===========================

``fpl_03``'s own design note: widening a closed vocabulary "is a web migration
ordered ahead of the coord deploy that accepts the new value". coord's
``ACCEPTED_WRAPPERS`` (``crates/coord/src/verification_runs.rs``) gains
``test-verify`` in a PR labelled ``coord:downstream-of`` this one, and must
deploy only after this revision is applied. Until then coord answers a
``test-verify`` record with a typed 422, and the client half (still to come)
is not opened until coord serves it.

Downgrade
=========

Narrowing the CHECK back cannot represent a stored ``test-verify`` row, and
deleting fleet run records to make room is data loss nobody asked for. So the
downgrade REFUSES, naming the count, while any such row exists; the operator
decides what happens to them. With none, it restores ``fpl_03``'s CHECK.

Idempotency / authorship posture
================================

* ``DROP CONSTRAINT IF EXISTS`` then ``ADD CONSTRAINT``, so a re-run over an
  applied schema leaves the same widened CHECK. Raw ``op.execute`` with plain
  string literals, the ``coord.*`` house style.
* Hand-written. ``alembic revision --autogenerate`` is never run in this repo
  - served policy ``production-and-cost`` ``alembic-sole-authorship``.

Head resolution
===============

``down_revision = "fpl_03"`` - main's single head at authoring (2026-12-16,
measured with ``scripts/ci/count_alembic_heads.py`` on main 649b22e9a). The
name claims no slot in another plan's ``fpl_*`` series. If ``fpl_04`` (plan
``2026-11-06-coord-verification-runs-carries-no-verdict`` Phase 1, which also
names ``fpl_03`` as its parent) lands first, re-chain onto the live single head
and re-point the ``Revises:`` line above in the same edit. Do not author an
``alembic merge``.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "verification_runs_wrapper_admits_test_verify"
down_revision: str | Sequence[str] | None = "fpl_03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Widen verification_runs_wrapper_check to admit test-verify."""
    op.execute(
        "ALTER TABLE coord.verification_runs "
        "DROP CONSTRAINT IF EXISTS verification_runs_wrapper_check"
    )
    op.execute(
        "ALTER TABLE coord.verification_runs "
        "ADD CONSTRAINT verification_runs_wrapper_check "
        "CHECK (wrapper IN ('cargo-guard', 'cargo-verify', 'test-verify'))"
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.verification_runs.wrapper IS
        'cargo-guard | cargo-verify | test-verify. The fleet verification '
        'wrapper that ran: the two Rust wrappers, or scripts/test-verify.sh '
        '(pytest / vitest). Closed by verification_runs_wrapper_check.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.verification_runs IS
        'One row per verification-wrapper invocation (cargo-guard.sh / '
        'cargo-verify.sh / test-verify.sh) and how it ended. Owned by coord; '
        'append-only.'
        """
    )


def downgrade() -> None:
    """Restore fpl_03's two-wrapper CHECK; refuse while test-verify rows exist."""
    op.execute(
        """
        DO $$
        DECLARE
            n bigint;
        BEGIN
            SELECT count(*) INTO n
              FROM coord.verification_runs
             WHERE wrapper = 'test-verify';
            IF n > 0 THEN
                RAISE EXCEPTION
                    'refusing to downgrade verification_runs_wrapper_admits_test_verify: '
                    '% coord.verification_runs row(s) carry wrapper test-verify, which '
                    'the narrowed CHECK cannot hold; decide their fate first', n;
            END IF;
        END
        $$
        """
    )
    op.execute("COMMENT ON COLUMN coord.verification_runs.wrapper IS NULL")
    # fpl_03's table comment, verbatim.
    op.execute(
        """
        COMMENT ON TABLE coord.verification_runs IS
        'One row per Rust verification-wrapper invocation (cargo-guard.sh / '
        'cargo-verify.sh) and how it ended. Owned by coord; append-only.'
        """
    )
    op.execute(
        "ALTER TABLE coord.verification_runs "
        "DROP CONSTRAINT IF EXISTS verification_runs_wrapper_check"
    )
    op.execute(
        "ALTER TABLE coord.verification_runs "
        "ADD CONSTRAINT verification_runs_wrapper_check "
        "CHECK (wrapper IN ('cargo-guard', 'cargo-verify'))"
    )
