"""Shared alembic revision-graph parsing for the gates in ``scripts/ci/``.

Extracted from ``count_alembic_heads.py`` so that the head computation has
exactly ONE home even though three different callers now need it:

  * ``count_alembic_heads.py`` — the blocking PR gate and its three mirror
    lanes (``.qontinui/ci.toml``, ``.pre-commit-config.yaml``, and
    ``alembic-graph-check.yml``'s post-land companion).
  * ``notify_forked_open_prs.py`` — the post-land notifier, which has to run
    the same computation against a SIMULATED tree (``main``'s versions dir
    with one open PR's revision files overlaid) rather than the checkout.
  * anything future that needs to answer "what are this tree's heads".

Everything here is pure: it parses text and returns data. No exits, no
annotations, no I/O beyond reading the files it is handed. The gate scripts
own the exit codes, because "how loud is this" is a property of the lane,
not of the graph.
"""

from __future__ import annotations

import io
import re
import subprocess
import tarfile
import tokenize
from dataclasses import dataclass
from pathlib import Path

#: Where revision files live, relative to the repo root.
VERSIONS_DIR = "backend/alembic/versions"

#: Ceiling on the baseline `git archive`. A pre-commit hook must not hang.
GIT_TIMEOUT_SECONDS = 60

# Match both the legacy `revision = "x"` and the modern `revision: str = "x"`
# syntaxes. The colon-prefixed type annotation can contain letters (e.g.
# `: str = `, `: str | None = `), so `[: ]+` is too narrow — use an optional
# `:<non-eq chars>` segment between the keyword and the `=`.
#
# `[^=\n]*` rather than `[^=]*`, and the same paren alternative `DOWN_RE`
# carries, for the SAME two reasons — this side is 13 characters of revision id
# away from the same incident with a quieter failure mode. A `revision` line
# ruff-format wrapped would match NOTHING here, and `parse_source` then returns
# `None`: the file drops out of `revisions` entirely, its parent silently
# becomes a head, and `file_count` still counts the file, so nothing reports it.
# Today's margin: `revision: str = "<id>"` wraps at an id length of 71, and the
# longest id in the tree is 57.
#
# DEFERRED, deliberately: this class is the AUTHORING alphabet, and it is
# `(.+?)` — any character. Narrowing it (say to `SAFE_ID_RE`'s set) would catch
# an odd id at authoring time, but it would fail PRs on a shape this repo has
# never forbidden, and it does nothing for ids already on main. The parse side
# reads the SAME alphabet instead (`parent_refs` below); constraining what may
# be authored is the stricter follow-up, recorded here so the next reader finds
# a decision rather than an omission (plan
# `2026-09-23-alembic-parse-alphabet-is-narrower-than-the-authoring-one`).
REV_RE = re.compile(
    r'^revision\s*(?::[^=\n]*)?\s*=\s*\(?\s*["\'](.+?)["\']',
    re.M,
)
DOWN_RE = re.compile(
    r"^down_revision\s*(?::[^=\n]*)?\s*=\s*"
    r"""(\((?:"[^"\n]*"|'[^'\n]*'|#[^\n]*(?![^\n])|[^)"'#])*\)|[^\n]+)""",
    re.M,
)
# The PARSE alphabet: what may be read as a REFERENCE to a revision. It is
# exactly the AUTHORING alphabet — `REV_RE`'s lazy `(.+?)` between quotes stops
# at the first quote and never crosses a newline, so an id is any run of
# characters other than a quote or a newline, and so is a parent reference.
# Anything narrower makes an id that is legal to write invisible as a parent:
# its parent reads as a head, and the gate reports a fork alembic does not see.
# `\w[\w]*` was that gap — correct only because no id in the tree had exercised
# it (`rev.01`, `a b` and `a/b` all load in alembic and all read as extra heads
# under it). Do not narrow it to `SAFE_ID_RE`'s set either: that is a RENDER
# control, and an ASCII class would also drop the Unicode word ids `\w` matches.
#
# That alphabet is the literal alternative of ONE token stream over a
# `down_revision` right-hand side: a quoted literal, or a `#` comment running to
# end of line. Scanning left to right, a `#` INSIDE a
# quoted id is consumed by the literal alternative first, so only a comment is
# skipped. `DOWN_RE`'s paren alternative walks this same stream to find the
# closing `)`, so a `)` inside a literal or a comment does not end the capture
# early.
# `DOWN_RE`'s single-line fallback captures a trailing comment, and a
# comment is where a stray id-shaped string lives (`# was "rev.0"`); counting
# it as a parent is wrong in BOTH directions a caller cares about — it turns a
# scalar into a phantom merge revision for `_walk_to_fork_root`/`old_parent_of`,
# and, worse for a blocking gate, a comment naming a real revision would hide
# that revision's head from `scan_sources`.
#
# The tokenising assumes quotes are PAIRED. An unpaired or escaped quote (`""`,
# `"it's"`, `"a\"b"`) can let the wide class span the separator between two
# literals, dropping one and inventing another — which `\w` could not do. No
# `down_revision` is written that way, and an id containing a quote cannot be
# captured by `REV_RE` in the first place.
_RHS_TOKEN_RE = re.compile(r'#[^\n]*|["\']([^"\'\n]+)["\']')


def parent_refs(down_rhs: str) -> list[str]:
    r"""The parent ids a ``down_revision`` right-hand side declares, in order.

    Every consumer that reads parents goes through here — the head set, the
    fork-root walk, the parent pin, :func:`repoint_sites` (via
    :func:`split_comment`), ``alembic-graph-check.yml``'s DAG snapshot, and the migration
    tests that read their own parent at runtime — so they cannot disagree about
    what a parent is. Comments are skipped (see ``_RHS_TOKEN_RE``).

    Replayed over all 611 revision files on ``ee23f9b28`` (2026-09-30) against
    the former ``\w[\w]*`` class read without comment skipping: the ordered
    parent lists agree for every file, and the head set is unchanged.
    """
    return [m.group(1) for m in _RHS_TOKEN_RE.finditer(down_rhs) if m.group(1)]


