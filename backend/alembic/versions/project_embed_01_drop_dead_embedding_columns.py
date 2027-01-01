"""Drop four embedding columns that nothing reads or writes.

``project.execution_issues`` title_embedding, description_embedding and
resolution_embedding, and ``project.domain_knowledge`` content_embedding, held
vectors for semantic search, which #2838 removed. #2886 stopped mapping them, and
is deployed, so no running backend selects them.

Dropping a column drops its index, so this also removes
``ix_execution_issues_title_embedding``, ``ix_execution_issues_description_embedding``
and ``ix_domain_knowledge_content_embedding``.

downgrade() restores the columns, comments and indexes, but not the vectors.

Revision ID: project_embed_01
Revises: coord_tenant_fk_02_restrict_and_offboarding_purge
Create Date: 2026-12-31
"""

from collections.abc import Sequence

from alembic import op

revision: str = "project_embed_01"
down_revision: str | Sequence[str] | None = (
    "coord_tenant_fk_02_restrict_and_offboarding_purge"
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Table, column, comment, and whether the column had an index.
_COLUMNS = (
    ("execution_issues", "title_embedding", "the issue title", True),
    ("execution_issues", "description_embedding", "the issue description", True),
    ("execution_issues", "resolution_embedding", "the resolution notes", False),
    ("domain_knowledge", "content_embedding", "the knowledge content", True),
)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Literal names, because check_coord_column_drops.py must be able to read them.
    op.execute(
        "ALTER TABLE project.execution_issues "
        "DROP COLUMN IF EXISTS title_embedding, "
        "DROP COLUMN IF EXISTS description_embedding, "
        "DROP COLUMN IF EXISTS resolution_embedding"
    )
    op.execute(
        "ALTER TABLE project.domain_knowledge DROP COLUMN IF EXISTS content_embedding"
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for table, column, source, indexed in _COLUMNS:
        op.execute(
            f"ALTER TABLE project.{table} "
            f"ADD COLUMN IF NOT EXISTS {column} public.vector(384)"
        )
        op.execute(
            f"COMMENT ON COLUMN project.{table}.{column} IS "
            f"'384-dim MiniLM embedding of {source}'"
        )
        if indexed:
            op.execute(
                f"CREATE INDEX IF NOT EXISTS ix_{table}_{column} "
                f"ON project.{table} "
                f"USING ivfflat ({column} public.vector_cosine_ops) WITH (lists = 10)"
            )
