"""Capture jobs: what may be captured, and the do-not-capture list."""

from __future__ import annotations

import posixpath
import re
import unicodedata
from collections.abc import Iterable
from typing import Final
from urllib.parse import unquote, urlsplit
from uuid import UUID

import idna
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import CaptureJob, Correction, DoNotCapture
from app.services.design_refs.sites import url_domain_and_path


def is_capturable_url(url: str) -> bool:
    """An ``http(s)`` URL with a host, refusing spellings whose host reads
    differently here and in a browser: whitespace or a control character, a
    backslash (a browser reads it as ``/``), a percent-escape in the host."""
    if "\\" in url or not url.isprintable() or any(c.isspace() for c in url):
        return False
    try:
        parts = urlsplit(url)
        return (
            parts.scheme in ("http", "https")
            and bool(parts.hostname)
            and "%" not in parts.netloc
        )
    except ValueError:
        return False


def _canonical_host(host: str) -> str:
    """One spelling per site, for do-not-capture comparison only: UTS 46
    mapping as browsers apply it (compatibility characters, ideographic full
    stops), ASCII form, no trailing dot, no leading ``www.``."""
    host = unicodedata.normalize("NFKC", host).lower()
    try:
        host = idna.encode(host.rstrip("."), uts46=True).decode("ascii")
    except idna.IDNAError:
        # Not an IDNA name (an underscore, say): compared as written.
        host = host.replace("\u3002", ".")
    # Stripped after mapping, which can itself produce a trailing dot.
    return host.rstrip(".").removeprefix("www.")


def _canonical_path(path: str) -> str:
    """Percent-escapes decoded, dot segments and repeated slashes resolved."""
    return posixpath.normpath("/" + unquote(path).lstrip("/"))


def _resolve_dot_segments(path: str) -> str:
    """``.`` and ``..`` (and their ``%2e`` spellings) resolved as a browser
    does it: an empty segment between two slashes is a segment, so ``..``
    removes it rather than the segment before it."""
    kept: list[str] = []
    for segment in path.removeprefix("/").split("/"):
        dots = re.sub("%2e", ".", segment, flags=re.I)
        if dots == "..":
            del kept[-1:]
        elif dots != ".":
            kept.append(segment)
    return "/" + "/".join(kept)


def covering_entry(entries: Iterable[DoNotCapture], url: str) -> DoNotCapture | None:
    """The first of ``entries`` that covers ``url``. The path is compared as
    written, as a browser requests it, and as a server may read either one:
    decoded, with dot segments resolved, repeated slashes kept or merged."""
    domain, path = url_domain_and_path(url)
    host = _canonical_host(domain)
    browser = _resolve_dot_segments(path)
    paths = {path, browser}
    for sent in (path, browser):
        decoded = unquote(sent)
        paths |= {decoded, _resolve_dot_segments(decoded), _canonical_path(sent)}
    for row in entries:
        if _canonical_host(row.domain) != host:
            continue
        prefixes = (
            row.path_prefix,
            row.path_prefix and _canonical_path(row.path_prefix),
        )
        if any(path_covered(p, prefix) for p in paths for prefix in prefixes):
            return row
    return None


async def blocked_by_do_not_capture(
    db: AsyncSession, tenant_id: UUID, url: str
) -> DoNotCapture | None:
    """The do-not-capture entry covering ``url``, if any."""
    rows = (
        await db.execute(
            select(DoNotCapture).where(DoNotCapture.tenant_id == tenant_id)
        )
    ).scalars()
    return covering_entry(rows, url)


def path_covered(path: str, prefix: str) -> bool:
    """``prefix`` covers ``path`` on a SEGMENT boundary: ``/blog`` covers
    ``/blog`` and ``/blog/post`` but not ``/blogger``; an empty prefix (or
    ``/``) covers the whole domain."""
    base = prefix.rstrip("/")
    if not base:
        return True
    return path == base or path.startswith(base + "/")


#: Why a capture job was cancelled, as its ``error`` says it.
INVALID_URL_JOB_ERROR: Final[str] = "The URL is not an http(s) URL with a host."

DO_NOT_CAPTURE_JOB_ERROR: Final[str] = "The URL is on the tenant's do-not-capture list."


async def _cancel_covered_jobs(
    db: AsyncSession, tenant_id: UUID, actor_id: str
) -> None:
    """Stop every waiting or running job the do-not-capture list now covers. A
    running job's worker is refused from then on (the job is cancelled)."""
    entries = (
        (
            await db.execute(
                select(DoNotCapture).where(DoNotCapture.tenant_id == tenant_id)
            )
        )
        .scalars()
        .all()
    )
    open_states = CaptureJob.state.in_(("proposed", "queued", "running"))
    rows = await db.execute(
        select(CaptureJob.id, CaptureJob.url).where(
            CaptureJob.tenant_id == tenant_id, open_states
        )
    )
    covered = [i for i, url in rows.all() if covering_entry(entries, url)]
    if not covered:
        return
    # Only the covered rows are locked, in id order, so claims and writes on
    # other jobs do not wait and two takedowns cannot deadlock. The state is
    # re-read under the lock.
    jobs = (
        await db.execute(
            select(CaptureJob)
            .where(
                CaptureJob.tenant_id == tenant_id,
                CaptureJob.id.in_(covered),
                open_states,
            )
            .order_by(CaptureJob.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars()
    for job in jobs:
        db.add(
            Correction(
                tenant_id=tenant_id,
                target_kind="capture_job",
                target_id=job.id,
                field="state",
                from_value=job.state,
                to_value="cancelled",
                actor_kind="operator",
                actor_id=actor_id,
            )
        )
        job.state = "cancelled"
        job.error = DO_NOT_CAPTURE_JOB_ERROR
        job.claimed_until = None
    await db.flush()