def split_comment(down_rhs: str) -> tuple[str, str, str]:
    """``str.partition("#")`` over a ``down_revision`` right-hand side.

    Except that a ``#`` inside a quoted id is part of the id, not a comment.
    Returns ``(value, "#" or "", comment)``, the same shape as ``partition``.
    """
    for m in _RHS_TOKEN_RE.finditer(down_rhs):
        if m.group(1) is None:
            return down_rhs[: m.start()], "#", down_rhs[m.start() + 1 :]
    return down_rhs, "", ""


_ROOT_NONE_RE = re.compile(r"\bNone\b")


def root_none(down_rhs: str) -> re.Match[str] | None:
    """The ``None`` token of a chain root's right-hand side, else ``None``.

    Read on the ``_RHS_TOKEN_RE`` stream: literals and comments are blanked
    first (offsets preserved, so the match indexes ``down_rhs``), and what is
    left must be ``None`` alone, optionally wrapped in parentheses. So
    ``None  # root`` and a formatter-wrapped ``(  # note\\n    None\\n)`` are
    roots, while ``PARENT  # was None`` is not.
    """
    blanked = _RHS_TOKEN_RE.sub(lambda m: " " * len(m.group(0)), down_rhs)
    if blanked.strip(" \t\r\n()") != "None":
        return None
    return _ROOT_NONE_RE.search(blanked)


#: Revision ids are interpolated into PR comments, so anything outside this
#: set is stripped before rendering. ``REV_RE`` captures ``(.+?)`` between
#: quotes, which would otherwise let a revision id in someone's own PR close
#: a markdown code span and fire an @mention from a bot-authored comment.
#:
#: This is a RENDER control, and it is narrower than :func:`parent_refs` ON
#: PURPOSE: the two answer different questions (what may be printed into
#: someone else's PR, versus what may be read as a parent). Do not "harmonise"
#: them — widening this one re-opens the injection, and narrowing the parse
#: class to match it makes legal ids invisible as parents and grows the head
#: set.
SAFE_ID_RE = re.compile(r"[^0-9A-Za-z._-]")

# FORMER PARSE LIMIT, now closed: ``DOWN_RE`` used to be line-anchored, so a
# ``down_revision`` right-hand side wrapped across lines by a formatter parsed
# as NO parents at all and its children read as heads. That stopped being
# hypothetical the moment a parent id grew long enough that
# ``down_revision: str | Sequence[str] | None = "<id>"`` exceeded the repo's
# 88-column ruff budget: ruff-format wraps the value in parentheses, and the
# gate then reported a fork that alembic itself did not see
# (qontinui-web #1370, parent ``coord_repo_branches_touched_files_authoritative_01``).
#
# The widening is MONOTONE and therefore safe to land on its own: the paren
# alternative can only make `parent_refs` find MORE parents, and more parents
# can only SHRINK the head set. So it can turn a FAIL into a PASS — which is
# the point, those failures were false — and can never turn a PASS into a
# FAIL. The one head count it cannot reach is zero: a tree whose every
# revision has a parent is a cycle, which the callers already classify
# separately.
#
# The paren alternative reads the SAME tokens ``_RHS_TOKEN_RE`` does — a quoted
# literal, a ``#`` comment to end of line, or any other character but ``)`` —
# so a ``)`` inside a literal (``"a)"``, legal in the parse alphabet) or a
# comment (``# see (x)``) no longer ends the tuple. Its first cut was
# ``[^)]*``, which stopped at the FIRST ``)`` and silently dropped every
# parent after one (plan
# ``2026-09-30-a-paren-inside-a-comment-truncates-a-wrapped-alembic-down-revision``).
# The ``(?![^\n])`` pins a comment to end of line: without it the generic class
# could also eat a comment's tail, and an unterminated ``(`` backtracked
# exponentially in the number of comments. With it every character has one
# reading, so a miss is linear. The fallback ``[^\n]+`` keeps the single-line
# forms parsing exactly as before. A right-hand side that nests parentheses
# OUTSIDE a literal or comment is still out of reach, and no alembic revision
# writes one.
#
# THE SECOND CHANGE HERE IS NOT MONOTONE, and saying so is the point: the
# annotation segment narrowed from ``[^=]*`` to ``[^=\n]*``. ``[^=]*`` crossed
# newlines, so a bare ``down_revision: str | Sequence[str] | None`` with no
# value could reach forward and borrow the NEXT line's assignment, and a
# ``# merged "zz" in`` comment could contribute a phantom parent. Removing
# those can LOSE a parent and therefore GROW the head set — a PASS could in
# principle become a FAIL. It does not on this tree: replaying both patterns
# over all 566 revision files, the set of parents present under the old
# pattern and absent under the new one is EMPTY. The forms it drops are
# old-pattern bugs, and ``PIN_REVISION_RE``/``PIN_PARENT_RE`` below already
# carry exactly this narrowing for exactly this reason.


@dataclass(frozen=True)
class Scan:
    """The result of scanning a set of revision sources.

    ``file_count`` counts every ``*.py`` looked at, including any that held
    no parseable ``revision = ...``; ``revisions`` holds only the parsed
    ones. Keeping both is what lets a caller tell "clean chain" apart from
    "the parse broke" — N files and zero revisions is a defect, not a pass.

    ``parsed_count`` and ``duplicates`` exist because ``revisions`` is KEYED BY
    revision id: two files declaring the same id collapse into one entry, and
    the head set is then computed over a graph that silently lost a node. That
    is not a hypothetical — qontinui-web #1316 declared ``main``'s own head id
    in a second file and the gate answered ``HEAD_COUNT=1``, exit 0, on
    2026-09-12.

    ``file_count`` CANNOT detect it, and the tempting predicate
    ``file_count == len(revisions)`` is wrong: a legitimate non-revision file
    (``__init__.py``) makes ``file_count`` exceed the revision count with
    nothing amiss. Only the count of files that actually PARSED a revision may
    be compared, which is why ``parsed_count`` is a separate field and
    ``parsed_count == len(revisions)`` — equivalently, ``duplicates`` being
    empty — is the honest check.
    """

    file_count: int
    revisions: dict[str, str]
    """revision id -> the raw right-hand side of its ``down_revision``."""
    paths: dict[str, Path]
    """revision id -> the file it was parsed from."""
    heads: tuple[str, ...]
    """Sorted revision ids that no other revision names as a parent."""
    parsed_count: int = 0
    """How many FILES yielded a parseable ``revision`` — duplicates included.

    Defaults only so that a caller constructing a :class:`Scan` by hand does
    not break; every in-repo ``Scan`` comes from :func:`scan_sources`, which
    always sets it.
    """
    duplicates: tuple[tuple[str, Path, Path], ...] = ()
    """``(revision id, first file, second file)`` per id declared more than once.

    Empty by default, so a hand-built :class:`Scan` is never reported as
    duplicated on the strength of a missing argument.
    """


