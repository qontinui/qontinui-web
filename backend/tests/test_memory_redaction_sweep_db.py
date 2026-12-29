"""DB-backed tests for ``POST /memory/redaction-sweep``.

Same fixtures as ``tests/test_memory_api_db.py``. Every planted secret is random
and inserted by SQL: through the API it would be redacted on the way in.
"""

from __future__ import annotations

import asyncio
import base64
import json
import secrets
from collections.abc import Awaitable, Callable, Generator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from structlog.testing import capture_logs

from app.api.v1.api import api_router
from app.api.v1.endpoints.memory import MemoryPrincipal
from app.core.config import SHIPPED_DEFAULT_SECRET_KEY, settings
from app.services import memory_store as store
from app.services.memory_vectors import EMBEDDING_MODEL_TAG
from tests.conftest import pgvector_test_engine
from tests.test_memory_api_db import (
    _FIXTURE_DEVICE_ID,
    _SETUP_SQL,
    MemoryClient,
    _client_vector,
    _exec,
)
from tests.test_memory_bridge_db import _MEMORIES_SQL

PATH = "/api/v1/memory/redaction-sweep"
OLD = datetime(2026, 7, 10, 12, 0, 0, tzinfo=UTC)
_TABLES = ("memory_records", "memory_jobs", "memory_links", "memories")


@pytest.fixture(scope="module")
def memory_engine(
    request: pytest.FixtureRequest,
) -> Generator[AsyncEngine, None, None]:
    yield from pgvector_test_engine(request, _SETUP_SQL, _MEMORIES_SQL)


