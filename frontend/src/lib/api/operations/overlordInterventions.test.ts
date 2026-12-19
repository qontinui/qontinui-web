import { afterEach, describe, expect, it, vi } from "vitest";

/** Pins the exact requests the overlord ledger client sends, and its error shape. */

const fetchMock = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (...args: unknown[]) => fetchMock(...args),
  },
}));

const { listOverlordInterventions, postOverlordLabel } =
  await import("./overlordInterventions");

const LIST = "/api/v1/admin/coord/overlord/interventions";
const LABELS = "/api/v1/admin/coord/overlord/labels";
const IID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID = "5e551011-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("overlordInterventions", () => {
  afterEach(() => {
    fetchMock.mockReset();
  });

  it("is an idempotent GET that encodes finish+close and keeps a fixed key order", async () => {
    fetchMock.mockImplementation(async () => new Response('{"ok":true}'));
    await expect(
      listOverlordInterventions({
        offset: 0,
        limit: 200,
        mode: "live",
        verb: "finish+close",
      })
    ).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls).toEqual([
      [
        `${LIST}?verb=finish%2Bclose&mode=live&limit=200&offset=0`,
        { method: "GET", idempotent: true },
      ],
    ]);
  });

  it("sends every filter it is given, and none it is not", async () => {
    fetchMock.mockImplementation(async () => new Response('{"ok":true}'));
    await listOverlordInterventions({
      session_id: "s-1",
      claude_code_session_id: "c-1",
      stop_class: "E",
      verb: "escalate",
      mode: "shadow",
      unlabelled: true,
      limit: 50,
      offset: 100,
    });
    await listOverlordInterventions({ limit: 50 });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      `${LIST}?session_id=s-1&claude_code_session_id=c-1&stop_class=E&verb=escalate&mode=shadow&unlabelled=true&limit=50&offset=100`,
      `${LIST}?limit=50`,
    ]);
  });

  it("rejects a non-2xx with the status and the proxy's body", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          '{"detail":{"error":"coord_unreachable","message":"coord could not be reached; the ledger was not read"}}',
          { status: 502 }
        )
    );
    await expect(listOverlordInterventions({ limit: 50 })).rejects.toThrow(
      `GET ${LIST}?limit=50 failed: 502 - {"detail":{"error":"coord_unreachable"`
    );
  });

  it("posts the label body as JSON, session hint included, not idempotent", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          '{"id":"row-2","label_source":"operator_page","note_stored":true}'
        )
    );
    await expect(
      postOverlordLabel({
        intervention_id: IID,
        label_kind: "false_finish",
        operator_label: "A",
        note: "the PR was never opened",
        session_id: SID,
      })
    ).resolves.toEqual({
      id: "row-2",
      label_source: "operator_page",
      note_stored: true,
    });
    expect(fetchMock.mock.calls).toEqual([
      [
        LABELS,
        {
          method: "POST",
          body: JSON.stringify({
            intervention_id: IID,
            label_kind: "false_finish",
            operator_label: "A",
            note: "the PR was never opened",
            session_id: SID,
          }),
          idempotent: false,
        },
      ],
    ]);
  });

  it("posts a claude_code_session_id hint as typed", async () => {
    fetchMock.mockImplementation(async () => new Response('{"id":"row-3"}'));
    await postOverlordLabel({
      intervention_id: IID,
      label_kind: "class",
      operator_label: "B",
      claude_code_session_id: "c1a0de00-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      method: "POST",
      body: JSON.stringify({
        intervention_id: IID,
        label_kind: "class",
        operator_label: "B",
        claude_code_session_id: "c1a0de00-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
      idempotent: false,
    });
  });

  it("rejects a refused label with coord's body", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response('{"detail":{"error":"intervention_not_found"}}', {
          status: 404,
        })
    );
    await expect(
      postOverlordLabel({
        intervention_id: IID,
        label_kind: "class",
        operator_label: "A",
      })
    ).rejects.toThrow(
      `POST ${LABELS} failed: 404 - {"detail":{"error":"intervention_not_found"}}`
    );
  });
});