def safe_id(revision: str) -> str:
    """A revision id with everything outside ``[0-9A-Za-z._-]`` stripped.

    For rendering into markdown a bot posts on someone else's PR. See
    :data:`SAFE_ID_RE`.
    """
    return SAFE_ID_RE.sub("", revision)


def parse_source(source: str) -> tuple[str, str] | None:
    """Parse one revision file's text into ``(revision, down_revision_rhs)``.

    Returns ``None`` when the file holds no ``revision = ...`` assignment
    (``__init__.py``, a helper module dropped in the dir, and so on).

    Read from the MASKED text, the same discipline the pin matchers below
    already use (:func:`_qualifying_sources`). Column-0 anchoring alone is not
    enough: a revision's own docstring routinely explains its ``down_revision``,
    and a docstring line that happens to start at column 0 and carry an ``=``
    would beat the real assignment — silently re-pointing the graph at whatever
    the prose named. Five revision files already put ``down_revision`` at
    column 0 inside a docstring; none carries an ``=`` on that line TODAY, which
    is the only reason the unmasked read was correct rather than lucky.

    Direction of the change, stated because it is the risky one: masking can
    only REMOVE text, so it can only lose parents, which can only GROW the head
    set — a PASS could in principle become a FAIL. It does not here: replayed
    over all 566 revision files, masked and unmasked agree on every revision id
    and every parent. A real assignment cannot live inside a string, so the
    only thing masking can take away is prose.

    Offsets are preserved by the mask, and a tokenizer refusal degrades to the
    regex rather than aborting, so an unparseable file still parses as well as
    it did before.
    """
    masked = _mask_triple_quoted(source)
    match = REV_RE.search(masked)
    if not match:
        return None
    down_match = DOWN_RE.search(masked)
    down = down_match.group(1).strip() if down_match else "None"
    return match.group(1), down


def scan_sources(sources: dict[Path, str]) -> Scan:
    """Compute the head set over ``{path: file text}``.

    A revision is a head if no other revision names it as a parent. Parents
    are read out of the ``down_revision`` right-hand side by string literal,
    so both the scalar (``down_revision = "x"``) and the branch-merge tuple
    (``down_revision = ("x", "y")``) forms are handled.

    Two files declaring ONE revision id are recorded in
    :attr:`Scan.duplicates` rather than silently collapsed. The last one still
    wins in ``revisions`` — changing that would move the head verdict on trees
    unrelated to this defect — so the record is what makes the collapse
    visible, and the caller decides. See :class:`Scan`.
    """
    revisions: dict[str, str] = {}
    paths: dict[str, Path] = {}
    parents: set[str] = set()
    duplicates: list[tuple[str, Path, Path]] = []
    parsed_count = 0
    for path, source in sources.items():
        parsed = parse_source(source)
        if parsed is None:
            continue
        rev, down = parsed
        parsed_count += 1
        if rev in revisions:
            # The assignment below overwrites the first file's entry, dropping
            # a node from the graph. Record it: a caller that cannot see this
            # cannot tell a clean chain from a collapsed one, and its head
            # count is not a verdict either way.
            duplicates.append((rev, paths[rev], path))
        revisions[rev] = down
        paths[rev] = path
        parents.update(parent_refs(down))
    heads = tuple(sorted(r for r in revisions if r not in parents))
    return Scan(
        file_count=len(sources),
        revisions=revisions,
        paths=paths,
        heads=heads,
        parsed_count=parsed_count,
        duplicates=tuple(duplicates),
    )


def duplicate_groups(scan: Scan) -> dict[str, list[Path]]:
    """``{revision id: [every file declaring it]}`` for the duplicated ids.

    :attr:`Scan.duplicates` records one entry per OVERWRITE, so three files
    sharing an id produce two pairwise entries — ``(b1, b2)`` and ``(b2, b3)``
    — which read as two independent collisions and leave the first file out of
    the second pair. Callers reporting to a human want one entry per id naming
    every file, and the count of distinct ids rather than of overwrites.
    """
    groups: dict[str, list[Path]] = {}
    for rev, first, second in scan.duplicates:
        files = groups.setdefault(rev, [first])
        if second not in files:
            files.append(second)
    return groups


def read_dir_sources(versions_dir: Path) -> dict[Path, str]:
    """``{path: text}`` for every ``*.py`` directly in ``versions_dir``.

    Non-recursive on purpose: it must match what the gate scans, so that a
    caller simulating a tree cannot disagree with the gate about which files
    are in the revision set.
    """
    return {
        path: path.read_text(encoding="utf-8", errors="replace")
        for path in sorted(versions_dir.glob("*.py"))
    }


def scan_dir(versions_dir: Path) -> Scan:
    """:func:`scan_sources` over every ``*.py`` in ``versions_dir``."""
    return scan_sources(read_dir_sources(versions_dir))


