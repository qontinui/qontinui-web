"""Which commit this process was built from."""

import os

BUILD_SHA_ENV = "QONTINUI_BUILD_SHA"
UNKNOWN_BUILD_SHA = "unknown"


def build_sha() -> str:
    """The image's commit, or ``unknown`` outside a deployed image.

    ``backend/Dockerfile`` sets the variable from ``deploy-web.yml``.
    """
    return os.environ.get(BUILD_SHA_ENV, "").strip() or UNKNOWN_BUILD_SHA
