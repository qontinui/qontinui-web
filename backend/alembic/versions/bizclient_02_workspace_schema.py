"""The web half of the client-portal schema: account scope, authorship, screens, push.

Plan
``qontinui-dev-notes/plans/2026-12-09-business-customers-web-workspace-core.md``
Phase B1, under programme ``2026-12-09-qontinui-for-business-customers``
(decisions D13, D21, D22 and OR-1). ``bizclient_01`` is the coord half. Later
phases read and write these tables without adding columns, so every column below
is an interface they build on.

Columns added to existing tables
================================

* ``auth.users.account_scope`` (``full`` | ``workspace``): a ``workspace``
  account reaches only the customer workspace.
* ``overview.files``: ``note``, ``uploaded_by_class``, ``uploaded_by_user_id``,
  ``coord_request_id`` (the coord ``file_provided`` row; no foreign key, coord's
  rows keep their own lifecycle) and ``version``. A file has NO status here: its
  follow-through lives on its coord row.
* ``overview.change_log.actor_class``, ``overview.pages.created_by_class`` and
  ``updated_by_class``, ``overview.page_versions.created_by_class``. NULL means
  written before clients could write. Nothing is backfilled.

New tables
==========

``created_at`` and ``updated_at`` are row times and are not repeated below.

* ``overview.screens``: one main page of the product. ``id``, ``tenant_id``,
  ``key``, ``title``, ``path``, ``description``, ``sort_order``, ``archived``.
* ``overview.screen_captures``: one published image of a screen. ``id``,
  ``tenant_id``, ``screen_id``, ``viewport``, ``width``, ``height``;
  ``is_current`` marks at most one capture per screen and viewport;
  ``frame_sha256`` names the image in ``web.image_assets``. The optional element
  map is ``snapshot_sha256`` with ``snapshot_storage_key`` and
  ``snapshot_element_count``, or else ``snapshot_unavailable_reason``.
  ``reading_digest`` and ``reading_digest_basis`` come together. ``commit_sha``
  is known, or ``commit_sha_unknown_reason`` says why not. ``origin``, ``run_id``
  and ``captured_at`` say where, in which run and when it was taken.
* ``overview.client_event_cursors``: how far coord's client event feed has been
  read. ``stream`` (one exists, so at most one row does), ``cursor``,
  ``advanced_at``.
* ``overview.client_event_intake``: one row per coord event. ``notification_id``,
  ``tenant_id``, ``kind``, ``source``, ``occurred_at``, the ``routing`` decided
  for it and ``routed_at``. ``detail`` is kept so an event whose recipients could
  not be read can be routed again.
* ``overview.client_deliveries``: one message to one person. ``id``,
  ``tenant_id``, ``kind``, ``recipient_user_id``, ``channel``, ``url``;
  ``source`` and ``source_ref`` say what caused it; ``collapse_id`` replaces an
  earlier message on the device. ``status``, ``attempts``, ``last_attempt_at``,
  ``sent_at``, ``receipts_checked_at`` and ``detail`` follow the sending.
  ``tickets`` never holds a push token.
* ``overview.team_digest_items``: what the next team digest will mention. ``id``,
  ``tenant_id``, ``kind``, ``ref``, ``url``; ``digested_at`` and ``digest_ref``
  say which digest it went out in.
* ``overview.client_event_outbox``: a web event still to be forwarded to coord
  (``coord_state``) or pushed (``push_state``). ``id``, ``tenant_id``, ``event``,
  ``ref_key``, ``actor_user_id``, ``actor_operator_id``; ``not_before`` delays
  it; ``attempts`` and ``last_attempt_at`` count the tries; ``coord_ref`` is what
  coord answered. ``push_state`` is a closed list without a word for "nobody to
  tell" or "recipients unreadable", so ``push_detail`` carries that reason.
* ``overview.client_settings``: ``tenant_id``, ``hidden_sections``,
  ``contact_name``, ``contact_email``, ``request_autonomy``, ``version``,
  ``updated_by_user_id``.
* ``overview.workspace_seen``: how far (``seen_through``) a person (``user_id``)
  has seen a ``surface`` of ``tenant_id``.
* ``overview.client_invitations``: the ledger of invited clients; ``id`` is the
  member id. ``tenant_id``, ``email``, ``full_name``, ``status``; ``token_hash``
  (the token itself is not stored) and ``expires_at``; ``coord_invitation_id``
  and ``coord_recorded_at`` for coord's copy; ``invited_by_user_id``,
  ``invited_at``; ``accepted_user_id``, ``accepted_at``, ``operator_id``;
  ``revoked_by_user_id``, ``revoked_at``; ``version``.
* ``overview.business_readiness``: the last recorded readiness checks.
  ``tenant_id``, ``checks``, ``acceptance_verification_id``, ``recorded_at``,
  ``recorded_by_user_id``, ``recorded_by_device``. Whether a project is ready is
  computed by the reader, never stored.

There is no ``overview.client_requests`` table: ``coord.client_requests`` is the
one ledger of requests.

A reference to a row of the same tenant uses ``(tenant_id, id)``, so a capture
can never hang under another tenant's screen or image.

Locking
=======

A request reads ``auth.users`` first and the overview tables after it, in one
transaction. A migration that held one of those tables while waiting for another
could deadlock with it. So ``upgrade()`` is several transactions, and each one
locks one live table:

1. the new tables that do not refer to a user (locks ``web.image_assets``
   against writes);
2. ``overview.files``, ``pages``, ``page_versions`` and ``change_log``, each on its
   own;
3. ``auth.users``, then the foreign key on ``overview.files`` and the new tables
   that refer to a user. This is the order a request locks in.

Each runs under ``lock_timeout = 3s``, so a busy table fails the attempt instead
of queueing every login behind it. ``autocommit_block()`` commits; the setting
ends with the transaction and is made again for the next one.

New constraints on existing tables are added ``NOT VALID``: even for a new column
that is all NULL, Postgres would otherwise read every row under an exclusive lock.
They are VALIDATEd after the commit, which lets reads and writes continue. The
index on ``overview.change_log`` is built ``CONCURRENTLY``. A failed build leaves
an INVALID index that ``IF NOT EXISTS`` would keep, so an invalid leftover is
dropped first.

If a later part fails, the earlier ones are committed while the version is not
stamped, so every statement is safe to run again.

Downgrade
=========

``downgrade()`` refuses while a table it drops holds a row, an account has scope
``workspace``, or an authorship column names a client.

Revision ID: bizclient_02
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2026-12-28

"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "bizclient_02"
down_revision: str | Sequence[str] | None = "coord_hooks_04_drop_attempt_audits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _index_is_invalid(index_name: str) -> bool:
    """True when ``overview.<index_name>`` exists and is INVALID (a failed build)."""
    return bool(
        op.get_bind()
        .execute(
            text(
                """
                SELECT NOT i.indisvalid
                  FROM pg_index i
                  JOIN pg_class c ON c.oid = i.indexrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'overview' AND c.relname = :idx
                """
            ),
            {"idx": index_name},
        )
        .scalar()
    )


def upgrade() -> None:
    """Create the web half of the client portal. Safe to run again."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    # --- Screens ----------------------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.screens (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            key text NOT NULL,
            title text NOT NULL,
            path text NOT NULL,
            description text NOT NULL DEFAULT '',
            sort_order integer NOT NULL DEFAULT 0,
            archived boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT uq_overview_screens_tenant_id UNIQUE (tenant_id, id),
            CONSTRAINT uq_overview_screens_key UNIQUE (tenant_id, key),
            CONSTRAINT ck_overview_screens_key
                CHECK (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
                       AND char_length(key) <= 80),
            CONSTRAINT ck_overview_screens_title
                CHECK (char_length(title) BETWEEN 1 AND 80),
            CONSTRAINT ck_overview_screens_path
                CHECK (path LIKE '/%' AND char_length(path) <= 300),
            CONSTRAINT ck_overview_screens_description
                CHECK (char_length(description) <= 280),
            CONSTRAINT ck_overview_screens_sort_order
                CHECK (sort_order BETWEEN 0 AND 9999)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.screen_captures (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            screen_id uuid NOT NULL,
            viewport text NOT NULL,
            width integer NOT NULL,
            height integer NOT NULL,
            is_current boolean NOT NULL DEFAULT true,
            frame_sha256 text NOT NULL,
            snapshot_sha256 text,
            snapshot_storage_key text,
            snapshot_element_count integer,
            snapshot_unavailable_reason text,
            reading_digest text,
            reading_digest_basis text,
            commit_sha text,
            commit_sha_unknown_reason text,
            origin text NOT NULL,
            run_id text NOT NULL,
            captured_at timestamptz NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT uq_overview_screen_captures_tenant_id UNIQUE (tenant_id, id),
            CONSTRAINT fk_overview_screen_captures_screen
                FOREIGN KEY (tenant_id, screen_id)
                REFERENCES overview.screens (tenant_id, id) ON DELETE CASCADE,
            CONSTRAINT fk_overview_screen_captures_frame
                FOREIGN KEY (tenant_id, frame_sha256)
                REFERENCES web.image_assets (tenant_id, sha256) ON DELETE RESTRICT,
            CONSTRAINT ck_overview_screen_captures_viewport
                CHECK (viewport IN ('desktop', 'phone')),
            CONSTRAINT ck_overview_screen_captures_size
                CHECK (width BETWEEN 1 AND 10000 AND height BETWEEN 1 AND 10000),
            CONSTRAINT ck_overview_screen_captures_frame_sha256
                CHECK (frame_sha256 ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_overview_screen_captures_snapshot_pair
                CHECK ((snapshot_sha256 IS NULL) = (snapshot_storage_key IS NULL)),
            CONSTRAINT ck_overview_screen_captures_snapshot_sha256
                CHECK (snapshot_sha256 IS NULL
                       OR snapshot_sha256 ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_overview_screen_captures_element_count
                CHECK (snapshot_element_count IS NULL
                       OR (snapshot_element_count >= 0
                           AND snapshot_sha256 IS NOT NULL)),
            CONSTRAINT ck_overview_screen_captures_unavailable_reason
                CHECK (snapshot_unavailable_reason IS NULL
                       OR (char_length(snapshot_unavailable_reason) <= 200
                           AND snapshot_sha256 IS NULL)),
            CONSTRAINT ck_overview_screen_captures_reading_pair
                CHECK ((reading_digest IS NULL) = (reading_digest_basis IS NULL)),
            CONSTRAINT ck_overview_screen_captures_reading_digest
                CHECK (reading_digest IS NULL
                       OR (reading_digest ~ '^[0-9a-f]{64}$'
                           AND char_length(reading_digest_basis) <= 40)),
            CONSTRAINT ck_overview_screen_captures_commit_known_or_reason
                CHECK ((commit_sha IS NULL) <> (commit_sha_unknown_reason IS NULL)),
            CONSTRAINT ck_overview_screen_captures_commit_sha
                CHECK (commit_sha IS NULL OR commit_sha ~ '^[0-9a-f]{7,40}$'),
            CONSTRAINT ck_overview_screen_captures_commit_reason
                CHECK (commit_sha_unknown_reason IS NULL
                       OR char_length(commit_sha_unknown_reason) <= 200),
            CONSTRAINT ck_overview_screen_captures_origin
                CHECK (char_length(origin) <= 500),
            CONSTRAINT ck_overview_screen_captures_run_id
                CHECK (run_id ~ '^[A-Za-z0-9._:-]{1,100}$')
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_overview_screen_captures_current
            ON overview.screen_captures (tenant_id, screen_id, viewport)
            WHERE is_current
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_screen_captures_history
            ON overview.screen_captures
                (tenant_id, screen_id, viewport, captured_at)
        """
    )
    # Deleting an image looks for the captures that still show it.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_screen_captures_frame
            ON overview.screen_captures (tenant_id, frame_sha256)
        """
    )

    # --- Events from coord ------------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.client_event_cursors (
            stream text PRIMARY KEY DEFAULT 'coord_client_events',
            cursor text,
            advanced_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT ck_overview_client_event_cursors_stream
                CHECK (stream = 'coord_client_events')
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.client_event_intake (
            notification_id uuid PRIMARY KEY,
            tenant_id uuid NOT NULL,
            kind text NOT NULL,
            source text,
            occurred_at timestamptz NOT NULL,
            detail jsonb NOT NULL DEFAULT '{}'::jsonb,
            routing text NOT NULL,
            routed_at timestamptz NOT NULL DEFAULT now(),
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT ck_overview_client_event_intake_routing
                CHECK (routing IN (
                    'routed', 'queued_team_digest', 'no_recipients',
                    'unknown_recipients', 'malformed_detail', 'unknown_kind',
                    'before_intake_start'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_client_event_intake_reroute
            ON overview.client_event_intake (occurred_at)
            WHERE routing = 'unknown_recipients'
        """
    )
    # A project's activity feed, newest first.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_client_event_intake_feed
            ON overview.client_event_intake
                (tenant_id, occurred_at, notification_id)
        """
    )

    # --- What the team is told --------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.team_digest_items (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            kind text NOT NULL,
            ref text NOT NULL,
            url text,
            created_at timestamptz NOT NULL DEFAULT now(),
            digested_at timestamptz,
            digest_ref uuid,
            CONSTRAINT uq_overview_team_digest_items
                UNIQUE (tenant_id, kind, ref),
            CONSTRAINT ck_overview_team_digest_items_digested
                CHECK ((digested_at IS NULL) = (digest_ref IS NULL))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_team_digest_items_waiting
            ON overview.team_digest_items (tenant_id, created_at)
            WHERE digested_at IS NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_team_digest_items_digested
            ON overview.team_digest_items (tenant_id, digested_at, digest_ref)
            WHERE digested_at IS NOT NULL
        """
    )

    # Commit, which releases web.image_assets before the next table is locked.
    with op.get_context().autocommit_block():
        pass

    # --- Who wrote what: one table per transaction -------------------------
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE overview.files
            ADD COLUMN IF NOT EXISTS note text,
            ADD COLUMN IF NOT EXISTS uploaded_by_class text,
            ADD COLUMN IF NOT EXISTS uploaded_by_user_id uuid,
            ADD COLUMN IF NOT EXISTS coord_request_id uuid,
            ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
            DROP CONSTRAINT IF EXISTS ck_overview_files_note,
            DROP CONSTRAINT IF EXISTS ck_overview_files_uploaded_by_class,
            ADD CONSTRAINT ck_overview_files_note
                CHECK (note IS NULL OR char_length(note) <= 4000) NOT VALID,
            ADD CONSTRAINT ck_overview_files_uploaded_by_class
                CHECK (uploaded_by_class IN ('team', 'client', 'agent')) NOT VALID
        """
    )
    with op.get_context().autocommit_block():
        op.execute(
            """
            ALTER TABLE overview.files
                VALIDATE CONSTRAINT ck_overview_files_note,
                VALIDATE CONSTRAINT ck_overview_files_uploaded_by_class
            """
        )

    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE overview.pages
            ADD COLUMN IF NOT EXISTS created_by_class text,
            ADD COLUMN IF NOT EXISTS updated_by_class text,
            DROP CONSTRAINT IF EXISTS ck_overview_pages_created_by_class,
            DROP CONSTRAINT IF EXISTS ck_overview_pages_updated_by_class,
            ADD CONSTRAINT ck_overview_pages_created_by_class
                CHECK (created_by_class IN ('team', 'client', 'agent')) NOT VALID,
            ADD CONSTRAINT ck_overview_pages_updated_by_class
                CHECK (updated_by_class IN ('team', 'client', 'agent')) NOT VALID
        """
    )
    with op.get_context().autocommit_block():
        op.execute(
            """
            ALTER TABLE overview.pages
                VALIDATE CONSTRAINT ck_overview_pages_created_by_class,
                VALIDATE CONSTRAINT ck_overview_pages_updated_by_class
            """
        )

    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE overview.page_versions
            ADD COLUMN IF NOT EXISTS created_by_class text,
            DROP CONSTRAINT IF EXISTS ck_overview_page_versions_created_by_class,
            ADD CONSTRAINT ck_overview_page_versions_created_by_class
                CHECK (created_by_class IN ('team', 'client', 'agent')) NOT VALID
        """
    )
    with op.get_context().autocommit_block():
        op.execute(
            """
            ALTER TABLE overview.page_versions
                VALIDATE CONSTRAINT ck_overview_page_versions_created_by_class
            """
        )

    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE overview.change_log
            ADD COLUMN IF NOT EXISTS actor_class text,
            DROP CONSTRAINT IF EXISTS ck_overview_change_log_actor_class,
            ADD CONSTRAINT ck_overview_change_log_actor_class
                CHECK (actor_class IN ('team', 'client', 'agent', 'system'))
                NOT VALID
        """
    )
    with op.get_context().autocommit_block():
        op.execute(
            """
            ALTER TABLE overview.change_log
                VALIDATE CONSTRAINT ck_overview_change_log_actor_class
            """
        )
        if _index_is_invalid("ix_overview_change_log_client"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS "
                "overview.ix_overview_change_log_client"
            )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_overview_change_log_client
                ON overview.change_log (tenant_id, actor_user_id)
                WHERE actor_class = 'client'
            """
        )

    # --- auth.users, then everything that refers to it ----------------------
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE auth.users
            ADD COLUMN IF NOT EXISTS account_scope text NOT NULL DEFAULT 'full',
            DROP CONSTRAINT IF EXISTS ck_users_account_scope,
            ADD CONSTRAINT ck_users_account_scope
                CHECK (account_scope IN ('full', 'workspace')) NOT VALID
        """
    )
    op.execute(
        """
        ALTER TABLE overview.files
            DROP CONSTRAINT IF EXISTS fk_overview_files_uploaded_by_user,
            ADD CONSTRAINT fk_overview_files_uploaded_by_user
                FOREIGN KEY (uploaded_by_user_id)
                REFERENCES auth.users (id) ON DELETE SET NULL NOT VALID
        """
    )

    # --- Messages to people -----------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.client_deliveries (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            source text NOT NULL,
            source_ref text NOT NULL,
            kind text NOT NULL,
            recipient_user_id uuid NOT NULL
                REFERENCES auth.users (id) ON DELETE CASCADE,
            channel text NOT NULL,
            url text NOT NULL,
            collapse_id text,
            status text NOT NULL DEFAULT 'pending',
            attempts integer NOT NULL DEFAULT 0,
            tickets jsonb NOT NULL DEFAULT '[]'::jsonb,
            detail text,
            last_attempt_at timestamptz,
            sent_at timestamptz,
            receipts_checked_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT uq_overview_client_deliveries_recipient
                UNIQUE (tenant_id, source, source_ref, recipient_user_id, channel),
            CONSTRAINT ck_overview_client_deliveries_source
                CHECK (source IN ('coord_event', 'web_outbox', 'team_digest')),
            CONSTRAINT ck_overview_client_deliveries_channel
                CHECK (channel IN ('push', 'email')),
            CONSTRAINT ck_overview_client_deliveries_status
                CHECK (status IN (
                    'pending', 'accepted', 'failed', 'delivered', 'sent',
                    'not_sent', 'cancelled', 'cancelled_not_member',
                    'suppressed_acceptance_tenant')),
            CONSTRAINT ck_overview_client_deliveries_collapse_id
                CHECK (collapse_id IS NULL OR octet_length(collapse_id) <= 64),
            CONSTRAINT ck_overview_client_deliveries_attempts
                CHECK (attempts >= 0),
            CONSTRAINT ck_overview_client_deliveries_tickets
                CHECK (jsonb_typeof(tickets) = 'array')
        )
        """
    )
    # What the sender still owes: a send, or a receipt.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_client_deliveries_open
            ON overview.client_deliveries (status, created_at)
            WHERE status IN ('pending', 'accepted')
        """
    )
    # Cancelling one person's messages, and deleting that person.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_client_deliveries_recipient
            ON overview.client_deliveries (recipient_user_id, tenant_id)
        """
    )
    # --- Events from web --------------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.client_event_outbox (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            event text NOT NULL,
            ref_key text NOT NULL,
            actor_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
            actor_operator_id uuid,
            not_before timestamptz NOT NULL DEFAULT now(),
            coord_state text NOT NULL,
            push_state text NOT NULL,
            push_detail text,
            attempts integer NOT NULL DEFAULT 0,
            coord_ref text,
            last_attempt_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT ck_overview_client_event_outbox_event
                CHECK (event IN ('file_provided', 'screens_published')),
            CONSTRAINT ck_overview_client_event_outbox_coord_state
                CHECK (coord_state IN (
                    'pending', 'sent', 'unsupported', 'disabled', 'failed',
                    'expired', 'refused', 'file_gone', 'not_applicable')),
            CONSTRAINT ck_overview_client_event_outbox_push_state
                CHECK (push_state IN (
                    'pending', 'queued', 'not_applicable', 'done')),
            CONSTRAINT ck_overview_client_event_outbox_attempts
                CHECK (attempts >= 0),
            CONSTRAINT ck_overview_client_event_outbox_coord_ref
                CHECK (coord_ref IS NULL OR char_length(coord_ref) <= 100),
            CONSTRAINT ck_overview_client_event_outbox_push_detail
                CHECK (push_detail IS NULL OR char_length(push_detail) <= 200)
        )
        """
    )
    # Repeated events coalesce onto the one row that is still pending.
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_overview_client_event_outbox_pending
            ON overview.client_event_outbox (tenant_id, event, ref_key)
            WHERE coord_state = 'pending' OR push_state = 'pending'
        """
    )
    # A file's state is read off its newest row.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_client_event_outbox_ref
            ON overview.client_event_outbox
                (tenant_id, event, ref_key, created_at)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_overview_client_event_outbox_due
            ON overview.client_event_outbox (not_before)
            WHERE coord_state IN ('pending', 'unsupported', 'disabled', 'failed')
               OR push_state IN ('pending', 'queued')
        """
    )

    # --- A project's client settings, and who its clients are ---------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.client_settings (
            tenant_id uuid PRIMARY KEY,
            hidden_sections text[] NOT NULL DEFAULT '{}'::text[],
            contact_name text,
            contact_email text,
            request_autonomy text NOT NULL DEFAULT 'implement',
            version integer NOT NULL DEFAULT 1,
            updated_by_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT ck_overview_client_settings_hidden_sections
                CHECK (hidden_sections <@ ARRAY[
                    'summary', 'objectives', 'timeline', 'costs', 'team',
                    'documents', 'wiki', 'risks', 'diagrams', 'slides']::text[]),
            CONSTRAINT ck_overview_client_settings_contact_name
                CHECK (contact_name IS NULL OR char_length(contact_name) <= 200),
            CONSTRAINT ck_overview_client_settings_contact_email
                CHECK (contact_email IS NULL OR char_length(contact_email) <= 320),
            CONSTRAINT ck_overview_client_settings_request_autonomy
                CHECK (request_autonomy IN ('acknowledge', 'plan', 'implement'))
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.workspace_seen (
            tenant_id uuid NOT NULL,
            user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
            surface text NOT NULL,
            seen_through timestamptz NOT NULL,
            CONSTRAINT pk_overview_workspace_seen
                PRIMARY KEY (tenant_id, user_id, surface),
            CONSTRAINT ck_overview_workspace_seen_surface
                CHECK (surface IN ('home', 'questions', 'screens', 'goals',
                                   'files', 'requests'))
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.client_invitations (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            email text NOT NULL,
            full_name text NOT NULL,
            status text NOT NULL,
            token_hash text,
            expires_at timestamptz,
            coord_invitation_id uuid,
            coord_recorded_at timestamptz,
            invited_by_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
            invited_at timestamptz NOT NULL DEFAULT now(),
            accepted_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
            accepted_at timestamptz,
            operator_id uuid,
            revoked_by_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
            revoked_at timestamptz,
            version integer NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT uq_overview_client_invitations_tenant_id
                UNIQUE (tenant_id, id),
            CONSTRAINT uq_overview_client_invitations_token_hash
                UNIQUE (token_hash),
            CONSTRAINT ck_overview_client_invitations_email
                CHECK (email = lower(btrim(email))
                       AND char_length(email) BETWEEN 1 AND 320),
            CONSTRAINT ck_overview_client_invitations_full_name
                CHECK (char_length(full_name) BETWEEN 1 AND 200),
            CONSTRAINT ck_overview_client_invitations_status
                CHECK (status IN ('invited', 'awaiting_account', 'active',
                                  'revoked')),
            CONSTRAINT ck_overview_client_invitations_token_hash
                CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_overview_client_invitations_invited
                CHECK (status <> 'invited'
                       OR (token_hash IS NOT NULL AND expires_at IS NOT NULL)),
            CONSTRAINT ck_overview_client_invitations_active
                CHECK (status <> 'active'
                       OR (accepted_at IS NOT NULL AND operator_id IS NOT NULL))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_overview_client_invitations_live
            ON overview.client_invitations (tenant_id, email)
            WHERE status <> 'revoked'
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.business_readiness (
            tenant_id uuid PRIMARY KEY,
            checks jsonb NOT NULL,
            acceptance_verification_id text,
            recorded_at timestamptz NOT NULL DEFAULT now(),
            recorded_by_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
            recorded_by_device uuid,
            CONSTRAINT ck_overview_business_readiness_checks
                CHECK (jsonb_typeof(checks) = 'array'),
            CONSTRAINT ck_overview_business_readiness_acceptance
                CHECK (acceptance_verification_id IS NULL
                       OR char_length(acceptance_verification_id) <= 100)
        )
        """
    )

    with op.get_context().autocommit_block():
        op.execute("ALTER TABLE auth.users VALIDATE CONSTRAINT ck_users_account_scope")
        op.execute(
            """
            ALTER TABLE overview.files
                VALIDATE CONSTRAINT fk_overview_files_uploaded_by_user
            """
        )