def revisions_at_ref(ref: str, repo_root: Path) -> set[str] | None:
    """The revision ids present in ``VERSIONS_DIR`` at git ``ref``.

    Returns ``None`` — never an empty set — when the answer could not be
    established: no git, not a repo, the ref does not exist (a shallow or
    single-branch CI checkout has no ``origin/main``), or the dir is absent
    there. ``None`` means UNKNOWN and callers must say so rather than
    treating it as "nothing has landed", which would invert the advice this
    powers.
    """
    # One `git archive` rather than one `git show` per file: the dir holds
    # 500+ revisions, and 500 subprocesses in a pre-commit hook would turn a
    # sub-second check into a visible stall.
    # Bare `except Exception` on purpose, and it is the safe direction here.
    # This function only ever chooses the WORDING of an already-decided
    # verdict, so any failure must degrade to UNKNOWN. Letting an unexpected
    # exception escape would turn `--report-only`'s intended exit 0 into an
    # uncaught traceback, aborting the post-land workflow before it can notify
    # anyone — the opposite of what this module is for.
    try:
        archive = subprocess.run(
            ["git", "archive", "--format=tar", ref, "--", VERSIONS_DIR],
            cwd=repo_root,
            capture_output=True,
            check=False,
            timeout=GIT_TIMEOUT_SECONDS,
        )
        if archive.returncode != 0 or not archive.stdout:
            return None
        found: set[str] = set()
        with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as tar:
            for member in tar:
                if not member.isfile() or not member.name.endswith(".py"):
                    continue
                handle = tar.extractfile(member)
                if handle is None:
                    continue
                parsed = parse_source(handle.read().decode("utf-8", errors="replace"))
                if parsed is not None:
                    found.add(parsed[0])
    except Exception:
        return None
    return found or None


@dataclass(frozen=True)
class Remediation:
    """What to actually DO about a multi-head chain.

    The distinction this type exists to make: ``alembic merge`` is the right
    tool only when EVERY head has already landed on the baseline, because a
    merge revision is permanent bookkeeping in the chain. When one of the
    heads is still unlanded — the overwhelmingly common case, an open PR that
    a land forked — the fix is to re-point that unlanded revision's
    ``down_revision`` at the landed head, which leaves nothing behind. The
    gate used to recommend ``alembic merge`` unconditionally, which is wrong
    advice on the case it fires on most.
    """

    kind: str
    """``repoint`` | ``merge`` | ``chain`` | ``blocked`` | ``unknown``.

    ``chain`` and ``blocked`` are deliberately separate. ``chain`` means there
    is no single landed head to re-point onto, so a human picks an order.
    ``blocked`` means there IS one but at least one forked chain cannot be
    fixed by one token — a merge revision or a cycle. Collapsing them
    produced a message that said "no single landed head to re-point onto"
    two lines under a line naming exactly one.
    """
    landed_heads: tuple[str, ...]
    unlanded_heads: tuple[str, ...]
    target: str | None
    """The ``down_revision`` value to adopt, when ``kind == "repoint"``."""
    edits: tuple[tuple[str, Path | None], ...]
    """``(revision id to edit, the file it lives in)`` for a ``repoint``."""
    blocked: tuple[tuple[str, str, str], ...] = ()
    """``(head, reason, blocking revision)`` per chain with no one-token fix."""


#: Why a forked chain has no single token to change. Empty string = resolved.
BLOCK_MERGE_REVISION = "merge_revision"
BLOCK_CYCLE = "cycle"


def _walk_to_fork_root(
    head: str, revisions: dict[str, str], landed: set[str]
) -> tuple[str | None, str, str]:
    """``(shallowest unlanded revision, block reason, blocking revision)``.

    The first is ``None`` exactly when the reason is non-empty. All three come
    from one walk so the caller can EXPLAIN the block and name the file it is
    in. Returning only the head was not enough: for ``top -> m -> ("b", "c")``
    the blocker is ``m``, and a message saying "``top``'s `down_revision` is a
    tuple — append to it" sends the author to edit the wrong file, where the
    value is the scalar ``"m"``.
    """
    current = head
    seen = {current}
    while True:
        down = revisions.get(current)
        if down is None:
            return current, "", ""
        parents = parent_refs(down)
        if len(parents) > 1:
            return None, BLOCK_MERGE_REVISION, current
        if not parents:
            return current, "", ""  # chain root — a legitimate re-point site
        parent = parents[0]
        if parent in seen:
            return None, BLOCK_CYCLE, current
        if parent in landed or parent not in revisions:
            return current, "", ""
        seen.add(parent)
        current = parent


def fork_root(head: str, revisions: dict[str, str], landed: set[str]) -> str | None:
    """The shallowest UNLANDED revision on ``head``'s chain, or ``None``.

    Re-pointing the head itself is usually wrong. #989 is the worked example:
    its heads were ``coord_polread_01`` (landed) and ``devenv_10`` (unlanded),
    but ``devenv_10``'s parent ``devenv_09`` is also unlanded and is where the
    chain actually leaves the landed graph — so ``devenv_09`` is the file to
    edit and ``devenv_10`` must not be touched. Walk down until the next
    parent is landed, unknown, or absent.

    ``None`` means "there is no single token to change here", and the caller
    must not name a file. Two cases produce it, and BOTH would otherwise
    generate destructive advice:

    * a **merge revision** (``down_revision = ("b", "c")``). Telling an author
      to set a scalar there drops both merge parents and creates MORE heads —
      it takes a 2-head chain to 3. The correct edit there is to APPEND the
      landed head to the tuple, not replace it.
    * a **cycle**. There is no shallowest revision to name.

    A chain root (``down_revision = None``) is different and IS returnable:
    re-pointing a root at the landed head is exactly the right fix for a new
    chain authored with no parent.
    """
    return _walk_to_fork_root(head, revisions, landed)[0]


