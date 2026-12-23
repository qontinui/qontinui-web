"""Turn a delete the database refused into a 409 that names what blocks it."""

from fastapi import status
from sqlalchemy.exc import IntegrityError

from app.core.refusal import (
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)


def delete_blocked_error(resource: str, exc: IntegrityError) -> RefusalHTTPException:
    """The 409 for a ``resource`` that rows in another table still need.

    The driver's own exception carries the table; SQLAlchemy's asyncpg adapter
    keeps it as the cause of ``exc.orig``.
    """
    driver_error = getattr(exc.orig, "__cause__", None) or exc.orig
    table = getattr(driver_error, "table_name", None) or "another table"
    return refusal_error(
        status.HTTP_409_CONFLICT,
        RefusalCode.conflict,
        NextActionKind.fix_request,
        f"{resource} was not deleted: rows in {table} still depend on it. "
        "Nothing was removed.",
        discriminator="delete_blocked_by_dependents",
    )
