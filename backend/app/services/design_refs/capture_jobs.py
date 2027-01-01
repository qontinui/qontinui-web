"""Capture jobs: what may be captured, and every write to a job.

The one owner of a capture job's state: :func:`create_job`, :func:`create_jobs`,
:func:`claim_job`, :func:`patch_job`, :func:`retry_job` and
:func:`complete_job` for the routes, and :func:`_cancel_covered_jobs` for the
takedown. The first six check who may make the move (``access``), under the row
lock where the job already exists. :func:`_cancel_covered_jobs` checks nobody:
its caller has passed the operator gate. None commits: the caller does.
"""

from __future__ import annotations

import posixpath
import re
import unicodedata
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from urllib.parse import unquote, urlsplit
from uuid import UUID, uuid4

import idna
from fastapi import HTTPException, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import CaptureJob, Correction, DoNotCapture
from app.schemas.design_refs import (
    CaptureJobBatchCreate,
    CaptureJobBatchRefused,
    CaptureJobClaim,
    CaptureJobComplete,
    CaptureJobCreate,
    CaptureJobRetry,
    CaptureJobUpdate,
)
from app.services.design_refs.access import (
    _actor_id,
    _correction,
    _not_found,
    _refusal,
    is_operator,
    require_operator,
)
from app.services.design_refs.sites import url_domain_and_path
from app.services.memory_principal import MemoryPrincipal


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


def _claimant_key(principal: MemoryPrincipal) -> str:
    """Who holds a capture job, for authorization — NOT ``_actor_id``.

    ``_actor_id`` prefers ``user_id``, and every device of one user carries
    that user's id, so it would make all of a user's devices one claimant. A
    claim belongs to the DEVICE that made it: any principal carrying a device
    id is keyed ``device:<device_id>``, whatever its actor, so the device's own
    JWT and a coord_service token naming the same device are one claimant,
    while another device is not. The user id is used only for an ``operator``
    (a human session, which has no device). Any other principal without a
    device id — a device, or a service, carrying only a user id — is refused
    rather than keyed by that user, which would make it every credential of
    that user (403 ``unattributable``).
    """
    if principal.device_id is not None:
        return f"device:{principal.device_id}"
    if principal.actor == "operator" and principal.user_id is not None:
        return f"{principal.actor}:{principal.user_id}"
    raise _refusal(
        status.HTTP_403_FORBIDDEN,
        "unattributable",
        "This credential carries no device id, so a capture job it held could "
        "not be told apart from its user's other credentials'.",
    )


def _require_claimant(
    principal: MemoryPrincipal,
    job: CaptureJob,
    claim_token: UUID | None,
    action: str,
) -> None:
    """Refuse (403) a non-operator whose claimant key or claim token is not the
    job's."""
    if is_operator(principal):
        return
    if (
        job.claimed_by_actor is None
        or job.claimed_by_actor != _claimant_key(principal)
        or job.claim_token is None
        or job.claim_token != claim_token
    ):
        raise _refusal(
            status.HTTP_403_FORBIDDEN,
            "not_the_claimant",
            f"Only the claim that holds this capture job may {action}.",
            claimed_by=job.claimed_by,
        )


#: ``(from, to) -> who may move it``: ``operator`` or ``any``.
_JOB_TRANSITIONS: Final[dict[tuple[str, str], str]] = {
    ("proposed", "queued"): "operator",
    ("proposed", "rejected"): "operator",
    ("proposed", "cancelled"): "operator",
    ("queued", "cancelled"): "operator",
    ("running", "cancelled"): "operator",
}
# Not here, on purpose: a running job is finished (``done`` / ``failed``) only
# through ``POST /capture-jobs/{id}/complete`` (claimant or operator), and a
# failed job is re-queued only through ``POST /capture-jobs/{id}/retry``
# (operator). PATCH offering either move would be a second door around those
# rules. The one deliberate exception is ``running -> cancelled`` above: an
# operator may stop a running job through PATCH without completing it.

#: States a job does not leave through PATCH: its fields are no longer written.
#: (``failed`` leaves only through ``/retry``, which clears them itself.)
_JOB_TERMINAL_STATES: Final[frozenset[str]] = frozenset(
    {"done", "failed", "cancelled", "rejected"}
)


