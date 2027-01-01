"""The coord half of the client-portal schema: questions, invitations, requests.

Plan
``qontinui-dev-notes/plans/2026-12-09-business-customers-web-workspace-core.md``
Phase B21, under programme ``2026-12-09-qontinui-for-business-customers``
(decisions D8, D12 and D22). alembic is the only author of ``coord.*`` DDL, so
this file creates what coord's client doors read and write. Web never reads
these tables, so there is no SQLAlchemy model.

What this revision adds
=======================

* ``coord.agent_questions``: ``audience`` admits ``'client'`` beside
  ``'operator'`` and ``'agent'``, plus eight nullable columns that only a
  client question may carry.
* ``coord.client_invitations``: at most one pending row per tenant and email.
* The client-request ledger: ``coord.client_request_submissions`` (one press of
  "Send"), ``coord.client_requests`` (one row per item, uploaded file or goal
  edit) and ``coord.client_request_replies``.
* ``ix_notifications_client_portal``: the keyset index of the client feed.
* ``idx_agent_questions_client_open``: the open client questions of a tenant.

The ledger rules worth knowing
==============================

* A child names its parent by ``(tenant_id, id)``, so a row can never hang under
  another tenant's submission or request.
* Nothing here references ``overview.*``. Coord's rows must not follow the
  lifecycle of web's rows; web proves the screen, capture and file before it
  posts to coord.
* ``CHECK`` accepts NULL as well as true, so every check below whose operands
  can be NULL handles NULL explicitly. For example, a ``target`` without a
  ``type`` is refused, not waved through.
* ``dispatch_state`` defaults to ``'pending'``. Coord's writer (phase A16 of the
  coord plan, not built yet) will write ``'queued'`` explicitly.
* A resend is recognised by ``(tenant_id, author_operator_id, idempotency_key)``,
  and a unique key treats every NULL author as different. The writer must
  therefore refuse a submission whose author it cannot name. The author becomes
  NULL only later, when that operator is deleted.
* An operator who accepted an invitation cannot be deleted while the invitation
  exists. ``SET NULL`` would break the rule that an accepted invitation names who
  accepted it. Offboarding (phase B20) has to allow for this when that person's
  home tenant is another one.

Locking
=======

The first part runs in one transaction under ``lock_timeout = 3s``: a queued
ACCESS EXCLUSIVE request on ``coord.agent_questions`` would block every reader
and writer arriving behind it, so a busy table fails the attempt instead. The
new tables come first and the ALTERs last, to hold that lock briefly. The price:
each foreign key takes SHARE ROW EXCLUSIVE on ``coord.tenants`` or
``coord.operators`` and keeps it until the commit, so writes to those two tables
wait while the ALTER waits for its lock (3s at most). Reads do not. Adding a
nullable column without a default changes only the catalog, and the checks are
added ``NOT VALID``, so nothing scans the table under the lock.

``autocommit_block()`` then commits, and outside a transaction each check is
VALIDATEd (a lock that lets reads and writes through) and the two indexes on
live tables are built ``CONCURRENTLY``. A failed concurrent build leaves an
INVALID index that ``IF NOT EXISTS`` would keep, so an invalid leftover is
dropped first.

If that second part fails, the first is already committed while the version is
not stamped. Every statement is therefore safe to run again.

Downgrade
=========

``downgrade()`` refuses while any table it drops holds a row, or any question
has audience ``'client'``: dropping them would lose what a client wrote, and the
restored two-value check could not hold. It locks the tables before it looks, so
a row cannot arrive between the look and the drop. While it holds them it also
needs ACCESS EXCLUSIVE on ``coord.notifications``, ``coord.tenants`` and
``coord.operators``. Each wait can last 3s with ``coord.agent_questions`` blocked,
and a timeout rolls everything back. That is the cost of staying atomic.

Revision ID: bizclient_01
Revises: project_embed_01
Create Date: 2026-12-28

"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "bizclient_01"
down_revision: str | Sequence[str] | None = "project_embed_01"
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
    """Create the client-portal half of ``coord``. Safe to run again."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    # --- Invitations ------------------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.client_invitations (
            invitation_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id             UUID NOT NULL
                REFERENCES coord.tenants(tenant_id) ON DELETE CASCADE,
            email_normalized      TEXT NOT NULL,
            expires_at            TIMESTAMPTZ NOT NULL,
            created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
            revoked_at            TIMESTAMPTZ,
            accepted_at           TIMESTAMPTZ,
            accepted_operator_id  UUID
                REFERENCES coord.operators(operator_id),
            CONSTRAINT client_invitations_email_normalized_check
                CHECK (email_normalized = lower(btrim(email_normalized))
                       AND email_normalized <> ''),
            CONSTRAINT client_invitations_accepted_operator_check
                CHECK (accepted_at IS NULL OR accepted_operator_id IS NOT NULL),
            CONSTRAINT client_invitations_one_ending_check
                CHECK (accepted_at IS NULL OR revoked_at IS NULL)
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_client_invitations_pending
            ON coord.client_invitations (tenant_id, email_normalized)
            WHERE revoked_at IS NULL AND accepted_at IS NULL
        """
    )
    # A first login knows an email and no tenant.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_invitations_pending_email
            ON coord.client_invitations (email_normalized)
            WHERE revoked_at IS NULL AND accepted_at IS NULL
        """
    )

    # --- The client-request ledger ----------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.client_request_submissions (
            submission_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id           UUID NOT NULL
                REFERENCES coord.tenants(tenant_id) ON DELETE CASCADE,
            author_class        TEXT NOT NULL,
            author_operator_id  UUID
                REFERENCES coord.operators(operator_id) ON DELETE SET NULL,
            idempotency_key     TEXT NOT NULL,
            payload_sha256      TEXT NOT NULL,
            screen_key          TEXT NOT NULL,
            screen_title        TEXT NOT NULL,
            screen_path         TEXT NOT NULL,
            capture_id          UUID NOT NULL,
            viewport            TEXT NOT NULL,
            width               INTEGER NOT NULL,
            height              INTEGER NOT NULL,
            commit_sha          TEXT,
            frame_path          TEXT NOT NULL,
            snapshot_path       TEXT,
            item_count          INTEGER NOT NULL,
            autonomy            TEXT,
            dispatch_state      TEXT NOT NULL DEFAULT 'pending',
            dispatch_reason     TEXT,
            work_unit_slug      TEXT,
            dispatched_at       TIMESTAMPTZ,
            settled_at          TIMESTAMPTZ,
            created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_client_request_submissions_tenant_id
                UNIQUE (tenant_id, submission_id),
            CONSTRAINT uq_client_request_submissions_idempotency
                UNIQUE (tenant_id, author_operator_id, idempotency_key),
            CONSTRAINT client_request_submissions_author_class_check
                CHECK (author_class IN ('client', 'team')),
            CONSTRAINT client_request_submissions_idempotency_key_check
                CHECK (char_length(idempotency_key) BETWEEN 1 AND 100),
            CONSTRAINT client_request_submissions_payload_sha256_check
                CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
            CONSTRAINT client_request_submissions_screen_key_check
                CHECK (char_length(screen_key) <= 80),
            CONSTRAINT client_request_submissions_screen_title_check
                CHECK (char_length(screen_title) <= 80),
            CONSTRAINT client_request_submissions_screen_path_check
                CHECK (char_length(screen_path) <= 300),
            CONSTRAINT client_request_submissions_viewport_check
                CHECK (viewport IN ('desktop', 'phone')),
            CONSTRAINT client_request_submissions_size_check
                CHECK (width BETWEEN 1 AND 10000 AND height BETWEEN 1 AND 10000),
            CONSTRAINT client_request_submissions_commit_sha_check
                CHECK (commit_sha IS NULL OR commit_sha ~ '^[0-9a-f]{7,40}$'),
            CONSTRAINT client_request_submissions_frame_path_check
                CHECK (char_length(frame_path) <= 300),
            CONSTRAINT client_request_submissions_snapshot_path_check
                CHECK (snapshot_path IS NULL OR char_length(snapshot_path) <= 300),
            CONSTRAINT client_request_submissions_item_count_check
                CHECK (item_count BETWEEN 1 AND 10),
            CONSTRAINT client_request_submissions_autonomy_check
                CHECK (autonomy IS NULL
                       OR autonomy IN ('acknowledge', 'plan', 'implement')),
            CONSTRAINT client_request_submissions_dispatch_state_check
                CHECK (dispatch_state IN (
                    'pending', 'queued', 'dispatched', 'held_autonomy',
                    'held_rate', 'held_cap', 'held_no_device', 'failed')),
            CONSTRAINT client_request_submissions_dispatch_reason_check
                CHECK (dispatch_reason IS NULL
                       OR char_length(dispatch_reason) <= 500),
            CONSTRAINT client_request_submissions_work_unit_slug_check
                CHECK (work_unit_slug IS NULL
                       OR char_length(work_unit_slug) <= 200)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_request_submissions_tenant_created
            ON coord.client_request_submissions (tenant_id, created_at)
        """
    )
    # The daily spawn cap counts a tenant's dispatches.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_request_submissions_dispatched
            ON coord.client_request_submissions (tenant_id, dispatched_at)
            WHERE dispatched_at IS NOT NULL
        """
    )
    # The backstop sweep reads what has not been dispatched.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_request_submissions_undispatched
            ON coord.client_request_submissions (tenant_id, dispatch_state)
            WHERE dispatch_state <> 'dispatched'
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.client_requests (
            request_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id            UUID NOT NULL
                REFERENCES coord.tenants(tenant_id) ON DELETE CASCADE,
            kind                 TEXT NOT NULL,
            submission_id        UUID,
            screen_key           TEXT,
            capture_id           UUID,
            target               JSONB,
            body                 TEXT,
            status               TEXT NOT NULL DEFAULT 'open',
            status_note          TEXT,
            work_ref             TEXT,
            resolved_capture_id  UUID,
            version              INTEGER NOT NULL DEFAULT 1,
            author_class         TEXT NOT NULL,
            author_operator_id   UUID
                REFERENCES coord.operators(operator_id) ON DELETE SET NULL,
            file_id              UUID,
            intent_kind          TEXT,
            intent_name          TEXT,
            intent_from_version  INTEGER,
            intent_to_version    INTEGER,
            created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_client_requests_tenant_id
                UNIQUE (tenant_id, request_id),
            CONSTRAINT client_requests_submission_fkey
                FOREIGN KEY (tenant_id, submission_id)
                REFERENCES coord.client_request_submissions
                    (tenant_id, submission_id)
                ON DELETE CASCADE,
            CONSTRAINT client_requests_kind_check
                CHECK (kind IN ('change', 'addition', 'information',
                                'file_provided', 'intent_edit')),
            CONSTRAINT client_requests_status_check
                CHECK (status IN ('open', 'acknowledged', 'planned',
                                  'in_progress', 'done', 'declined')),
            CONSTRAINT client_requests_author_class_check
                CHECK (author_class IN ('client', 'team', 'agent')),
            CONSTRAINT client_requests_screen_key_check
                CHECK (screen_key IS NULL OR char_length(screen_key) <= 80),
            CONSTRAINT client_requests_body_length_check
                CHECK (body IS NULL OR char_length(body) <= 4000),
            CONSTRAINT client_requests_body_required_check
                CHECK (kind NOT IN ('change', 'addition', 'information')
                       OR (body IS NOT NULL AND body <> '')),
            CONSTRAINT client_requests_status_note_check
                CHECK (status_note IS NULL OR char_length(status_note) <= 2000),
            CONSTRAINT client_requests_declined_note_check
                CHECK (status <> 'declined'
                       OR (status_note IS NOT NULL AND btrim(status_note) <> '')),
            CONSTRAINT client_requests_work_ref_check
                CHECK (work_ref IS NULL OR char_length(work_ref) <= 200),
            CONSTRAINT client_requests_target_shape_check
                CHECK (target IS NULL
                       OR (jsonb_typeof(target) = 'object'
                           AND target ->> 'type' IN ('element', 'point', 'area')
                          ) IS TRUE),
            CONSTRAINT client_requests_submission_check
                CHECK (submission_id IS NULL
                       OR (capture_id IS NOT NULL
                           AND target IS NOT NULL
                           AND kind IN ('change', 'addition', 'information'))),
            CONSTRAINT client_requests_target_capture_check
                CHECK (target IS NULL OR capture_id IS NOT NULL),
            CONSTRAINT client_requests_capture_screen_check
                CHECK (capture_id IS NULL OR screen_key IS NOT NULL),
            CONSTRAINT client_requests_file_check
                CHECK ((kind = 'file_provided') = (file_id IS NOT NULL)),
            CONSTRAINT client_requests_intent_check
                CHECK ((kind = 'intent_edit') = (intent_kind IS NOT NULL)
                       AND (kind = 'intent_edit') = (intent_name IS NOT NULL)
                       AND (kind = 'intent_edit') = (intent_to_version IS NOT NULL)
                       AND (kind = 'intent_edit' OR intent_from_version IS NULL))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_client_requests_file
            ON coord.client_requests (tenant_id, file_id)
            WHERE file_id IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_client_requests_intent_version
            ON coord.client_requests
                (tenant_id, intent_kind, intent_name, intent_to_version)
            WHERE kind = 'intent_edit'
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_requests_tenant_status_created
            ON coord.client_requests (tenant_id, status, created_at)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_requests_submission
            ON coord.client_requests (tenant_id, submission_id)
            WHERE submission_id IS NOT NULL
        """
    )
    # The hourly limit counts one person's items.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_requests_author_created
            ON coord.client_requests (author_operator_id, created_at)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.client_request_replies (
            reply_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id           UUID NOT NULL
                REFERENCES coord.tenants(tenant_id) ON DELETE CASCADE,
            request_id          UUID NOT NULL,
            body                TEXT NOT NULL,
            author_class        TEXT NOT NULL,
            author_operator_id  UUID
                REFERENCES coord.operators(operator_id) ON DELETE SET NULL,
            created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_client_request_replies_tenant_id
                UNIQUE (tenant_id, reply_id),
            CONSTRAINT client_request_replies_request_fkey
                FOREIGN KEY (tenant_id, request_id)
                REFERENCES coord.client_requests (tenant_id, request_id)
                ON DELETE CASCADE,
            CONSTRAINT client_request_replies_body_check
                CHECK (char_length(body) BETWEEN 1 AND 4000),
            CONSTRAINT client_request_replies_author_class_check
                CHECK (author_class IN ('client', 'team', 'agent'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_client_request_replies_request_created
            ON coord.client_request_replies (tenant_id, request_id, created_at)
        """
    )

    # --- Client questions -------------------------------------------------
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            ADD COLUMN IF NOT EXISTS default_until_answered TEXT,
            ADD COLUMN IF NOT EXISTS answered_by_class TEXT,
            ADD COLUMN IF NOT EXISTS client_settled_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS client_settlement TEXT,
            ADD COLUMN IF NOT EXISTS superseded_response TEXT,
            ADD COLUMN IF NOT EXISTS superseded_responded_by TEXT,
            ADD COLUMN IF NOT EXISTS outcome_note TEXT,
            ADD COLUMN IF NOT EXISTS outcome_at TIMESTAMPTZ
        """
    )
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            DROP CONSTRAINT IF EXISTS coord_agent_questions_audience_check,
            DROP CONSTRAINT IF EXISTS coord_agent_questions_answered_by_class_check,
            DROP CONSTRAINT IF EXISTS coord_agent_questions_client_settlement_check,
            DROP CONSTRAINT IF EXISTS coord_agent_questions_client_only_check
        """
    )
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            ADD CONSTRAINT coord_agent_questions_audience_check
                CHECK (audience IN ('operator', 'agent', 'client')) NOT VALID,
            ADD CONSTRAINT coord_agent_questions_answered_by_class_check
                CHECK (answered_by_class IS NULL
                       OR answered_by_class IN ('team', 'client')) NOT VALID,
            ADD CONSTRAINT coord_agent_questions_client_settlement_check
                CHECK (client_settlement IS NULL
                       OR client_settlement IN ('confirmed', 'changed')) NOT VALID,
            ADD CONSTRAINT coord_agent_questions_client_only_check
                CHECK (audience = 'client'
                       OR (default_until_answered IS NULL
                           AND answered_by_class IS NULL
                           AND client_settled_at IS NULL
                           AND client_settlement IS NULL
                           AND superseded_response IS NULL
                           AND superseded_responded_by IS NULL
                           AND outcome_note IS NULL
                           AND outcome_at IS NULL)) NOT VALID
        """
    )

    with op.get_context().autocommit_block():
        op.execute(
            """
            ALTER TABLE coord.agent_questions
                VALIDATE CONSTRAINT coord_agent_questions_audience_check
            """
        )
        op.execute(
            """
            ALTER TABLE coord.agent_questions
                VALIDATE CONSTRAINT coord_agent_questions_answered_by_class_check
            """
        )
        op.execute(
            """
            ALTER TABLE coord.agent_questions
                VALIDATE CONSTRAINT coord_agent_questions_client_settlement_check
            """
        )
        op.execute(
            """
            ALTER TABLE coord.agent_questions
                VALIDATE CONSTRAINT coord_agent_questions_client_only_check
            """
        )
        if _index_is_invalid("ix_notifications_client_portal"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS coord.ix_notifications_client_portal"
            )
        # A query that names any subset of these kinds still implies the predicate.
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notifications_client_portal
                ON coord.notifications (occurred_at, notification_id)
                WHERE kind IN ('client_question_asked',
                               'client_answer_needs_confirmation',
                               'client_question_answered',
                               'client_intent_edited',
                               'client_request_received',
                               'client_request_updated')
            """
        )
        if _index_is_invalid("idx_agent_questions_client_open"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS "
                "coord.idx_agent_questions_client_open"
            )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_agent_questions_client_open
                ON coord.agent_questions (tenant_id, created_at)
                WHERE audience = 'client'
                  AND responded_at IS NULL
                  AND withdrawn_at IS NULL
            """
        )


def downgrade() -> None:
    """Drop what ``upgrade()`` added. Refuses while a client's data would be lost."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        LOCK TABLE coord.agent_questions,
                   coord.client_invitations,
                   coord.client_request_submissions,
                   coord.client_requests,
                   coord.client_request_replies
            IN ACCESS EXCLUSIVE MODE
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM coord.agent_questions
                        WHERE audience = 'client') THEN
                RAISE EXCEPTION 'bizclient_01: refusing to downgrade while '
                    'coord.agent_questions holds a client question';
            END IF;
            IF EXISTS (SELECT 1 FROM coord.client_invitations) THEN
                RAISE EXCEPTION 'bizclient_01: refusing to downgrade while '
                    'coord.client_invitations holds a row';
            END IF;
            IF EXISTS (SELECT 1 FROM coord.client_request_replies) THEN
                RAISE EXCEPTION 'bizclient_01: refusing to downgrade while '
                    'coord.client_request_replies holds a row';
            END IF;
            IF EXISTS (SELECT 1 FROM coord.client_requests) THEN
                RAISE EXCEPTION 'bizclient_01: refusing to downgrade while '
                    'coord.client_requests holds a row';
            END IF;
            IF EXISTS (SELECT 1 FROM coord.client_request_submissions) THEN
                RAISE EXCEPTION 'bizclient_01: refusing to downgrade while '
                    'coord.client_request_submissions holds a row';
            END IF;
        END $$
        """
    )
    op.execute("DROP INDEX IF EXISTS coord.idx_agent_questions_client_open")
    op.execute("DROP INDEX IF EXISTS coord.ix_notifications_client_portal")
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            DROP CONSTRAINT IF EXISTS coord_agent_questions_client_only_check,
            DROP CONSTRAINT IF EXISTS coord_agent_questions_client_settlement_check,
            DROP CONSTRAINT IF EXISTS coord_agent_questions_answered_by_class_check,
            DROP CONSTRAINT IF EXISTS coord_agent_questions_audience_check
        """
    )
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            DROP COLUMN IF EXISTS outcome_at,
            DROP COLUMN IF EXISTS outcome_note,
            DROP COLUMN IF EXISTS superseded_responded_by,
            DROP COLUMN IF EXISTS superseded_response,
            DROP COLUMN IF EXISTS client_settlement,
            DROP COLUMN IF EXISTS client_settled_at,
            DROP COLUMN IF EXISTS answered_by_class,
            DROP COLUMN IF EXISTS default_until_answered
        """
    )
    op.execute(
        """
        ALTER TABLE coord.agent_questions
            ADD CONSTRAINT coord_agent_questions_audience_check
                CHECK (audience IN ('operator', 'agent'))
        """
    )
    op.execute("DROP TABLE IF EXISTS coord.client_request_replies")
    op.execute("DROP TABLE IF EXISTS coord.client_requests")
    op.execute("DROP TABLE IF EXISTS coord.client_request_submissions")
    op.execute("DROP TABLE IF EXISTS coord.client_invitations")