def plan_remediation(scan: Scan, landed: set[str] | None) -> Remediation:
    """Decide the remedy for ``scan``'s heads given what has landed.

    ``landed is None`` means the baseline could not be read; the result is
    ``kind="unknown"`` and callers must print that as an UNKNOWN rather than
    inventing a recommendation from a baseline they never saw.
    """
    if landed is None:
        # Assert NOTHING about what landed. Putting every head in
        # `unlanded_heads` reads as a definite "none of these have landed",
        # which is the exact inversion `revisions_at_ref` warns about: the
        # baseline was UNREADABLE, not empty. Renderers must special-case
        # this arm rather than print a landed/unlanded split that is a claim
        # nobody made.
        return Remediation("unknown", (), (), None, ())
    landed_heads = tuple(h for h in scan.heads if h in landed)
    unlanded_heads = tuple(h for h in scan.heads if h not in landed)

    if not unlanded_heads:
        # Every head is already on the baseline. Nothing can be re-pointed
        # without rewriting landed history, so a merge revision is correct.
        return Remediation("merge", landed_heads, (), None, ())

    # Walk EVERY unlanded chain, whatever the landed-head count. Gating this
    # on `len(landed_heads) == 1` was a real defect: with zero or two landed
    # heads a merge revision fell through to `chain`, whose text says "chain
    # the unlanded revisions one behind the other (each one's `down_revision`
    # naming the previous)" — the scalar replacement that takes a 2-head chain
    # to 3. That is reachable from a perfectly healthy single-head `main`.
    walked = {
        head: _walk_to_fork_root(head, scan.revisions, landed)
        for head in unlanded_heads
    }
    blocked = tuple(
        (head, reason, blocker)
        for head, (_, reason, blocker) in walked.items()
        if reason
    )
    resolvable = tuple(
        dict.fromkeys(root for root, reason, _ in walked.values() if not reason)
    )
    edits = tuple((root, scan.paths.get(root)) for root in resolvable if root)
    target = landed_heads[0] if len(landed_heads) == 1 else None

    if blocked:
        # Carry the resolvable edits too. Degrading the WHOLE answer and
        # naming only the blocked chain left the author never told that the
        # OTHER fork did have a one-token fix.
        return Remediation(
            "blocked", landed_heads, unlanded_heads, target, edits, blocked
        )

    if target is not None:
        return Remediation("repoint", landed_heads, unlanded_heads, target, edits)

    # Two or more landed heads (the baseline itself is forked), or every head
    # unlanded (several new chains authored off the same parent). Neither has
    # a single token to name, so this arm will not fabricate an order — but
    # it still carries `edits`, the shallowest unlanded revision on each
    # chain. Dropping them made the caller say "no single landed head" and
    # nothing else, when the exact files to edit were already computed.
    return Remediation("chain", landed_heads, unlanded_heads, None, edits)


# ---------------------------------------------------------------------------
# The three edit sites of a re-point
# ---------------------------------------------------------------------------
#
# Re-pointing an unlanded revision is NOT a one-token edit, and advice that
# says it is turns a red head count into a red test suite (qontinui-web #1216).
# A re-point touches three sites:
#
#   1. the ``down_revision`` assignment;
#   2. the module docstring's ``Revises: <parent>`` line;
#   3. the ``_PARENT_REVISION_ID = "<parent>"`` pin in the revision's migration
#      test under ``backend/tests/``. Dozens of those tests declare the pin and
#      several assert it equals ``down_revision`` — as a regex group, as
#      ``module.down_revision``, or as a literal f-string searched for in the
#      source — so leaving it stale fails the suite. The rest use it as an
#      ``alembic upgrade``/``downgrade`` target, which is silently wrong.
#
# Everything below is pure: callers hand in file text, so the local gate (which
# reads a checkout) and the post-land notifier (which fetches a PR's files at
# its head) share one matcher and cannot disagree about what a pin is.

#: Where the migration tests that pin a revision's parent live.
TESTS_DIR = "backend/tests"

# Every class here is `[ \t]`, never `\s`, and the optional annotation is
# `[^=\n]*`: a pattern that can cross a newline pairs a bare annotation
# (`_PARENT_REVISION_ID: str`) with the NEXT line's `= "x"` and reports a pin
# that is not there. Leading indentation, either quote style, a trailing
# `# comment` and a CRLF line end are all real spellings and all match.
PIN_REVISION_RE = re.compile(
    r'^[ \t]*_REVISION_ID[ \t]*(?::[^=\n]*)?=[ \t]*(["\'])([^"\'\n]*)\1', re.M
)
PIN_PARENT_RE = re.compile(
    r"^[ \t]*_PARENT_REVISION_ID[ \t]*(?::[^=\n]*)?=[ \t]*"
    r'(["\'])(?P<value>[^"\'\n]*)\1[ \t]*(?:#[^\n]*)?$',
    re.M,
)
#: The LEFT-hand side of any `_PARENT_REVISION_ID` assignment, `==` excluded.
#: :func:`find_computed_parent_pins` matches it in MASKED text and reads the
#: value from the original line, so a pin whose value is itself a string
#: masking blanks (`= _parent_revision_id()`, `= \"\"\"a\"\"\"`) is never lost.
PIN_PARENT_ASSIGN_RE = re.compile(
    r"^[ \t]*_PARENT_REVISION_ID[ \t]*(?::[^=\n]*)?=(?!=)", re.M
)
REVISES_RE = re.compile(r"^Revises:[^\n]*$", re.M)
#: FALLBACK ONLY, for text :mod:`tokenize` refuses. It opens a mask at any
#: triple quote — including one inside ``'"""'``, a comment, or behind a
#: backslash — so it can blank a real declaration.
TRIPLE_QUOTED_RE = re.compile(r'("""|\'\'\')(?:.|\n)*?\1')
_STRING_PREFIX_RE = re.compile(r"^[A-Za-z]*")
#: ``(start, end)`` token-type pairs delimiting an f-/t-string on Pythons whose
#: tokenizer splits them (3.12+ and 3.14+); absent names are skipped.
_SPLIT_STRING_TOKENS = tuple(
    (getattr(tokenize, start), getattr(tokenize, end))
    for start, end in (
        ("FSTRING_START", "FSTRING_END"),
        ("TSTRING_START", "TSTRING_END"),
    )
    if hasattr(tokenize, start) and hasattr(tokenize, end)
)


