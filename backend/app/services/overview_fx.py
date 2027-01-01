"""Foreign exchange into the project's base currency.

There is no live rate feed: every rate is entered by hand in the project's
settings (``settings.fx_rates``). A rate means **units of the base currency per
one unit of the foreign one** — with base EUR, ``{"USD": {"rate": "0.92"}}``
makes 1 USD = 0.92 EUR.

An amount already in the base currency is not converted. One in a currency
with no usable rate is UNKNOWN in the base currency: it is reported in
:meth:`FxBook.missing` and left out of every base figure, which then says it is
partial. It is never converted at 1:1 and never counted as 0.

Every conversion is recorded in the :class:`FxBook`, so a response lists
exactly which rates produced its figures. Money stays integer micros; each
converted amount is rounded once, half up.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.overview.precision import numeric

Rate = Annotated[Decimal, numeric(18, 8, gt=0)]

MissingReason = Literal["no_rate", "unreadable_rate"]


class FxRate(BaseModel):
    """One entry of ``settings.fx_rates``: the rate for one foreign currency."""

    model_config = ConfigDict(extra="forbid")

    #: Units of the BASE currency per one unit of this currency.
    rate: Rate
    #: When the rate was taken.
    as_of: date | None = None
    note: str | None = Field(default=None, max_length=500)

    @field_validator("note")
    @classmethod
    def _no_nul(cls, v: str | None) -> str | None:
        if v is not None and "\x00" in v:
            raise ValueError("contains a NUL character")
        return v


def _currency_code(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    code = value.strip().upper()
    if len(code) != 3 or not (code.isascii() and code.isalpha()):
        return None
    return code


def _parse(value: Any) -> FxRate:
    """A stored or submitted rate. A bare number (``{"USD": 0.92}``, the shape
    accepted before rates were validated) can only be the rate. ``str`` first:
    a float's own digits are what was typed, not its binary expansion."""
    if not isinstance(value, Mapping):
        value = {"rate": value}
    fields = dict(value)
    if isinstance(fields.get("rate"), bool):
        raise ValueError("a rate is a number")
    if isinstance(fields.get("rate"), float):
        fields["rate"] = str(fields["rate"])
    return FxRate.model_validate(fields)


def validate_settings_rates(
    raw: Mapping[str, Any], base_currency: str
) -> dict[str, dict[str, Any]]:
    """Validate and normalise ``settings.fx_rates`` for a WRITE.

    Raises ``ValueError`` naming the offending currency. Returns the JSON the
    column stores, with the rate as a decimal STRING so it never passes
    through a float.
    """
    out: dict[str, dict[str, Any]] = {}
    for key, value in raw.items():
        code = _currency_code(key)
        if code is None:
            raise ValueError(
                f"fx_rates key {key!r} is not a 3-letter ISO 4217 code, e.g. USD"
            )
        if code == base_currency:
            raise ValueError(
                f"fx_rates has a rate for {code}, the base currency itself; "
                "an amount in the base currency is never converted"
            )
        if code in out:
            raise ValueError(f"fx_rates names {code} twice")
        try:
            rate = _parse(value)
        except ValidationError as exc:
            problems = "; ".join(
                f"{'.'.join(str(p) for p in err['loc']) or 'value'}: {err['msg']}"
                for err in exc.errors()
            )
            raise ValueError(f"fx_rates[{code}] is not a rate ({problems})") from exc
        except ValueError as exc:
            raise ValueError(f"fx_rates[{code}] is not a rate ({exc})") from exc
        stored: dict[str, Any] = {"rate": format(rate.rate.normalize(), "f")}
        if rate.as_of is not None:
            stored["as_of"] = rate.as_of.isoformat()
        if rate.note:
            stored["note"] = rate.note
        out[code] = stored
    return out


def parse_settings_rates(
    raw: Mapping[str, Any] | None,
) -> tuple[dict[str, FxRate], frozenset[str]]:
    """``settings.fx_rates`` as stored: ``(usable, unreadable currencies)``.

    A row written before rates were validated may hold anything. An entry that
    does not parse is not guessed at: an amount in its currency is as
    unconvertible as one with no rate at all.
    """
    usable: dict[str, FxRate] = {}
    unreadable: set[str] = set()
    for key, value in (raw or {}).items():
        code = _currency_code(key)
        if code is None:
            continue  # names no currency, so no amount can ask for it
        try:
            usable[code] = _parse(value)
        except ValueError:  # pydantic's ValidationError is one
            unreadable.add(code)
    return usable, frozenset(unreadable)


def unchanged_rates(
    before: Mapping[str, Any] | None, after: Mapping[str, Any]
) -> list[str]:
    """The currencies whose rate is the same NUMBER in both, however each is
    spelled or dated."""
    was, _ = parse_settings_rates(before)
    now, _ = parse_settings_rates(after)
    return sorted(c for c in now if c in was and was[c].rate == now[c].rate)


class FxApplied(BaseModel):
    """One rate a read used, and how much it converted."""

    currency: str
    #: Units of the base currency per one unit of ``currency``.
    rate: Decimal
    as_of: date | None = None
    original_micros: int
    base_micros: int


class FxMissing(BaseModel):
    """A currency a read could NOT convert; its amounts are in no base total."""

    currency: str
    reason: MissingReason
    original_micros: int


@dataclass
class FxBook:
    """Converts amounts to the base currency and remembers how."""

    base_currency: str
    rates: dict[str, FxRate] = field(default_factory=dict)
    unreadable: frozenset[str] = frozenset()
    _applied: dict[str, tuple[int, int]] = field(default_factory=dict)
    _missing: dict[str, int] = field(default_factory=dict)

    @classmethod
    def for_settings(
        cls, base_currency: str, fx_rates: Mapping[str, Any] | None
    ) -> FxBook:
        usable, unreadable = parse_settings_rates(fx_rates)
        usable.pop(base_currency, None)
        return cls(base_currency=base_currency, rates=usable, unreadable=unreadable)

    def to_base(self, micros: int, currency: str) -> int | None:
        """``micros`` in the base currency, or ``None`` when no rate exists."""
        if currency == self.base_currency:
            return micros
        found = self.rates.get(currency)
        if found is None:
            self._missing[currency] = self._missing.get(currency, 0) + micros
            return None
        converted = int(
            (Decimal(micros) * found.rate).quantize(Decimal(1), rounding=ROUND_HALF_UP)
        )
        original, base = self._applied.get(currency, (0, 0))
        self._applied[currency] = (original + micros, base + converted)
        return converted

    def applied(self) -> list[FxApplied]:
        return [
            FxApplied(
                currency=currency,
                # As entered: ``Rate`` carries the column's eight decimals.
                rate=Decimal(format(self.rates[currency].rate.normalize(), "f")),
                as_of=self.rates[currency].as_of,
                original_micros=original,
                base_micros=base,
            )
            for currency, (original, base) in sorted(self._applied.items())
        ]

    def missing(self) -> list[FxMissing]:
        return [
            FxMissing(
                currency=currency,
                reason="unreadable_rate" if currency in self.unreadable else "no_rate",
                original_micros=original,
            )
            for currency, original in sorted(self._missing.items())
        ]


__all__ = [
    "FxApplied",
    "FxBook",
    "FxMissing",
    "FxRate",
    "parse_settings_rates",
    "unchanged_rates",
    "validate_settings_rates",
]
