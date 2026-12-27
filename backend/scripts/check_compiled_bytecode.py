"""Fail unless everything ``app.main`` imports was compiled into the image.

Run by ``backend/Dockerfile`` after its two ``compileall`` steps. The container
runs with ``PYTHONDONTWRITEBYTECODE=1``, so a module without a usable ``.pyc`` is
compiled again on every start, and nothing else would say so: the app only
starts later. Importing the app here asks the question for the modules that
matter, not for a list of directories.

A module passes when its ``.pyc`` is an *unchecked-hash* one (PEP 552), the kind
the Dockerfile writes. A timestamp ``.pyc`` is refused: it is the kind an
installer leaves, and it is only valid while the source keeps its mtime.
"""

from __future__ import annotations

import importlib
import importlib.util
import os
import sys
from collections.abc import Iterable
from pathlib import Path
from types import ModuleType

# PEP 552: bit 0 = hash-based, bit 1 = check the source. 0b01 = unchecked hash.
UNCHECKED_HASH = b"\x01\x00\x00\x00"


def is_compiled(source: Path) -> bool:
    """True when ``source`` has an unchecked-hash ``.pyc`` for this interpreter."""
    try:
        with open(importlib.util.cache_from_source(str(source)), "rb") as pyc:
            header = pyc.read(8)
    except OSError:
        return False
    return header == importlib.util.MAGIC_NUMBER + UNCHECKED_HASH


def imported_sources(modules: Iterable[ModuleType | None]) -> set[Path]:
    """The ``.py`` files behind ``modules``; built-ins and extensions have none."""
    sources = set()
    for module in modules:
        # ``__main__`` is this script: Python never caches it.
        if module is None or getattr(module, "__name__", None) == "__main__":
            continue
        origin = getattr(getattr(module, "__spec__", None), "origin", None)
        if (
            isinstance(origin, str)
            and origin.endswith(".py")
            and Path(origin).is_file()
        ):
            sources.add(Path(origin))
    return sources


def main() -> int:
    # What Settings needs to import; nothing is connected to. As in
    # scripts/export_openapi.py.
    for key, value in {
        "DATABASE_URL": "postgresql://user:pass@localhost:5432/db",
        "ENVIRONMENT": "development",
        "SECRET_KEY": "bytecode-check-dummy-secret-key-minimum-32-characters",
        "REDIS_ENABLED": "false",
    }.items():
        os.environ.setdefault(key, value)
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    importlib.import_module("app.main")

    sources = imported_sources(list(sys.modules.values()))
    missing = sorted(str(s) for s in sources if not is_compiled(s))
    if missing:
        print(
            f"{len(missing)} of {len(sources)} imported modules have no compiled bytecode:"
        )
        print("\n".join(missing[:20]))
        return 1
    print(f"compiled bytecode OK: {len(sources)} imported modules")
    return 0


if __name__ == "__main__":
    sys.exit(main())