def _is_triple_quoted(token_text: str) -> bool:
    """Does a string token (or an f-string start) open with a triple quote?"""
    return _STRING_PREFIX_RE.sub("", token_text, count=1).startswith(('"""', "'''"))


def _string_spans(text: str) -> list[tuple[int, int]]:
    """``(start, end)`` offsets of every triple-quoted or multi-line string.

    Read with :mod:`tokenize`, which knows what a string IS: a triple quote
    inside a single-quoted literal, a comment, or behind a backslash escape is
    not a delimiter. Single-line single-quoted strings are left alone — a
    pin's own value is one. Raises whatever :mod:`tokenize` raises.
    """
    line_starts = [0]
    for line in text.split("\n")[:-1]:
        line_starts.append(line_starts[-1] + len(line) + 1)

    def offset(position: tuple[int, int]) -> int:
        row, col = position
        return line_starts[row - 1] + col

    starts = {start: end for start, end in _SPLIT_STRING_TOKENS}
    ends = set(starts.values())
    spans: list[tuple[int, int]] = []
    opened: list[tuple[tuple[int, int], bool]] = []
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        if token.type == tokenize.STRING:
            if _is_triple_quoted(token.string) or token.start[0] != token.end[0]:
                spans.append((offset(token.start), offset(token.end)))
        elif token.type in starts:
            opened.append((token.start, _is_triple_quoted(token.string)))
        elif token.type in ends and opened:
            start, triple = opened.pop()
            if triple or start[0] != token.end[0]:
                spans.append((offset(start), offset(token.end)))
    return spans


def _mask_triple_quoted(source: str) -> str:
    """``source`` with every triple-quoted string blanked, offsets preserved.

    A docstring quoting ANOTHER revision's ``_REVISION_ID = "x"`` line — which
    is how these tests explain themselves — would otherwise qualify the file
    for the wrong revision, and a quoted pin line would be listed as a pin.
    Newlines are kept and every other character becomes a space, so a match
    offset in the masked text is the same offset in the original.

    String spans come from :mod:`tokenize`. Only when it refuses the text (a
    half-written file) does this fall back to :data:`TRIPLE_QUOTED_RE`, whose
    known misreads are named on the pattern.
    """
    text = source.replace("\r", " ")
    try:
        spans = _string_spans(text)
    except Exception:
        # Bare `Exception`, deliberately. The input is a PR author's test file,
        # and the tokenizer does not confine itself to TokenError /
        # IndentationError / SyntaxError: on stock CPython 3.12.14 and 3.13.5,
        # `" }\n\x00"` (a space, `}`, newline, NUL) makes `generate_tokens`
        # raise SystemError — while the near-misses `"' }\n\x00"` and
        # `"}\n\x00"` raise TokenError. SystemError escaped the narrower clause
        # and crashed the notifier's whole sweep (exit 1, no comments posted). Masking only chooses advice WORDING, so any
        # failure must degrade to the regex rather than abort the run.
        #
        # Known fallback misread, accepted: an unterminated `"""` is not masked
        # by the regex, so a pin line quoted after it can surface as a phantom
        # mismatched pin. It is named for a human, never rewritten.
        return TRIPLE_QUOTED_RE.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)
    chars = list(text)
    for start, end in spans:
        for index in range(start, end):
            if chars[index] != "\n":
                chars[index] = " "
    return "".join(chars)


def _line_at(source: str, start: int, end: int) -> str:
    """The original text of ``source[start:end]``, CR stripped."""
    return source[start:end].replace("\r", "")


@dataclass(frozen=True)
class ParentPin:
    """One ``_PARENT_REVISION_ID`` line that must move with the re-point."""

    path: Path
    lineno: int
    before: str
    after: str


@dataclass(frozen=True)
class ComputedPin:
    """A ``_PARENT_REVISION_ID`` computed at runtime — a human must check it."""

    path: Path
    lineno: int
    line: str


@dataclass(frozen=True)
class RepointSites:
    """The exact before -> after lines for re-pointing ONE revision.

    ``down_revision`` and ``revises`` are ``(before, after)``. ``before`` is
    ``None`` when the revision's source was not available to read, and
    ``revises`` is ``None`` when the source was read and holds no ``Revises:``
    line — two different statements, which renderers must not merge.

    ``pins`` empty is NOT proof the test has no pin: the matcher only knows the
    ``_PARENT_REVISION_ID`` spelling, and it only saw the files it was handed.
    Renderers must say that rather than stay silent.
    """

    revision: str
    path: Path | None
    old_parent: str | None
    new_parent: str
    down_revision: tuple[str | None, str]
    revises: tuple[str | None, str] | None
    pins: tuple[ParentPin, ...]
    computed_pins: tuple[ComputedPin, ...] = ()
    """Pins in this revision's test that are not literals; checked by hand."""
    mismatched_pins: tuple[MismatchedPin, ...] = ()
    """Literal pins in this revision's test naming something OTHER than
    ``old_parent``. Not rewritten, but named — "no pin found" would be false."""
    parent_unparsed: bool = False
    """``down_revision``'s right-hand side held no parent literal (``= PARENT``).

    Distinct from a true chain root, whose right-hand side IS ``None``: both
    leave ``old_parent`` as ``None``, but only a root may be described that way.
    """


def _qualifying_sources(
    test_sources: dict[Path, str], revision: str
) -> list[tuple[Path, str, str]]:
    """``(path, original, masked)`` for files that DECLARE ``revision``.

    The declaration is read from the masked text, so a docstring quoting some
    other test's ``_REVISION_ID = "x"`` line qualifies nothing.
    """
    out: list[tuple[Path, str, str]] = []
    for path in sorted(test_sources):
        source = test_sources[path]
        masked = _mask_triple_quoted(source)
        declared = {m.group(2) for m in PIN_REVISION_RE.finditer(masked)}
        if revision in declared:
            out.append((path, source, masked))
    return out


