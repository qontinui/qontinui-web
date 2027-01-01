"""What logged time costs, per the project's ``labour_billing`` setting.

* ``day_rates`` — logged hours × the day rate copied onto the entry when it was
  logged is the labour cost.
* ``unbilled`` — time may be logged and costs nothing here. The labour line
  says so; it is never a silent 0.
* ``fixed_fee`` — labour is paid as fee instalments, which are entered as
  costs like any other. Logged time counts as days worked, never as money, or
  the same work would be counted twice.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal

from app.models.overview import EffortEntry


def entry_cost_micros(hours: Decimal, rate_micros: int, hours_per_day: Decimal) -> int:
    """``hours ÷ hours per day × day rate``, rounded ONCE, half up — the same
    single rounding step the estimate rollup takes per effort row."""
    value = Decimal(hours) * Decimal(rate_micros) / Decimal(hours_per_day)
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def effort_cost(entry: EffortEntry) -> tuple[int, str] | None:
    """What this entry cost and in which currency, from the rate copied onto
    it; ``None`` when it carries none."""
    if (
        entry.rate_micros_used is None
        or entry.rate_currency is None
        or entry.hours_per_day_used is None
    ):
        return None
    return (
        entry_cost_micros(
            Decimal(entry.hours),
            int(entry.rate_micros_used),
            Decimal(entry.hours_per_day_used),
        ),
        entry.rate_currency,
    )


def person_days(entry: EffortEntry, settings_hours_per_day: Decimal) -> Decimal:
    """The entry in days, NOT rounded (the caller rounds its sum), by the hours
    that made a day when it was priced, else the project's setting today."""
    per_day = (
        entry.hours_per_day_used
        if entry.hours_per_day_used is not None
        else settings_hours_per_day
    )
    return Decimal(entry.hours) / Decimal(per_day)


__all__ = ["effort_cost", "entry_cost_micros", "person_days"]
