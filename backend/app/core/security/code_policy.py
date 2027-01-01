"""
Security policy for code execution.

Defines blocked and allowed imports, and a configurable security policy.
"""

from dataclasses import dataclass, field

# Default blocked imports - these are always blocked
BLOCKED_IMPORTS: frozenset[str] = frozenset(
    {
        "os",
        "sys",
        "subprocess",
        "socket",
        "urllib",
        "requests",
        "httpx",
        "pathlib",
        "shutil",
        "glob",
        "tempfile",
        "pickle",
        "marshal",
        "ctypes",
        "importlib",
    }
)

# Default allowed imports for sandboxed execution
DEFAULT_ALLOWED_IMPORTS: tuple[str, ...] = (
    "re",
    "json",
    "math",
    "datetime",
    "collections",
    "itertools",
    "functools",
    "typing",
)


@dataclass
class CodeSecurityPolicy:
    """
    Configurable security policy for code execution.

    Allows customization of blocked/allowed imports while maintaining
    core security constraints.
    """

    blocked_imports: frozenset[str] = field(default_factory=lambda: BLOCKED_IMPORTS)
    allowed_imports: tuple[str, ...] = field(
        default_factory=lambda: DEFAULT_ALLOWED_IMPORTS
    )
    allow_dunder_methods: bool = False

    def is_import_blocked(self, module_name: str) -> bool:
        """Check if a module import is blocked."""
        # Get the root module (e.g., 'os' from 'os.path')
        root_module = module_name.split(".")[0]
        return root_module in self.blocked_imports