def _locked_job_query(tenant_id: UUID, job_id: UUID) -> Any:
    """One capture job of the tenant, ``FOR UPDATE``: the authorization check
    and the write that follows it see the same row version, so a concurrent
    re-claim cannot slip between them. ``populate_existing`` refreshes a row
    the session already holds, rather than trusting the identity map's copy."""
    return (
        select(CaptureJob)
        .where(CaptureJob.tenant_id == tenant_id, CaptureJob.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _locked_job(
    db: AsyncSession, tenant_id: UUID, job_id: UUID
) -> CaptureJob | None:
    job: CaptureJob | None = (
        await db.execute(_locked_job_query(tenant_id, job_id))
    ).scalar_one_or_none()
    return job


def _log_job_field_writes(
    db: AsyncSession,
    principal: MemoryPrincipal,
    job: CaptureJob,
    body: CaptureJobUpdate,
    lease_until: datetime | None,
) -> None:
    """One correction row per job field this PATCH changes (call before the
    write, so ``from_value`` is the stored value)."""
    changes: list[tuple[str, Any, Any]] = []
    if body.derived_tier is not None and body.derived_tier != job.derived_tier:
        changes.append(("derived_tier", job.derived_tier, body.derived_tier))
    if body.tier_reason is not None and body.tier_reason != job.tier_reason:
        changes.append(("tier_reason", job.tier_reason, body.tier_reason))
    if body.error is not None and body.error != job.error:
        changes.append(("error", job.error, body.error))
    if lease_until is not None:
        # Logged as the lease END it sets (timestamp -> timestamp): the same
        # value the PATCH then writes.
        changes.append(
            (
                "claimed_until",
                job.claimed_until.isoformat() if job.claimed_until else None,
                lease_until.isoformat(),
            )
        )
    for field, before, after in changes:
        db.add(
            _correction(
                principal.tenant_id,
                principal,
                "capture_job",
                job.id,
                field,
                before,
                after,
            )
        )


def _check_job_source(principal: MemoryPrincipal, source: str) -> None:
    if source == "operator" and not is_operator(principal):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "source_operator_requires_operator",
            "source=operator is recorded only for an operator's session.",
        )


async def _require_capturable(db: AsyncSession, tenant_id: UUID, url: str) -> None:
    """Refuse a URL that is not http(s) with a host (422) or that the tenant's
    do-not-capture list covers (409). Every door that puts a job in the queue
    asks: a takedown can come after the job was made, and a stored job can
    predate the URL check."""
    if not is_capturable_url(url):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "invalid_url",
            "A capture URL starts with http:// or https:// and names a host.",
        )
    blocked = await blocked_by_do_not_capture(db, tenant_id, url)
    if blocked is not None:
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "do_not_capture",
            "This URL is on the tenant's do-not-capture list.",
            entry=blocked.domain + blocked.path_prefix,
        )


async def _new_job(
    db: AsyncSession,
    principal: MemoryPrincipal,
    *,
    url: str,
    body: CaptureJobCreate | CaptureJobBatchCreate,
) -> CaptureJob:
    """Validate one URL (http(s) with a host, not on the do-not-capture list)
    and add its job (no commit). The tier is NOT set here: the worker's
    pre-check derives it."""
    await _require_capturable(db, principal.tenant_id, url)
    domain, _path = url_domain_and_path(url)
    job = CaptureJob(
        tenant_id=principal.tenant_id,
        url=url,
        domain=domain,
        scope_kind=body.scope_kind,
        crawl_depth=body.crawl_depth,
        flow_goal=body.flow_goal,
        notes=body.notes,
        source=body.source,
        submitter_kind=principal.actor,
        submitter_id=_actor_id(principal),
        is_reproduction=body.is_reproduction,
        browser=body.browser,
        state="proposed" if body.source == "discovery" else "queued",
    )
    db.add(job)
    return job


async def create_job(
    db: AsyncSession, principal: MemoryPrincipal, body: CaptureJobCreate
) -> CaptureJob:
    """Queue one capture: a discovery proposal waits as ``proposed``."""
    _check_job_source(principal, body.source)
    return await _new_job(db, principal, url=body.url, body=body)