class Planted:
    """Seeds rows, runs sweeps, and checks that nothing planted gets out."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.engine = engine
        self.mc = MemoryClient(engine)
        # The whole API as `app.main` mounts it, so these tests also prove that
        # the route is registered.
        self.mc.client.app.include_router(api_router, prefix="/api/v1")  # type: ignore[attr-defined]
        self.tenant = self.mc.tenant_id
        self.secrets: list[str] = []

    def secret(self) -> str:
        value = f"a1{secrets.token_hex(12)}"
        self.secrets.append(value)
        return value

    def url(self) -> str:
        return f"see postgres://app:{self.secret()}@db/x"

    def memory(self, content: str, *, title: str = "note", **columns: Any) -> UUID:
        row: dict[str, Any] = {
            "memory_id": uuid4(),
            "tenant_id": self.tenant,
            "scope": "tenant",
            "scope_ref": None,
            "title": title,
            "content": content,
            "content_hash": store._content_hash(content),
            "embedding": str(_client_vector(content)),
            "embedding_model": EMBEDDING_MODEL_TAG,
            "created_at": OLD,
            "updated_at": OLD,
            "valid_until": None,
            "superseded_by": None,
            "is_tombstone": False,
            "source": "{}",
            "anchors": "[]",
            **columns,
        }
        casts = {"embedding": "vector", "source": "jsonb", "anchors": "jsonb"}
        values = ", ".join(
            f"CAST(:{c} AS {casts[c]})" if c in casts else f":{c}" for c in row
        )
        _exec(
            self.engine,
            [
                f"INSERT INTO coord.memory_records (kind, {', '.join(row)}) "
                f"VALUES ('fact', {values})"
            ],
            **row,
        )
        return row["memory_id"]

    def job(
        self,
        targets: list[UUID],
        inputs: list[str],
        *,
        status: str,
        kind: str = "embedding",
        result: Any = None,
        job_id: UUID | None = None,
    ) -> UUID:
        job_id = job_id or uuid4()
        _exec(
            self.engine,
            [
                """
                INSERT INTO coord.memory_jobs
                    (job_id, tenant_id, kind, target_ids, input_texts, result,
                     status, claimed_at, input_hash)
                VALUES (:job_id, :tenant, :kind, CAST(:targets AS uuid[]),
                        CAST(:inputs AS jsonb), CAST(:result AS jsonb), :status,
                        now(), :hash)
                """
            ],
            job_id=job_id,
            tenant=self.tenant,
            kind=kind,
            targets=[str(t) for t in targets],
            inputs=json.dumps(inputs),
            result=None if result is None else json.dumps(result),
            status=status,
            hash=f"h-{job_id}",
        )
        return job_id

    def link(self, source: UUID, target: UUID, description: str) -> None:
        _exec(
            self.engine,
            [
                "INSERT INTO coord.memory_links "
                "(tenant_id, source_id, target_id, relation, description) "
                "VALUES (:t, :s, :d, 'related', :text)"
            ],
            t=self.tenant,
            s=source,
            d=target,
            text=description,
        )

    def post(self, **body: Any) -> httpx.Response:
        """One request. No response and no log line may hold a planted secret."""
        with capture_logs() as logs:
            response = self.mc.client.post(PATH, json=body)
        told = response.text + repr(logs)
        assert not [s for s in self.secrets if s in told]
        self.logs = logs
        return response

    def dry(self, **body: Any) -> dict[str, Any]:
        response = self.post(**body)
        assert response.status_code == 200, response.text
        return response.json()

    def apply(self, expect_rows: int, **body: Any) -> dict[str, Any]:
        response = self.post(
            apply=True, expect_rows=expect_rows, approval_ref=str(uuid4()), **body
        )
        assert response.status_code == 200, response.text
        return response.json()

    def row(self, memory_id: UUID) -> Any:
        return self.query(
            "SELECT * FROM coord.memory_records WHERE memory_id = :id", id=memory_id
        )[0]

    def jobs_text(self) -> str:
        return "\n".join(self.everything()[_TABLES.index("memory_jobs")])

    def query(self, sql: str, **params: Any) -> list[Any]:
        return self.run(lambda s: _all(s, sql, params))

    def run[T](self, fn: Callable[[AsyncSession], Awaitable[T]]) -> T:
        async def _go() -> T:
            async with async_sessionmaker(self.engine)() as session:
                result = await fn(session)
                await session.commit()
                return result

        return asyncio.run(_go())

    def everything(self) -> list[list[str]]:
        """Every row of every table as text. Plain strings, because the repr of
        a SQLAlchemy row cuts long values short and could hide a secret."""
        return [
            [
                row.whole
                for row in self.query(
                    f"SELECT CAST(t AS text) AS whole FROM coord.{table} t ORDER BY 1"
                )
            ]
            for table in _TABLES
        ]


async def _all(session: AsyncSession, sql: str, params: dict[str, Any]) -> list[Any]:
    return list((await session.execute(text(sql), params)).all())


@pytest.fixture()
def planted(memory_engine: AsyncEngine) -> Planted:
    _exec(memory_engine, [f"DELETE FROM coord.{t}" for t in _TABLES[::-1]])
    return Planted(memory_engine)


def _job_and_link_ids(planted: Planted) -> list[UUID]:
    """The ids of the jobs and links, which a page can end at too."""
    return [
        UUID(str(row[0]))
        for sql in (
            "SELECT job_id FROM coord.memory_jobs WHERE tenant_id = :t",
            "SELECT link_id FROM coord.memory_links WHERE tenant_id = :t",
        )
        for row in planted.query(sql, t=planted.tenant)
    ]


def _pair(
    planted: Planted, first: dict[str, Any], second: dict[str, Any]
) -> list[UUID]:
    """Two live rows that redaction makes equal, the first one older."""
    prefix, suffix = "see postgres://app:", "@db/x"
    return [
        planted.memory(f"{prefix}{planted.secret()}{suffix}", **columns)
        for columns in ({**first}, {"created_at": OLD + timedelta(days=1), **second})
    ]


HELD = {"source": '{"lifecycle_hold": true}'}


def _agent(ref: UUID) -> dict[str, Any]:
    return {"scope": "agent", "scope_ref": str(ref)}


def _anchors(*names: str) -> dict[str, Any]:
    return {"anchors": json.dumps([{"type": "flag", "name": n} for n in names])}


class TestDryRun:
    def test_counts_every_state_and_writes_nothing(self, planted: Planted) -> None:
        clean = planted.memory("nothing to hide here")
        ids = {
            "live": planted.memory(planted.url()),
            "superseded": planted.memory(planted.url(), superseded_by=clean),
            "expired": planted.memory(planted.url(), valid_until=OLD),
            "deleted": planted.memory(
                planted.url(), is_tombstone=True, valid_until=OLD, **HELD
            ),
        }
        before = planted.everything()

        page = planted.dry()

        assert planted.everything() == before
        assert page["apply"] is False and page["applied"] is None
        assert page["next_after"] is None
        assert page["rows_matched"] == 4 and page["rows_hidden"] == 0
        for state, memory_id in ids.items():
            counts = page["by_state"][state]
            assert counts["rows_read"] == (2 if state == "live" else 1)
            assert counts["rows_matched"] == 1
            assert counts["held_rows_matched"] == (state == "deleted")
            assert counts["matches"] == {"url_userinfo": {"likely": 1}}
            assert {
                "memory_id": str(memory_id),
                "state": state,
                "held": state == "deleted",
                "lines": [1],
            } in page["rows"]

    def test_counts_rows_the_list_route_hides(self, planted: Planted) -> None:
        live = planted.memory(planted.url())
        planted.memory(planted.url(), is_tombstone=True)
        client = planted.mc.client

        listed = client.get("/api/v1/memory/records").json()["records"]
        response = client.post("/api/v1/memory/redaction-sweep", json={})

        assert [r["memory_id"] for r in listed] == [str(live)]
        assert response.status_code == 200
        assert response.json()["rows_matched"] == 2

    def test_names_the_title_as_line_0(self, planted: Planted) -> None:
        planted.memory(f"one\ntwo\n{planted.url()}", title=f"pw {planted.url()}")

        assert planted.dry()["rows"][0]["lines"] == [0, 3]

    def test_counts_source_anchors_and_bridge_sources_and_never_writes_them(
        self, planted: Planted
    ) -> None:
        memory_id = planted.memory(
            "clean",
            source=json.dumps({"memory_name": planted.url()}),
            anchors=json.dumps([{"type": "flag", "name": planted.url()}]),
        )
        _exec(
            planted.engine,
            [
                "INSERT INTO coord.memories (name, version, content, tenant_id) "
                "VALUES ('m', 1, :content, :tenant)"
            ],
            content=planted.url(),
            tenant=planted.tenant,
        )
        before = planted.everything()

        page = planted.apply(0)

        assert planted.everything() == before
        for place in ("source", "anchors", "memories_latest"):
            assert page[place]["matched"] == 1, place
        assert page["source_or_anchor_rows"] == [str(memory_id)]

    def test_counts_but_does_not_name_a_row_the_caller_may_not_read(
        self, planted: Planted
    ) -> None:
        planted.memory(planted.url(), scope="session", scope_ref=str(uuid4()))
        planted.memory(planted.url(), **_agent(uuid4()))
        own = planted.memory(planted.url(), **_agent(_FIXTURE_DEVICE_ID))

        page = planted.dry()

        assert page["rows_matched"] == 3 and page["rows_hidden"] == 2
        assert [r["memory_id"] for r in page["rows"]] == [str(own)]

    def test_pages_cover_every_table_once(self, planted: Planted) -> None:
        ids = [planted.memory(f"{i} {planted.url()}") for i in range(5)]
        for memory_id in ids:
            planted.job([memory_id], [planted.url()], status="done")
            planted.job([memory_id], [planted.url()], status="failed")
        planted.link(ids[0], ids[1], planted.url())

        rows, jobs, links, after, pages = [], 0, 0, None, 0
        every_id = [*ids, *_job_and_link_ids(planted)]
        while True:
            page = planted.dry(limit=2, after=after)
            assert page["rows_matched"] <= 2 and page["jobs"]["read"] <= 2
            rows += [r["memory_id"] for r in page["rows"]]
            jobs += page["jobs"]["matched"]
            links += page["links"]["matched"]
            pages += 1
            if (after := page["next_after"]) is None:
                break
            # A page can end at a row the caller may not read.
            opened = base64.urlsafe_b64decode(after)
            assert not [
                i
                for i in every_id
                if str(i) in after or i.hex in after or i.bytes in opened
            ]

        assert sorted(rows) == sorted(map(str, ids))
        assert (jobs, links) == (10, 1)
        assert pages >= 5


class TestRefusals:
    def test_a_page_starts_only_at_a_cursor_this_tenant_was_given(
        self, planted: Planted
    ) -> None:
        # Free choice of `after` would let a caller find the ids of rows it may
        # not read, by watching where the counts change.
        for i in range(2):
            planted.memory(f"{i} {planted.url()}")
        cursor = planted.dry(limit=1)["next_after"]
        assert planted.dry(limit=1, after=cursor)["rows_matched"] == 1

        changed = cursor[:40] + ("A" if cursor[40] != "A" else "B") + cursor[41:]
        assert planted.post(after=changed).status_code == 400
        planted.mc.as_tenant(uuid4())
        for after in (cursor, str(UUID(int=0)), "é"):
            response = planted.post(after=after)
            assert response.status_code == 400, after

    def test_a_published_key_makes_no_cursor(
        self, planted: Planted, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        for i in range(2):
            planted.memory(f"{i} {planted.url()}")
        before = planted.everything()
        monkeypatch.setattr(settings, "SECRET_KEY", SHIPPED_DEFAULT_SECRET_KEY)
        monkeypatch.setenv("TESTING", "0")
        body = {"apply": True, "expect_rows": 1, "approval_ref": str(uuid4())}

        assert planted.post(limit=1, **body).status_code == 503
        assert planted.post(after="x").status_code == 503
        assert planted.everything() == before
        # One page needs no cursor.
        assert planted.dry()["next_after"] is None

    @pytest.mark.parametrize("missing", ["approval_ref", "expect_rows"])
    def test_an_apply_needs_an_approval_and_a_count(
        self, planted: Planted, missing: str
    ) -> None:
        planted.memory(planted.url())
        before = planted.everything()
        body = {"apply": True, "approval_ref": str(uuid4()), "expect_rows": 1}
        del body[missing]

        response = planted.post(**body)

        assert response.status_code == 422 and missing in response.text
        assert planted.everything() == before

    def test_another_count_than_expected_writes_nothing(self, planted: Planted) -> None:
        planted.memory(planted.url())
        before = planted.everything()

        response = planted.post(apply=True, expect_rows=2, approval_ref=str(uuid4()))

        assert response.status_code == 409
        assert planted.everything() == before


class TestApply:
    def test_rewrites_every_state_and_what_is_made_from_the_text(
        self, planted: Planted
    ) -> None:
        clean = planted.memory("nothing to hide here")
        ids = [
            planted.memory(f"live {planted.url()}", **HELD),
            planted.memory(planted.url(), superseded_by=clean, valid_until=OLD),
            planted.memory(f"expired {planted.url()}", valid_until=OLD),
            planted.memory(f"deleted {planted.url()}", is_tombstone=True),
        ]
        before = {i: planted.row(i) for i in [clean, *ids]}
        ref = str(uuid4())

        response = planted.post(apply=True, expect_rows=4, approval_ref=ref)

        assert response.json()["applied"]["rows_rewritten"] == 4
        assert planted.row(clean) == before[clean]
        for memory_id in ids:
            old, new = before[memory_id], planted.row(memory_id)
            assert "postgres://app:[REDACTED:url_userinfo]@db/x" in new.content
            assert new.content_hash == store._content_hash(new.content)
            assert new.embedding is None and new.embedding_model is None
            assert new.updated_at > old.updated_at
            assert "redact" in new.content_tsv and "redact" not in old.content_tsv
            for column in ("superseded_by", "valid_until", "is_tombstone", "source"):
                assert getattr(new, column) == getattr(old, column), column
        (line,) = [
            entry
            for entry in planted.logs
            if entry["event"] == "memory_redaction_sweep_applied"
        ]
        assert line["approval_ref"] == ref and line["rows_rewritten"] == 4

    def test_a_title_only_match_keeps_the_vector(self, planted: Planted) -> None:
        memory_id = planted.memory("clean", title=planted.url())
        before = planted.row(memory_id)

        planted.apply(1)

        row = planted.row(memory_id)
        assert row.title.count("[REDACTED:") == 1
        assert (row.content_hash, row.embedding) == (
            before.content_hash,
            before.embedding,
        )

    def test_a_second_run_changes_nothing(self, planted: Planted) -> None:
        a = planted.memory(
            f"?password={planted.secret()}&x=1&token={planted.secret()} "
            f"secret = eyJ{planted.secret()}.{planted.secret()}-{planted.secret()}"
        )
        planted.job([a], [planted.url()], status="done")
        planted.link(a, planted.memory("other"), planted.url())
        planted.apply(1)
        after_first = planted.everything()

        page = planted.apply(0)

        assert planted.everything() == after_first
        assert not any(planted.dry()[k]["matched"] for k in ("jobs", "links"))
        assert not any(page["applied"][k] for k in page["applied"])
        assert not [s for s in planted.secrets if s in repr(after_first)]

    def test_another_tenants_rows_do_not_move(self, planted: Planted) -> None:
        mine, planted.tenant = planted.tenant, uuid4()
        a = planted.memory(planted.url())
        # What the caller's own row becomes: not its twin, in another tenant.
        planted.memory("see postgres://app:[REDACTED:url_userinfo]@db/x")
        planted.job([a], [planted.url()], status="done")
        planted.link(a, a, planted.url())
        before = planted.everything()
        planted.tenant = mine
        own = planted.memory(planted.url())

        page = planted.apply(1)

        assert page["applied"]["rows_rewritten"] == 1
        assert page["applied"]["rows_merged"] == 0
        assert page["jobs"]["read"] == page["links"]["read"] == 0
        assert planted.row(own).superseded_by is None
        _exec(
            planted.engine,
            ["DELETE FROM coord.memory_records WHERE memory_id = :id"],
            id=own,
        )
        assert planted.everything() == before

    def test_a_row_whose_new_content_another_write_takes_is_left(
        self, planted: Planted
    ) -> None:
        lost, other = (planted.memory(f"{i} {planted.url()}") for i in range(2))
        before = planted.row(lost)
        redacted = "0 see postgres://app:[REDACTED:url_userinfo]@db/x"

        async def race() -> httpx.Response:
            async with async_sessionmaker(planted.engine)() as writer:
                await writer.execute(
                    text(
                        "INSERT INTO coord.memory_records "
                        "(tenant_id, scope, kind, title, content, content_hash) "
                        "VALUES (:t, 'tenant', 'fact', 'new', :c, :h)"
                    ),
                    {
                        "t": planted.tenant,
                        "c": redacted,
                        "h": store._content_hash(redacted),
                    },
                )
                ref = str(uuid4())
                sweeping = asyncio.create_task(
                    asyncio.to_thread(
                        planted.post, apply=True, expect_rows=2, approval_ref=ref
                    )
                )
                # Commit only once the sweep waits for this insert.
                async with async_sessionmaker(planted.engine)() as watcher:
                    async with asyncio.timeout(30):
                        while not await watcher.scalar(
                            text(
                                "SELECT count(*) FROM pg_stat_activity "
                                "WHERE wait_event_type = 'Lock' "
                                "AND datname = current_database() "
                                "AND query LIKE '%UPDATE coord.memory_records%'"
                            )
                        ):
                            await watcher.rollback()
                            await asyncio.sleep(0.05)
                await writer.commit()
                return await sweeping

        response = asyncio.run(race())

        assert response.status_code == 200, response.text
        applied = response.json()["applied"]
        assert (applied["rows_contended"], applied["rows_rewritten"]) == (1, 1)
        assert planted.row(lost) == before
        assert "[REDACTED:" in planted.row(other).content
        # The next run finds the twin that is there now.
        assert planted.apply(1)["applied"]["rows_merged"] == 1

    @pytest.mark.parametrize(
        ("code", "status"), [("40P01", 409), ("23514", None)], ids=["deadlock", "other"]
    )
    def test_a_deadlock_is_a_retryable_refusal_that_wrote_nothing(
        self,
        planted: Planted,
        monkeypatch: pytest.MonkeyPatch,
        code: str,
        status: int | None,
    ) -> None:
        from app.services import memory_redaction_sweep as sweep

        a, b = (planted.memory(f"{i} {planted.url()}") for i in range(2))
        planted.job([a, b], [planted.url(), "x"], status="done")
        before = planted.everything()
        rewrite, calls = sweep._rewrite_memory, []

        async def fail_second(session: AsyncSession, *args: Any) -> None:
            calls.append(1)
            if len(calls) == 2:
                raise_it = f"DO $$ BEGIN RAISE SQLSTATE '{code}'; END $$"
                await session.execute(text(raise_it))
            await rewrite(session, *args)

        monkeypatch.setattr(sweep, "_rewrite_memory", fail_second)
        body = {"apply": True, "expect_rows": 2, "approval_ref": str(uuid4())}
        if status is None:
            with pytest.raises(DBAPIError):
                planted.post(**body)
        else:
            response = planted.post(**body)
            assert response.status_code == status
            assert response.headers["Retry-After"] == "1"

        assert len(calls) == 2
        assert planted.everything() == before

    def test_an_edit_after_the_count_is_kept(
        self, planted: Planted, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from app.services import memory_redaction_sweep as sweep

        kept, cleaned = (planted.memory(f"{i} {planted.url()}") for i in range(2))
        edited = f"rewritten by hand, {planted.url()}"
        apply = sweep._apply

        async def edit_first(*args: Any) -> Any:
            async with async_sessionmaker(planted.engine)() as other:
                for memory_id, content in ((kept, edited), (cleaned, "no secret")):
                    await other.execute(
                        text(
                            "UPDATE coord.memory_records SET content = :c, "
                            "content_hash = :h WHERE memory_id = :id"
                        ),
                        {
                            "c": content,
                            "h": store._content_hash(content),
                            "id": memory_id,
                        },
                    )
                await other.commit()
            return await apply(*args)

        monkeypatch.setattr(sweep, "_apply", edit_first)
        planted.apply(2)

        row = planted.row(kept)
        assert row.content.startswith("rewritten by hand, ")
        assert "[REDACTED:url_userinfo]" in row.content
        assert row.content_hash == store._content_hash(row.content)
        assert planted.row(cleaned).content == "no secret"


class TestJobsAndLinks:
    def test_copies_are_redacted_and_the_input_hash_stays(
        self, planted: Planted
    ) -> None:
        a = planted.memory("clean")
        planted.job(
            [a, a],
            [planted.url(), "clean"],
            status="done",
            kind="synthesis",
            result={"result_text": planted.url()},
        )
        planted.job([a], [planted.url()], status="pending")
        planted.job([a], ["x"], status="failed", result={"reason": planted.url()})
        planted.link(a, a, planted.url())
        hashes = "SELECT input_hash FROM coord.memory_jobs ORDER BY 1"
        before = planted.query(hashes)

        applied = planted.apply(0)["applied"]

        assert (applied["jobs_rewritten"], applied["links_rewritten"]) == (3, 1)
        stored = repr(planted.everything())
        assert not [s for s in planted.secrets if s in stored]
        assert stored.count("[REDACTED:url_userinfo]") == 5
        assert planted.query(hashes) == before

    def test_a_claimed_job_and_its_rows_wait_for_a_later_run(
        self, planted: Planted
    ) -> None:
        content = planted.url()
        a = planted.memory(content, embedding=None, embedding_model=None)
        b = planted.memory(f"free {planted.url()}")
        job = planted.job([a], [content], status="claimed")

        assert planted.dry()["jobs"]["claimed_matched"] == 1
        applied = planted.apply(2)["applied"]

        assert applied["rows_skipped_claimed"] == applied["rows_rewritten"] == 1
        assert applied["jobs_rewritten"] == 0
        assert planted.row(a).content == content
        assert "[REDACTED:" in planted.row(b).content

        # The runner's late vector lands on the text it was made from ...
        planted.run(
            lambda s: store.record_embedding_result(
                s,
                planted.tenant,
                job,
                embeddings=[_client_vector(content)],
                embedding_model=EMBEDDING_MODEL_TAG,
            )
        )
        assert planted.row(a).embedding is not None
        # ... and the next run takes both.
        assert planted.apply(1)["applied"]["jobs_rewritten"] == 1
        assert planted.row(a).embedding is None
        assert content not in planted.row(a).content + planted.jobs_text()

    def test_a_pending_job_off_the_page_is_redacted_with_its_target(
        self, planted: Planted
    ) -> None:
        content = planted.url()
        a = planted.memory(content, memory_id=UUID(int=1))
        planted.memory("clean", memory_id=UUID(int=2))
        planted.job([a], [content], status="pending", job_id=UUID(int=9))

        page = planted.apply(1, limit=1)

        assert page["jobs"]["read"] == 0, "the job is on a later page"
        assert page["applied"]["jobs_rewritten"] == 1
        assert content not in planted.jobs_text()

    def test_a_vector_from_a_job_that_held_the_old_text_is_cleared(
        self, planted: Planted
    ) -> None:
        # The end of a race: the job was queued from the old text while a sweep
        # rewrote the row, and finished after it.
        a, b = planted.memory("[REDACTED:jwt] a"), planted.memory("clean b")
        planted.job([a, b], [planted.url(), "clean b"], status="done")

        applied = planted.apply(0)["applied"]

        assert applied["vectors_cleared"] == 1
        assert planted.row(a).embedding is None
        assert planted.row(b).embedding is not None


class TestRowsThatBecomeEqual:
    @pytest.mark.parametrize(
        ("first", "second", "survivor"),
        [
            pytest.param({}, {}, 0, id="older"),
            pytest.param({}, HELD, 1, id="held before older"),
            pytest.param(
                {**_agent(uuid4()), **HELD}, {}, 1, id="tenant scope before held"
            ),
            pytest.param(
                _agent(_FIXTURE_DEVICE_ID),
                _agent(_FIXTURE_DEVICE_ID),
                0,
                id="one private owner",
            ),
        ],
    )
    def test_one_supersedes_the_other(
        self,
        planted: Planted,
        first: dict[str, Any],
        second: dict[str, Any],
        survivor: int,
    ) -> None:
        pair = _pair(planted, first, second)

        applied = planted.apply(2)["applied"]

        assert (applied["rows_rewritten"], applied["rows_merged"]) == (2, 1)
        kept, gone = planted.row(pair[survivor]), planted.row(pair[1 - survivor])
        assert kept.superseded_by is None and kept.valid_until is None
        assert gone.superseded_by == kept.memory_id and gone.valid_until is not None
        assert kept.content == gone.content and "[REDACTED:" in kept.content
        assert planted.dry()["rows_matched"] == 0

    @pytest.mark.parametrize("survivor_first", [True, False])
    def test_the_survivor_takes_over_the_anchors(
        self, planted: Planted, survivor_first: bool
    ) -> None:
        # Rows are taken in id order, and each order merges in another place.
        kept, gone = _pair(
            planted,
            {"memory_id": UUID(int=1 if survivor_first else 2), **_anchors("a", "b")},
            {"memory_id": UUID(int=2 if survivor_first else 1), **_anchors("b", "c")},
        )

        assert planted.apply(2)["applied"]["rows_merged"] == 1

        assert planted.row(gone).superseded_by == kept
        assert [a["name"] for a in planted.row(kept).anchors] == ["a", "b", "c"]

    @pytest.mark.parametrize("private_first", [True, False])
    @pytest.mark.parametrize(("tenants", "merged"), [("f", 1), ("other", 0)])
    def test_a_private_rows_anchors_are_neither_published_nor_dropped(
        self, planted: Planted, private_first: bool, tenants: str, merged: int
    ) -> None:
        private, shared = _pair(
            planted,
            {
                "memory_id": UUID(int=1 if private_first else 2),
                **_agent(uuid4()),
                **_anchors("f"),
            },
            {"memory_id": UUID(int=2 if private_first else 1), **_anchors(tenants)},
        )

        applied = planted.apply(2)["applied"]

        assert (applied["rows_merged"], applied["rows_unresolved"]) == (
            merged,
            1 - merged,
        )
        assert [a["name"] for a in planted.row(shared).anchors] == [tenants]
        assert planted.row(private).superseded_by == (shared if merged else None)
        # The row everyone can read is never the one that keeps its secret.
        assert "[REDACTED:" in planted.row(shared).content

    @pytest.mark.parametrize("twin_is_older", [True, False])
    def test_a_row_can_equal_one_that_was_already_redacted(
        self, planted: Planted, twin_is_older: bool
    ) -> None:
        twin = planted.memory(
            "see postgres://app:[REDACTED:url_userinfo]@db/x",
            created_at=OLD + timedelta(days=-1 if twin_is_older else 1),
        )
        matched = planted.memory(planted.url())

        assert planted.apply(1)["applied"]["rows_merged"] == 1

        kept, gone = (twin, matched) if twin_is_older else (matched, twin)
        assert planted.row(gone).superseded_by == kept
        assert planted.row(kept).superseded_by is None
        assert planted.row(kept).content == planted.row(gone).content

    @pytest.mark.parametrize(
        ("first", "second", "named"),
        [
            pytest.param(HELD, HELD, True, id="both held"),
            pytest.param(
                _agent(_FIXTURE_DEVICE_ID), _agent(uuid4()), False, id="two devices"
            ),
        ],
    )
    def test_a_pair_that_cannot_merge_is_left(
        self,
        planted: Planted,
        first: dict[str, Any],
        second: dict[str, Any],
        named: bool,
    ) -> None:
        pair = _pair(planted, first, second)

        applied = planted.apply(2)["applied"]

        assert (applied["rows_rewritten"], applied["rows_unresolved"]) == (1, 1)
        rows = [planted.row(i) for i in pair]
        assert all(r.superseded_by is None and r.valid_until is None for r in rows)
        assert sum("[REDACTED:" in r.content for r in rows) == 1
        left = next(r for r in rows if "[REDACTED:" not in r.content)
        done = next(r for r in rows if r is not left)
        assert applied["unresolved"] == (
            [{"memory_id": str(left.memory_id), "twin_id": str(done.memory_id)}]
            if named
            else []
        )
        # Still found, and still left, by the next run.
        assert planted.apply(1)["applied"]["rows_unresolved"] == 1


def test_a_privileged_caller_is_shown_every_row(planted: Planted) -> None:
    memory_id = planted.memory(planted.url(), scope="session", scope_ref=str(uuid4()))
    planted.mc.as_principal(
        MemoryPrincipal(
            tenant_id=planted.tenant,
            device_id=None,
            actor="coord_service",
            user_id=None,
        )
    )

    page = planted.dry()

    assert page["rows_hidden"] == 0
    assert [r["memory_id"] for r in page["rows"]] == [str(memory_id)]