def find_parent_pins(
    test_sources: dict[Path, str],
    revision: str,
    old_parent: str | None,
    new_parent: str,
) -> tuple[ParentPin, ...]:
    """Every ``_PARENT_REVISION_ID`` pin that names ``old_parent`` for ``revision``.

    A file qualifies only when it declares ``_REVISION_ID = "<revision>"`` —
    a pin in some other revision's test is not this re-point's business — and
    a pin line is listed only when its literal IS ``old_parent``. A pin that
    already names something else is deliberately not listed: rewriting it
    would assert a parent this graph never showed it had.

    ``after`` changes only the literal: indentation, quote style, annotation
    and any trailing ``# comment`` are kept, so the advice never tells an
    author to delete something they wrote.

    ``old_parent is None`` (a chain root, ``down_revision = None``) matches
    nothing, because no string pin can name ``None``.
    """
    if old_parent is None:
        return ()
    found: list[ParentPin] = []
    for path, source, masked in _qualifying_sources(test_sources, revision):
        for match in PIN_PARENT_RE.finditer(masked):
            # Value read from the ORIGINAL text, exactly as the mismatched
            # finder does, so the two buckets cannot disagree about one line.
            value = source[match.start("value") : match.end("value")]
            if value != old_parent:
                continue
            line = _line_at(source, match.start(), match.end()).rstrip()
            if not PIN_PARENT_RE.fullmatch(line):
                # ONE predicate for "a plain literal pin", shared with the
                # computed finder. `= "a" \"\"\"b\"\"\"` matches on the MASKED line
                # (the triple-quoted half is blanked) but is not a plain literal
                # on the original, so it belongs to computed — never to both.
                continue
            offset = match.start("value") - match.start()
            after = line[:offset] + new_parent + line[offset + len(old_parent) :]
            lineno = source.count("\n", 0, match.start()) + 1
            found.append(ParentPin(path, lineno, line, after))
    return tuple(found)


def find_computed_parent_pins(
    test_sources: dict[Path, str], revision: str
) -> tuple[ComputedPin, ...]:
    """``_PARENT_REVISION_ID`` assignments in ``revision``'s test that are NOT literals.

    ``_PARENT_REVISION_ID = _parent_revision_id()`` is on ``main`` today. It
    cannot be rewritten and usually follows ``down_revision`` by itself, but
    that is a property of the function this cannot read — so it is named for a
    human rather than silently counted as "no pin".
    """
    found: list[ComputedPin] = []
    for path, source, masked in _qualifying_sources(test_sources, revision):
        # The LEFT-hand side is found in the MASKED text, so a pin line quoted
        # inside a docstring is ignored. The RIGHT-hand side is judged on the
        # ORIGINAL line: masking blanks every triple-quoted string, including
        # one that IS the pin's value (`_PARENT_REVISION_ID = """a"""`), and
        # judging the blanked text reported such a pin as nothing at all —
        # "no pin found" about a file that has one.
        for match in PIN_PARENT_ASSIGN_RE.finditer(masked):
            line_end = source.find("\n", match.start())
            line = _line_at(
                source, match.start(), len(source) if line_end == -1 else line_end
            ).rstrip()
            rhs = line[match.end() - match.start() :].strip()
            if not rhs or PIN_PARENT_RE.fullmatch(line):
                continue  # no value, or a plain literal the other finders own
            lineno = source.count("\n", 0, match.start()) + 1
            found.append(ComputedPin(path, lineno, line))
    return tuple(found)


def no_pin_found_text(revision: str) -> str:
    """The ONE wording for "the matcher found no pin" — never read as absent."""
    return (
        f"no `_PARENT_REVISION_ID` pin found for {revision} — if its test pins "
        "the parent under another name, update it too"
    )


def computed_pin_text() -> str:
    """The ONE wording for a pin this matcher cannot rewrite."""
    return "a `_PARENT_REVISION_ID` is computed, not literal — check it by hand"


@dataclass(frozen=True)
class MismatchedPin:
    """A literal ``_PARENT_REVISION_ID`` naming something other than the old parent."""

    path: Path
    lineno: int
    line: str
    value: str


def find_mismatched_parent_pins(
    test_sources: dict[Path, str], revision: str, old_parent: str | None
) -> tuple[MismatchedPin, ...]:
    """Literal pins in ``revision``'s test whose value is NOT ``old_parent``.

    :func:`find_parent_pins` deliberately does not rewrite these. They are
    still reported, because a renderer that saw no rewrite would otherwise say
    "no pin found" about a file that plainly has one — it is stale already, or
    pins something this graph does not show, and either way a human decides.
    With ``old_parent is None`` (a chain root) every literal pin is listed.
    """
    found: list[MismatchedPin] = []
    for path, source, masked in _qualifying_sources(test_sources, revision):
        for match in PIN_PARENT_RE.finditer(masked):
            value = source[match.start("value") : match.end("value")]
            if value == old_parent:
                continue
            line = _line_at(source, match.start(), match.end()).rstrip()
            if not PIN_PARENT_RE.fullmatch(line):
                continue  # not a plain literal on the original line: computed's
            lineno = source.count("\n", 0, match.start()) + 1
            found.append(MismatchedPin(path, lineno, line, value))
    return tuple(found)


def mismatched_pin_text(
    location: str,
    value: str,
    old_parent: str | None,
    *,
    new_parent: str | None = None,
    parent_unparsed: bool = False,
) -> str:
    """The ONE wording for a literal pin that does not name the old parent.

    Three different statements, kept apart because each asks something else of
    the reader:

    * the pin ALREADY names ``new_parent`` — nothing to change there;
    * ``down_revision`` had no parent literal to read (``= PARENT``), so there
      is no old parent to compare against — printing ``not None`` would claim
      a chain root nobody declared;
    * otherwise the pin names a parent other than the old one.
    """
    if new_parent is not None and value == new_parent:
        return (
            f'`_PARENT_REVISION_ID` in {location} already names the target "{value}"'
            " — nothing to change there"
        )
    if parent_unparsed:
        return (
            f'`_PARENT_REVISION_ID` in {location} names "{value}"; no parent literal'
            " parsed from `down_revision` — check it by hand"
        )
    old = f'"{old_parent}"' if old_parent is not None else "None"
    return f'`_PARENT_REVISION_ID` in {location} names "{value}", not {old} — check it'