async def create_jobs(
    db: AsyncSession, principal: MemoryPrincipal, body: CaptureJobBatchCreate
) -> tuple[list[CaptureJob], list[CaptureJobBatchRefused]]:
    """One job per distinct URL of the list, and the URLs that were refused."""
    _check_job_source(principal, body.source)
    urls: list[str] = []
    for raw in body.urls:
        url = raw.strip()
        if url and url not in urls:
            urls.append(url)
    if not urls:
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "no_urls",
            "Every entry of the list is blank; send at least one URL.",
        )
    created: list[CaptureJob] = []
    refused: list[CaptureJobBatchRefused] = []
    for url in urls:
        try:
            created.append(await _new_job(db, principal, url=url, body=body))
        except HTTPException as exc:
            detail: dict[str, Any] = exc.detail if isinstance(exc.detail, dict) else {}
            refused.append(
                CaptureJobBatchRefused(
                    url=url,
                    error=str(detail.get("error", "refused")),
                    message=str(detail.get("message", exc.detail)),
                )
            )
    return created, refused


async def claim_job(
    db: AsyncSession, principal: MemoryPrincipal, body: CaptureJobClaim
) -> CaptureJob | None:
    """Lease the oldest queued (or lapsed) job; ``None`` when none waits.

    A job that may no longer be captured is cancelled on the way, without a
    correction row: nobody corrected anything. The caller commits in both cases,
    so those cancels are kept.
    """
    # Resolved before anything is selected or written: a principal with no
    # device or user id cannot claim (403), since its claim could not be told
    # apart from anyone else's.
    claimant = _claimant_key(principal)
    now = datetime.now(UTC)
    while True:
        job = (
            await db.execute(
                select(CaptureJob)
                .where(
                    CaptureJob.tenant_id == principal.tenant_id,
                    or_(
                        CaptureJob.state == "queued",
                        and_(
                            CaptureJob.state == "running",
                            CaptureJob.claimed_until < now,
                        ),
                    ),
                )
                .order_by(CaptureJob.created_at)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
        ).scalar_one_or_none()
        if job is None:
            return None
        if not is_capturable_url(job.url):
            error = INVALID_URL_JOB_ERROR
        elif await blocked_by_do_not_capture(db, principal.tenant_id, job.url):
            error = DO_NOT_CAPTURE_JOB_ERROR
        else:
            break
        job.state = "cancelled"
        job.error = error
        job.claimed_until = None
        await db.flush()
    job.state = "running"
    job.claimed_by = body.worker
    job.claimed_by_actor = claimant
    job.claim_token = uuid4()
    job.claimed_until = now + timedelta(seconds=body.lease_seconds)
    return job


async def patch_job(
    db: AsyncSession, principal: MemoryPrincipal, job_id: UUID, body: CaptureJobUpdate
) -> CaptureJob:
    """Write a job's pre-check result, error or lease, or move its state."""
    job = await _locked_job(db, principal.tenant_id, job_id)
    if job is None:
        raise _not_found("capture_job")
    writes_fields = any(
        v is not None
        for v in (body.derived_tier, body.tier_reason, body.error, body.lease_seconds)
    )
    # Who may write a job's pre-check result, error and lease depends on the
    # state it is in when the write arrives (read under the row lock above):
    #   - a finished job (done/failed/cancelled/rejected): nobody (409);
    #   - a running job: its claimant, or an operator (logged when the
    #     operator is not the claimant — a claimant's own writes are the worker
    #     path and are not corrections; by contrast EVERY operator /complete is
    #     logged, since an operator completion always overrides that path);
    #   - a queued or proposed job: an operator only (logged).
    lease_until = (
        datetime.now(UTC) + timedelta(seconds=body.lease_seconds)
        if body.lease_seconds is not None
        else None
    )
    log_field_writes = False
    if writes_fields:
        if job.state in _JOB_TERMINAL_STATES:
            raise _refusal(
                status.HTTP_409_CONFLICT,
                "invalid_state",
                f"A {job.state} capture job's fields are not written any more.",
            )
        if job.state == "running":
            _require_claimant(
                principal, job, body.claim_token, "write to it while it runs"
            )
            log_field_writes = is_operator(principal) and (
                job.claimed_by_actor != _claimant_key(principal)
            )
        else:
            require_operator(principal, f"write to a {job.state} capture job")
            log_field_writes = True
    if log_field_writes:
        _log_job_field_writes(db, principal, job, body, lease_until)
    if body.state is not None and body.state != job.state:
        who = _JOB_TRANSITIONS.get((job.state, body.state))
        if who is None:
            raise _refusal(
                status.HTTP_409_CONFLICT,
                "invalid_transition",
                f"A capture job cannot move from {job.state} to {body.state}.",
            )
        if who == "operator":
            require_operator(principal, f"move a capture job to {body.state}")
        if body.state == "queued":
            await _require_capturable(db, principal.tenant_id, job.url)
        if is_operator(principal):
            db.add(
                _correction(
                    principal.tenant_id,
                    principal,
                    "capture_job",
                    job.id,
                    "state",
                    job.state,
                    body.state,
                )
            )
        job.state = body.state
        if body.state != "running":
            job.claimed_until = None
    if body.derived_tier is not None:
        if job.is_reproduction and body.derived_tier == "public":
            raise _refusal(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "reproduction_is_private",
                "A reproduction's capture is always private (public rule (h)).",
            )
        job.derived_tier = body.derived_tier
    if body.tier_reason is not None:
        job.tier_reason = body.tier_reason
    if body.error is not None:
        job.error = body.error
    if body.lease_seconds is not None:
        if job.state != "running":
            raise _refusal(
                status.HTTP_409_CONFLICT,
                "not_running",
                "Only a running job's lease is extended.",
            )
        job.claimed_until = lease_until
    return job


async def retry_job(
    db: AsyncSession, principal: MemoryPrincipal, job_id: UUID, body: CaptureJobRetry
) -> CaptureJob:
    """Re-queue a failed job (operator only); what the attempt left is cleared."""
    require_operator(principal, "retry a capture job")
    job = await _locked_job(db, principal.tenant_id, job_id)
    if job is None:
        raise _not_found("capture_job")
    if job.state != "failed":
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "invalid_transition",
            f"Only a failed capture job is retried; this one is {job.state}.",
        )
    await _require_capturable(db, principal.tenant_id, job.url)
    db.add(
        _correction(
            principal.tenant_id,
            principal,
            "capture_job",
            job.id,
            "state",
            "failed",
            "queued",
        )
    )
    if body.browser is not None and body.browser != job.browser:
        db.add(
            _correction(
                principal.tenant_id,
                principal,
                "capture_job",
                job.id,
                "browser",
                job.browser,
                body.browser,
            )
        )
        job.browser = body.browser
    # The retry clears what the failed attempt left; each cleared value is
    # logged so the correction log shows what the operator wiped.
    for field, before in (
        ("error", job.error),
        ("derived_tier", job.derived_tier),
        ("tier_reason", job.tier_reason),
    ):
        if before is not None:
            db.add(
                _correction(
                    principal.tenant_id,
                    principal,
                    "capture_job",
                    job.id,
                    field,
                    before,
                    None,
                )
            )
    job.state = "queued"
    job.error = None
    job.derived_tier = None
    job.tier_reason = None
    job.claimed_by = None
    job.claimed_by_actor = None
    job.claim_token = None
    job.claimed_until = None
    return job


async def complete_job(
    db: AsyncSession, principal: MemoryPrincipal, job_id: UUID, body: CaptureJobComplete
) -> CaptureJob:
    """Finish a running job: its claimant, or an operator (logged)."""
    job = await _locked_job(db, principal.tenant_id, job_id)
    if job is None:
        raise _not_found("capture_job")
    if job.state != "running":
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "invalid_transition",
            f"Only a running capture job is completed; this one is {job.state}.",
        )
    if is_operator(principal):
        db.add(
            _correction(
                principal.tenant_id,
                principal,
                "capture_job",
                job.id,
                "state",
                job.state,
                body.outcome,
            )
        )
        new_error = body.error if body.outcome == "failed" else None
        if new_error != job.error:
            db.add(
                _correction(
                    principal.tenant_id,
                    principal,
                    "capture_job",
                    job.id,
                    "error",
                    job.error,
                    new_error,
                )
            )
    else:
        _require_claimant(principal, job, body.claim_token, "complete it")
    job.state = body.outcome
    job.error = body.error if body.outcome == "failed" else None
    job.claimed_until = None
    return job
