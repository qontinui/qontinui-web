"""coord.machine_dispatch_roles — admit ``testbed``, the new name of ``bench``

Revision ID: mdroles_02
Revises: push_devices_client_build_01
Create Date: 2026-10-10

Amendment 2026-10-10 (A2, A5 Phase A step 2) of plan
``qontinui-dev-notes/plans/2026-10-02-fleet-machine-roles-workhorse-bench-ci-node.md``.
Authored by alembic in ``qontinui-web`` — coord authors zero ``coord.*`` DDL
(served policy ``production-and-cost`` ``alembic-sole-authorship``).

What changes
============

The role a machine holds when coord may send it NOTHING — neither CI nor agent
sessions — was called ``bench``. It is the machine kept empty for hand-driven
UI Bridge testing (``/manual-test-loop``, ``/ux-improve``), and "bench" read as
"idle" or as "where benchmarks run". A2 renames it ``testbed``; its lanes (§D1:
both closed) do not change.

This revision is the EXPAND half of that rename. It widens
``ck_machine_dispatch_roles_dispatch_role`` from
``('workhorse', 'bench', 'ci_node')`` to
``('workhorse', 'testbed', 'ci_node', 'bench')``. The constraint keeps its NAME
— ``mdroles_01`` named it so a later change could replace it by name — and is
dropped and re-added in a single ``ALTER TABLE`` statement, so no moment exists
in which the column is unconstrained.

Why both spellings, and not A6's one-step swap
==============================================

A6 dropped ``'bench'`` in this same step because no row could hold it: no route
had ever written a role. That stopped being true when coord's write route
(qontinui-coord#3015) deployed. On 2026-12-23 coord's dispatch-roles read
served two machines whose stored role is ``bench``, written 2026-10-16. The
one-step CHECK would fail on those rows with a 23514 and stop every later
migration behind it.

It would also order the two repos in a circle. Coord's rename writes
``'testbed'``, so its database tests need this revision first; a CHECK without
``'bench'`` needs coord's rename deployed first, because the running coord
writes ``'bench'``. Admitting both lets this land first and breaks neither.

No row is rewritten, which departs from A5 step 2 as well: ``bench`` and
``testbed`` close the same lanes, and coord's rename parses the stored
``bench`` as ``testbed``. (A data UPDATE would also be refused by coord's
merge-train migration classifier.)

A later CONTRACT revision drops ``'bench'`` (A5 step 5), and it must deal with
the stored rows itself. Once coord parses both spellings as one role, setting
such a machine to ``testbed`` is a no-op that leaves ``bench`` in the row. So
the contract revision either rewrites those rows, after no running coord writes
``bench``, or waits until each machine has been moved through another role.

``coord.machine_dispatch_roles_versions`` is untouched: its ``dispatch_role``
has no value CHECK by design (``mdroles_01``), so history keeps its spelling.
The table COMMENT names both spellings.

Coord's merge-train migration classifier: this revision is NOT auto-safe
=========================================================================

``qontinui-coord`` ``crates/coord/src/pr_merge/migration_classifier.rs``
``classify_sql_statement`` rejects the ``ALTER TABLE`` statement below with
``"destructive DROP inside ALTER TABLE"`` (its ``p.contains(" DROP ")`` arm,
checked before any per-action rule). That is inherent to the change, not to
its spelling: an added CHECK cannot WIDEN the set an existing CHECK still
narrows — ``'testbed'`` is writable only once the old constraint is gone.

Downgrade
=========

Restores the ``mdroles_01`` set and the ``mdroles_01`` comment. It does not
rewrite data: a ``'testbed'`` row makes the downgrade fail with a 23514, which
is the honest answer — the older schema has no spelling for it. A ``'bench'``
row survives both directions.

HAND-AUTHORED; ``alembic revision --autogenerate`` is never run here. Raw,
static, ``coord.``-qualified ``op.execute``; pure DDL, no app imports.
``down_revision`` is re-pointed onto the merged head at land time if another
revision lands first.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "mdroles_02"
down_revision: str | Sequence[str] | None = "push_devices_client_build_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Widen the role CHECK to admit ``testbed`` beside its old name ``bench``."""
    op.execute(
        """
        ALTER TABLE coord.machine_dispatch_roles
            DROP CONSTRAINT IF EXISTS ck_machine_dispatch_roles_dispatch_role,
            ADD CONSTRAINT ck_machine_dispatch_roles_dispatch_role
                CHECK (dispatch_role IN ('workhorse', 'testbed', 'ci_node', 'bench'))
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.machine_dispatch_roles IS
            'Operator-chosen dispatch role per machine: which lanes coord may '
            'dispatch on (workhorse = ci+agent, testbed = none, kept for '
            'hand-driven UI testing, ci_node = ci only). bench is the old '
            'name of testbed: same lanes, kept until coord stops writing it. '
            'No row means unassigned, which behaves as workhorse. Keyed '
            'on the machine (workstation device or un-linked CI host), never '
            'on one coord.devices row. ci_host_name is '
            'unique case-insensitively via the derived machine_key: upsert '
            'with ON CONFLICT ON CONSTRAINT uq_machine_dispatch_roles_machine, '
            'and read with key-shaped predicates (machine_key = ''/'' || '
            'lower(host), or device::text || ''/''). ci_host_name is printable '
            'ASCII only. Not '
            'coord.devices.role, which is what a '
            'process IS and is self-declared. Every write must INSERT the '
            'matching coord.machine_dispatch_roles_versions row in the SAME '
            'transaction, including the first one.'
        """
    )


def downgrade() -> None:
    """Restore the ``mdroles_01`` role set and comment (fails on a testbed row)."""
    op.execute(
        """
        ALTER TABLE coord.machine_dispatch_roles
            DROP CONSTRAINT IF EXISTS ck_machine_dispatch_roles_dispatch_role,
            ADD CONSTRAINT ck_machine_dispatch_roles_dispatch_role
                CHECK (dispatch_role IN ('workhorse', 'bench', 'ci_node'))
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.machine_dispatch_roles IS
            'Operator-chosen dispatch role per machine: which lanes coord may '
            'dispatch on (workhorse = ci+agent, bench = none, ci_node = ci '
            'only). No row means unassigned, which behaves as workhorse. Keyed '
            'on the machine (workstation device or un-linked CI host), never '
            'on one coord.devices row. ci_host_name is '
            'unique case-insensitively via the derived machine_key: upsert '
            'with ON CONFLICT ON CONSTRAINT uq_machine_dispatch_roles_machine, '
            'and read with key-shaped predicates (machine_key = ''/'' || '
            'lower(host), or device::text || ''/''). ci_host_name is printable '
            'ASCII only. Not '
            'coord.devices.role, which is what a '
            'process IS and is self-declared. Every write must INSERT the '
            'matching coord.machine_dispatch_roles_versions row in the SAME '
            'transaction, including the first one.'
        """
    )