def read_test_sources(
    tests_dir: Path, unreadable: list[Path] | None = None
) -> dict[Path, str] | None:
    """``{path: text}`` for every ``*.py`` under ``tests_dir`` naming a pin.

    Only files that contain ``_PARENT_REVISION_ID`` at all are kept, so the
    dict stays small; :func:`find_parent_pins` does the real matching.
    ``None`` — not ``{}`` — when the directory does not exist, because "could
    not search" must not render as "searched and found nothing".

    A file that cannot be read is appended to ``unreadable`` when given. A
    caller seeing it non-empty must treat the search as INCOMPLETE — the pin
    may be in exactly that file — and say UNKNOWN, not "no pin found".
    """
    if not tests_dir.is_dir():
        return None
    found: dict[Path, str] = {}
    for path in sorted(tests_dir.rglob("*.py")):
        try:
            # INSIDE the `try`, deliberately. `Path.is_file()` swallows only
            # ENOENT/ENOTDIR/EBADF/ELOOP: for a file in a directory that can be
            # listed but not entered (mode 0600) it RAISES PermissionError,
            # which outside the `try` crashed the counter instead of marking
            # that file unreadable.
            if not path.is_file():
                # A directory or dangling symlink named `*.py` holds no pin, and
                # counting it unreadable would make EVERY run's search UNKNOWN.
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            if unreadable is not None:
                unreadable.append(path)
            continue
        if "_PARENT_REVISION_ID" in text:
            found[path] = text
    return found


def old_parent_of(scan: Scan, revision: str) -> str | None:
    """The single parent ``revision`` currently declares, or ``None``.

    A fork root is never a merge revision (those are ``blocked``), so there is
    at most one string literal to read.
    """
    parents = parent_refs(scan.revisions.get(revision, ""))
    return parents[0] if len(parents) == 1 else None


def repoint_sites(
    scan: Scan,
    revision: str,
    new_parent: str,
    revision_source: str | None,
    test_sources: dict[Path, str],
) -> RepointSites:
    """All three edit sites for re-pointing ``revision`` onto ``new_parent``."""
    old_parent = old_parent_of(scan, revision)
    # `old_parent is None` has two causes that must not share wording: a true
    # chain root (the right-hand side IS `None`) and a right-hand side holding
    # no string literal at all (`down_revision = PARENT`).
    # A wrapped root (`= (  # note\n    None\n)`) is a root too, so the test
    # reads the token stream rather than comparing the comment-split text.
    parent_unparsed = (
        old_parent is None and root_none(scan.revisions.get(revision, "None")) is None
    )
    down_before: str | None = None
    down_after = f'down_revision: str | Sequence[str] | None = "{new_parent}"'
    revises: tuple[str | None, str] | None = (None, f"Revises: {new_parent}")
    if revision_source is not None:
        down_match = DOWN_RE.search(revision_source)
        if down_match:
            down_before = down_match.group(0).replace("\r", "").rstrip()
            # Keep the author's own left-hand side (annotated or legacy) AND
            # any trailing `# comment`: only the parent literal changes, so the
            # advice never tells an author to delete what they wrote.
            lhs = down_before[: down_match.start(1) - down_match.start(0)]
            rhs = down_before[len(lhs) :]
            # The old parent's literal is located on the SAME token stream
            # `parent_refs` reads, so a comment is skipped wherever it sits —
            # including on an earlier line of a wrapped right-hand side, where a
            # `partition("#")` would swallow every line after it as "comment"
            # and the advice would no longer parse as Python.
            literal = next(
                (
                    m
                    for m in _RHS_TOKEN_RE.finditer(rhs)
                    if old_parent is not None and m.group(1) == old_parent
                ),
                None,
            )
            if literal is not None:
                quote = rhs[literal.start()]
                down_after = (
                    lhs
                    + rhs[: literal.start()]
                    + f"{quote}{new_parent}{quote}"
                    + rhs[literal.end() :]
                )
            elif (root := root_none(rhs)) is not None:
                # A chain root: replace the `None` token itself, found on the
                # same token stream, so a wrapped `= (  # note\n    None\n)`
                # keeps its parens and comment and the advice still parses.
                down_after = (
                    lhs + rhs[: root.start()] + f'"{new_parent}"' + rhs[root.end() :]
                )
            else:
                # No readable literal and no `None`: write the target, keeping
                # whatever spacing preceded a comment.
                value, hash_sign, comment = split_comment(rhs)
                trailing = value[len(value.rstrip()) :]
                down_after = lhs + f'"{new_parent}"' + trailing + hash_sign + comment
        revises_match = REVISES_RE.search(revision_source)
        revises = (
            (
                revises_match.group(0).replace("\r", "").rstrip(),
                f"Revises: {new_parent}",
            )
            if revises_match
            else None
        )
    return RepointSites(
        revision=revision,
        path=scan.paths.get(revision),
        old_parent=old_parent,
        new_parent=new_parent,
        down_revision=(down_before, down_after),
        revises=revises,
        pins=find_parent_pins(test_sources, revision, old_parent, new_parent),
        computed_pins=find_computed_parent_pins(test_sources, revision),
        mismatched_pins=find_mismatched_parent_pins(test_sources, revision, old_parent),
        parent_unparsed=parent_unparsed,
    )


def plan_repoint_sites(
    scan: Scan,
    remediation: Remediation,
    sources: dict[Path, str],
    test_sources: dict[Path, str],
) -> dict[str, RepointSites]:
    """``{revision: RepointSites}`` for every edit a single-target remedy names.

    Empty when the remedy has no single ``target`` — the ``chain`` and
    target-less ``blocked`` arms name roots but no parent to adopt, and this
    will not invent one.
    """
    if remediation.target is None:
        return {}
    return {
        revision: repoint_sites(
            scan,
            revision,
            remediation.target,
            sources.get(path) if path is not None else None,
            test_sources,
        )
        for revision, path in remediation.edits
    }
