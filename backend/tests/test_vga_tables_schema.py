"""The web app's VGA routes find their tables through a hard-coded search path.

``getVgaClient`` in ``frontend/src/lib/db/vga.ts`` sets
``search_path TO project, public``. A migration that creates the ``vga_*``
tables elsewhere, or moves them, breaks every ``/api/vga/*`` route that queries them.
"""

import ast
import re
from pathlib import Path

VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
CREATING_MIGRATION = "consolidation_phase1_20_tail_specialty.py"
VGA_TABLES = {"vga_state_machines", "vga_runs", "vga_shadow_samples"}


def test_vga_tables_are_created_in_the_project_schema() -> None:
    tree = ast.parse((VERSIONS / CREATING_MIGRATION).read_text(encoding="utf-8"))
    schemas = {}
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "create_table"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and str(node.args[0].value).startswith("vga_")
        ):
            schemas[node.args[0].value] = next(
                (ast.literal_eval(k.value) for k in node.keywords if k.arg == "schema"),
                None,
            )
    assert schemas == dict.fromkeys(VGA_TABLES, "project")


def test_no_other_migration_names_a_vga_table() -> None:
    files = sorted(VERSIONS.glob("*.py"))
    assert VERSIONS / CREATING_MIGRATION in files
    others = [
        f.name
        for f in files
        if f.name != CREATING_MIGRATION
        and re.search(r"\bvga_\w+", f.read_text(encoding="utf-8"))
    ]
    assert not others, (
        f"{others} name a vga_* table. If one moves the tables out of `project`, "
        "change the search path in getVgaClient (frontend/src/lib/db/vga.ts) in "
        "the same pull request, then update this test. If it moves nothing, allow "
        "that file here."
    )
