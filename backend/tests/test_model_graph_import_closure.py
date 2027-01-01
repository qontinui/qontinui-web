"""The model graph loads with only the packages the migrator image installs.

The deploy builds qontinui-stack ``migrator/Dockerfile``. That image copies
``backend/app`` in, installs the short list in ``migrator/pyproject.toml``, and
ends with ``from app.db.base_class import *``. A model that imports any other
package passes every test here, where the whole backend is installed, and then
fails the deploy.
"""

import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

# Import names of the packages in qontinui-stack ``migrator/pyproject.toml``,
# and of what those install that ``app`` imports by name. A new entry here is
# only right once that file installs the package.
MIGRATOR_PACKAGES = {
    "alembic",
    "dotenv",
    "email_validator",
    "fastapi",
    "fastapi_users",
    "fastapi_users_db_sqlalchemy",
    "pgvector",
    "psycopg2",
    "pydantic",
    "pydantic_settings",
    "qontinui_schemas",
    "sqlalchemy",
    "structlog",
}

# Refuses an import only when a module of ``app`` asks for it: the installed
# packages pick up optional extras that the image does not have.
_LOAD_AS_THE_MIGRATOR = """
import builtins
import sys

allowed = set(sys.argv[1].split(","))
real_import = builtins.__import__


def guarded(name, globals=None, locals=None, fromlist=(), level=0):
    importer = (globals or {}).get("__name__", "")
    top = name.partition(".")[0]
    if (
        level == 0
        and importer.partition(".")[0] == "app"
        and top != "app"
        and top not in sys.stdlib_module_names
        and top not in allowed
    ):
        raise ModuleNotFoundError(f"{importer} imports {top}", name=top)
    return real_import(name, globals, locals, fromlist, level)


builtins.__import__ = guarded
if len(sys.argv) > 2:
    exec(sys.argv[2], {"__name__": "app.models.probe"})
import app.db.base_class
import app.db.migration_lock

print("model graph loaded")
"""


def _load(*extra: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            sys.executable,
            "-c",
            _LOAD_AS_THE_MIGRATOR,
            ",".join(sorted(MIGRATOR_PACKAGES)),
            *extra,
        ],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_the_model_graph_loads_with_the_migrator_images_packages() -> None:
    result = _load()

    assert result.returncode == 0, (
        "A module that the migrator image loads imports a package the image does "
        "not install. Use one it has, or add the package to qontinui-stack "
        f"migrator/pyproject.toml first.\n{result.stderr[-2000:]}"
    )
    assert "model graph loaded" in result.stdout


def test_a_model_importing_any_other_package_is_refused() -> None:
    result = _load("import boto3")

    assert result.returncode != 0
    assert "app.models.probe imports boto3" in result.stderr
