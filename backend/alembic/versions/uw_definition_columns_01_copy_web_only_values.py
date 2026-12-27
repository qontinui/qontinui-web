"""project.unified_workflows: copy twelve values that only ``definition`` holds.

Phase 3 of plan ``2026-12-26-unified-workflow-service-followups``. Data only.

Web had no mapping for these columns, so a workflow saved there has the value in
``definition`` and the column at its default. Web now maps them, and a column wins
over ``definition`` on read, so without this copy the user's value would disappear.

A column the runner has set is left alone. One it set back to its default looks the
same as one it never set, and takes the value from ``definition``.

It is safe to run twice: a copied column no longer differs from ``definition``.

Revision ID: uw_definition_columns_01
Revises: push_devices_client_build_01
Create Date: 2026-12-27
"""

from collections.abc import Sequence

from alembic import op

revision: str = "uw_definition_columns_01"
down_revision: str | Sequence[str] | None = "push_devices_client_build_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Column, its name in ``definition``, and its server default.
_BOOLEANS = (
    ("completion_prompts_first", "completionPromptsFirst", "false"),
    ("is_favorite", "isFavorite", "false"),
    ("ai_reviewed", "aiReviewed", "true"),
    ("strict_cwd", "strictCwd", "false"),
    ("enforce_token_budget", "enforceTokenBudget", "false"),
)
_TEXTS = (
    ("flow_control_json", "flowControlJson"),
    ("phase_timeouts_json", "phaseTimeoutsJson"),
)
# JSON stored as text.
_JSON = (
    ("dependency_graph", "dependencyGraph"),
    ("cost_annotations", "costAnnotations"),
    ("quality_report", "qualityReport"),
    ("acceptance_criteria", "acceptanceCriteria"),
)


def _copy(column: str, key: str, default: str, json_type: str, value: str) -> None:
    source = f"COALESCE(definition -> '{key}', definition -> '{column}')"
    value = value.format(source=source)
    op.execute(
        f"UPDATE project.unified_workflows SET {column} = {value} "
        f"WHERE ({column} IS NULL OR {column} = {default}) "
        f"AND jsonb_typeof({source}) {json_type} "
        # In text, so that a value of another type cannot fail a cast here.
        f"AND CAST({column} AS text) IS DISTINCT FROM ({source} #>> '{{}}')"
    )


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for column, key, default in _BOOLEANS:
        _copy(
            column, key, default, "= 'boolean'", "CAST({source} #>> '{{}}' AS boolean)"
        )
    for column, key in _TEXTS:
        _copy(column, key, "NULL", "= 'string'", "({source} #>> '{{}}')")
    _copy("tool_tags", "toolTags", "'[]'", "= 'array'", "CAST({source} AS text)")
    for column, key in _JSON:
        _copy(column, key, "NULL", "<> 'null'", "CAST({source} AS text)")


def downgrade() -> None:
    """Nothing to undo: ``definition`` still holds every value this copied."""