def downgrade() -> None:
    """Drop what ``upgrade()`` added. Refuses while a client's data would be lost."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        LOCK TABLE auth.users,
                   overview.files,
                   overview.pages,
                   overview.page_versions,
                   overview.change_log,
                   overview.screens,
                   overview.screen_captures,
                   overview.client_event_cursors,
                   overview.client_event_intake,
                   overview.client_deliveries,
                   overview.team_digest_items,
                   overview.client_event_outbox,
                   overview.client_settings,
                   overview.workspace_seen,
                   overview.client_invitations,
                   overview.business_readiness
            IN ACCESS EXCLUSIVE MODE
        """
    )
    op.execute(
        """
        DO $$
        DECLARE
            dropped text;
            held boolean;
        BEGIN
            FOREACH dropped IN ARRAY ARRAY[
                'screens', 'screen_captures', 'client_event_cursors',
                'client_event_intake', 'client_deliveries', 'team_digest_items',
                'client_event_outbox', 'client_settings', 'workspace_seen',
                'client_invitations', 'business_readiness']
            LOOP
                EXECUTE format('SELECT EXISTS (SELECT 1 FROM overview.%I)', dropped)
                    INTO held;
                IF held THEN
                    RAISE EXCEPTION 'bizclient_02: refusing to downgrade while '
                        'overview.% holds a row', dropped;
                END IF;
            END LOOP;
            IF EXISTS (SELECT 1 FROM auth.users
                        WHERE account_scope = 'workspace') THEN
                RAISE EXCEPTION 'bizclient_02: refusing to downgrade while '
                    'auth.users holds a workspace account';
            END IF;
            IF EXISTS (SELECT 1 FROM overview.files
                        WHERE uploaded_by_class = 'client') THEN
                RAISE EXCEPTION 'bizclient_02: refusing to downgrade while '
                    'overview.files holds a client file';
            END IF;
            IF EXISTS (SELECT 1 FROM overview.pages
                        WHERE created_by_class = 'client'
                           OR updated_by_class = 'client') THEN
                RAISE EXCEPTION 'bizclient_02: refusing to downgrade while '
                    'overview.pages holds a client edit';
            END IF;
            IF EXISTS (SELECT 1 FROM overview.page_versions
                        WHERE created_by_class = 'client') THEN
                RAISE EXCEPTION 'bizclient_02: refusing to downgrade while '
                    'overview.page_versions holds a client edit';
            END IF;
            IF EXISTS (SELECT 1 FROM overview.change_log
                        WHERE actor_class = 'client') THEN
                RAISE EXCEPTION 'bizclient_02: refusing to downgrade while '
                    'overview.change_log holds a client write';
            END IF;
        END $$
        """
    )
    op.execute("DROP INDEX IF EXISTS overview.ix_overview_change_log_client")
    op.execute("ALTER TABLE auth.users DROP COLUMN IF EXISTS account_scope")
    op.execute("ALTER TABLE overview.change_log DROP COLUMN IF EXISTS actor_class")
    op.execute(
        "ALTER TABLE overview.page_versions DROP COLUMN IF EXISTS created_by_class"
    )
    op.execute(
        """
        ALTER TABLE overview.pages
            DROP COLUMN IF EXISTS updated_by_class,
            DROP COLUMN IF EXISTS created_by_class
        """
    )
    op.execute(
        """
        ALTER TABLE overview.files
            DROP COLUMN IF EXISTS version,
            DROP COLUMN IF EXISTS coord_request_id,
            DROP COLUMN IF EXISTS uploaded_by_user_id,
            DROP COLUMN IF EXISTS uploaded_by_class,
            DROP COLUMN IF EXISTS note
        """
    )
    op.execute("DROP TABLE IF EXISTS overview.business_readiness")
    op.execute("DROP TABLE IF EXISTS overview.client_invitations")
    op.execute("DROP TABLE IF EXISTS overview.workspace_seen")
    op.execute("DROP TABLE IF EXISTS overview.client_settings")
    op.execute("DROP TABLE IF EXISTS overview.client_event_outbox")
    op.execute("DROP TABLE IF EXISTS overview.team_digest_items")
    op.execute("DROP TABLE IF EXISTS overview.client_deliveries")
    op.execute("DROP TABLE IF EXISTS overview.client_event_intake")
    op.execute("DROP TABLE IF EXISTS overview.client_event_cursors")
    op.execute("DROP TABLE IF EXISTS overview.screen_captures")
    op.execute("DROP TABLE IF EXISTS overview.screens")
