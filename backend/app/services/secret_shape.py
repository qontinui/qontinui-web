"""How much a value looks like a real secret, judged from its shape alone.

For counts a person reads: whether a match is worth looking up first. It is a
guess, and it never decides whether something is hidden. A development password
that contains ``test`` reads as an example, and so does a real one that does.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from typing import Literal, get_args

SecretShape = Literal["likely", "unclear", "code", "example"]
SECRET_SHAPES: tuple[SecretShape, ...] = get_args(SecretShape)

_LIKELY_MIN_LENGTH = 16
#: Bits per character. Sixteen random hex digits have about 3.2 and a repeated
#: `abc123` has 2.6.
_LIKELY_MIN_ENTROPY = 3.0

_EXAMPLE_WORD = re.compile(
    r"example|sample|dummy|fake|test|placeholder|change.?me|redacted"
    r"|password|passwd|secret|token|your[-_ ]|x{4}|\*{3}|\.{3}",
    re.IGNORECASE,
)
# `<name>`, `$NAME`, `$name`, `${NAME}`, `%NAME%` or `{{ name }}`. A bare `$` name
# that mixes cases, or has digits in lower case, can be a password.
_VARIABLE = re.compile(
    r"<[^<>]+>|\$(?:[A-Z_][A-Z0-9_]*|[a-z_]+|\{[^{}]+\})|%\w+%|\{\{?[\w. -]+\}?\}",
    re.ASCII,
)
# A call, a subscript or a dotted name: `get_key()`, `env["KEY"]`, `self.key`.
_CODE = re.compile(
    r"[A-Za-z_][\w.:]*(?:\([^()]*\)|\[[^\[\]]*\])[\w.()]*"
    r"|[A-Za-z_][A-Za-z_]*(?:(?:\.|::)[A-Za-z_]+)+",
    re.ASCII,
)
_WRAPPING = "\"'`,;"


def secret_shape(value: str) -> SecretShape:
    """The shape of ``value``. The first that fits, in this order: ``example``
    (a variable, or a word that names a stand-in), ``code``, ``likely`` (long,
    mixed and random-looking), ``unclear``."""
    value = value.strip().strip(_WRAPPING)
    if _VARIABLE.fullmatch(value) or _EXAMPLE_WORD.search(value):
        return "example"
    if _CODE.fullmatch(value):
        return "code"
    if (
        len(value) >= _LIKELY_MIN_LENGTH
        and any(c.isalpha() for c in value)
        and any(c.isdigit() for c in value)
        and _entropy(value) >= _LIKELY_MIN_ENTROPY
    ):
        return "likely"
    return "unclear"


def _entropy(value: str) -> float:
    """Shannon entropy of ``value``, in bits per character."""
    size = len(value)
    return -sum(n / size * math.log2(n / size) for n in Counter(value).values())
