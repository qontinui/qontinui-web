import { describe, expect, it, vi } from "vitest";
import {
  MAX_PAGES,
  readLeftOpen,
  sessionIn,
  type LeftOpenRead,
} from "./leftOpenRead";

/** A computer as coord sends it. */
const COMPUTER = {
  deviceId: "dev-1",
  hostname: "spaceship",
  heard: "fresh",
  heardAt: "2026-12-24T12:00:00Z",
  leftOpen: 1,
  waitingForAnswer: [],
  finishedRecently: 2,
  otherOrganisations: 0,
  lastClosedAt: "2026-12-24T11:00:00Z",
  lastReportAt: "2026-12-24T11:59:00Z",
  closing: "works",
  closingSource: null,
  closingSince: null,
  overADay: 0,
  overADayTopReason: null,
  alarm: null,
};

/** A session as coord sends it. */
const SESSION = {
  sessionId: "0123456789",
  deviceId: "dev-1",
  deviceHostname: "spaceship",
  sessionStatus: "finished",
  sessionStatusSince: "2026-12-24T07:00:00Z",
  held: { reasons: ["unsent_text"], since: "2026-12-24T07:10:00Z" },
  census: {
    names: { window: "the tab", window_source: "rename" },
    runner_page: { name: "web", fresh: true },
  },
  censusOnly: false,
};

const answer = (over: Record<string, unknown> = {}) => ({
  sessions: [SESSION],
  holdsPresent: true,
  computers: [COMPUTER],
  nextCursor: null,
  ...over,
});

const read = (...pages: unknown[]) => {
  const fetchPage = vi.fn(async () => pages.shift());
  return { result: readLeftOpen(fetchPage), fetchPage };
};

async function readOk(page: unknown) {
  const result: LeftOpenRead = await read(page).result;
  if (result.kind !== "ok") throw new Error(`read as ${result.kind}`);
  return result;
}

describe("a coord that does not know the question", () => {
  it("gives no session: its answer has no computers", async () => {
    const { result } = read({ sessions: [SESSION, SESSION] });
    expect(await result).toEqual({ kind: "too_old" });
  });

  it("gives none either when only a later page lacks computers", async () => {
    const { result } = read(answer({ nextCursor: "c1" }), {
      sessions: [SESSION],
    });
    expect(await result).toEqual({ kind: "too_old" });
  });

  it("is told from one that knows it and has nothing to list", async () => {
    const result = await readOk({ sessions: [], computers: [] });
    expect(result).toMatchObject({ computers: [], sessions: [] });
  });
});

describe("an answer that cannot be used", () => {
  it.each([
    ["not an object", "<html>"],
    ["no sessions", { computers: [COMPUTER] }],
    ["computers null", answer({ computers: null })],
    ["computers of another shape", answer({ computers: { count: 3 } })],
    ["a computer without an id", answer({ computers: [{ hostname: "x" }] })],
    ["a session without an id", answer({ sessions: [{ deviceId: "d" }] })],
    [
      "a session without a computer",
      answer({ sessions: [{ sessionId: "s" }] }),
    ],
  ])("fails the read: %s", async (_name, body) => {
    await expect(read(body).result).rejects.toThrow(/expected shape/);
  });

  it("passes a failed request on", async () => {
    await expect(
      readLeftOpen(async () => {
        throw new Error("502");
      })
    ).rejects.toThrow("502");
  });
});

describe("the last thirty days", () => {
  const THREE = { closed: 412, lookedAt: 409, workLeft: 1 };
  const of = async (last30Days: unknown) =>
    (await readOk(answer({ last30Days }))).last30Days;

  it("are read as they are served", async () => {
    expect(await of(THREE)).toEqual(THREE);
  });

  it.each([
    ["null", null],
    ["left out", undefined],
    ["without one of its numbers", { closed: 412, lookedAt: 409 }],
    ["with something else for a number", { ...THREE, workLeft: "none" }],
  ])("are unread when they are %s", async (_name, served) => {
    expect(await of(served)).toBeNull();
  });

  it("are those of the first page", async () => {
    const { result } = read(
      answer({ last30Days: THREE, nextCursor: "c1" }),
      answer({ last30Days: null })
    );
    expect(await result).toMatchObject({ last30Days: THREE });
  });
});

describe("a computer", () => {
  it("is read field by field", async () => {
    const { computers } = await readOk(
      answer({
        computers: [
          {
            ...COMPUTER,
            waitingForAnswer: [
              {
                sessionId: "w1",
                name: "asks something",
                questionId: "q1",
                since: "2026-12-23T07:00:00Z",
              },
            ],
            alarm: {
              openSince: "2026-12-24T09:00:00Z",
              claimedAt: null,
              claimedBy: null,
            },
          },
        ],
      })
    );
    expect(computers).toEqual([
      {
        deviceId: "dev-1",
        hostname: "spaceship",
        heard: "fresh",
        heardAt: "2026-12-24T12:00:00Z",
        leftOpen: 1,
        waitingForAnswer: [
          {
            sessionId: "w1",
            name: "asks something",
            questionId: "q1",
            since: "2026-12-23T07:00:00Z",
          },
        ],
        finishedRecently: 2,
        otherOrganisations: 0,
        lastClosedAt: "2026-12-24T11:00:00Z",
        closing: "works",
        closingSource: null,
        closingSince: null,
        overADay: 0,
        overADayTopReason: null,
        alarm: {
          openSince: "2026-12-24T09:00:00Z",
          claimedAt: null,
          claimedBy: null,
        },
      },
    ]);
  });

  it("leaves what it does not carry unread, never zero or none", async () => {
    const { computers } = await readOk(
      answer({ computers: [{ deviceId: "0123456789" }] })
    );
    expect(computers).toEqual([
      {
        deviceId: "0123456789",
        hostname: "01234567",
        heard: undefined,
        heardAt: undefined,
        leftOpen: undefined,
        waitingForAnswer: undefined,
        finishedRecently: undefined,
        otherOrganisations: undefined,
        lastClosedAt: undefined,
        closing: undefined,
        closingSource: undefined,
        closingSince: undefined,
        overADay: undefined,
        overADayTopReason: undefined,
        alarm: undefined,
      },
    ]);
  });

  it.each([
    ["leftOpen", null],
    ["leftOpen", -1],
    ["leftOpen", "12"],
    ["otherOrganisations", "some"],
    ["heard", "yesterday"],
    ["closing", "sometimes"],
    ["closingSource", 7],
    ["waitingForAnswer", [{ name: "no id" }]],
    ["alarm", "open"],
  ])("does not take %s = %j for an answer", async (field, value) => {
    const { computers } = await readOk(
      answer({ computers: [{ ...COMPUTER, [field]: value }] })
    );
    expect(computers[0]).toHaveProperty(field, undefined);
  });
});

describe("what coord says that it does not say, or that there is not", () => {
  const only = async (over: Record<string, unknown>) =>
    (await readOk(answer({ computers: [{ ...COMPUTER, ...over }] })))
      .computers[0];

  it("is null, for the sessions of another organisation", async () => {
    expect(await only({ otherOrganisations: null })).toHaveProperty(
      "otherOrganisations",
      null
    );
  });

  it("is null, for whoever is on the alarm, and unread is not that", async () => {
    const claimedAt = async (alarm: Record<string, unknown>) =>
      (await only({ alarm }))?.alarm?.claimedAt;
    expect(await claimedAt({ claimedAt: null })).toBeNull();
    expect(await claimedAt({ claimedAt: 7 })).toBeUndefined();
    expect(await claimedAt({})).toBeUndefined();
  });
});

describe("a session", () => {
  it("is found by its id in what was read", async () => {
    const result = await readOk(answer());
    expect(sessionIn(result, SESSION.sessionId)?.name).toBe("the tab");
    expect(sessionIn(result, "another")).toBeUndefined();
    expect(sessionIn({ kind: "too_old" }, SESSION.sessionId)).toBeUndefined();
    expect(sessionIn(null, SESSION.sessionId)).toBeUndefined();
  });

  it("is read with its name, its page and what holds it", async () => {
    const { sessions } = await readOk(answer());
    expect(sessions).toEqual([
      {
        sessionId: "0123456789",
        deviceId: "dev-1",
        hostname: "spaceship",
        name: "the tab",
        page: { name: "web", current: true },
        finished: true,
        statusSince: "2026-12-24T07:00:00Z",
        held: { reasons: ["unsent_text"], since: "2026-12-24T07:10:00Z" },
      },
    ]);
  });

  it.each([
    ["finished", true],
    ["done", true],
    ["working", false],
    ["waiting_human", false],
    [null, undefined],
  ])("that reads %j has finished: %s", async (sessionStatus, finished) => {
    const { sessions } = await readOk(
      answer({ sessions: [{ ...SESSION, sessionStatus }] })
    );
    expect(sessions[0]?.finished).toBe(finished);
  });

  it("goes by the best name there is", async () => {
    const names = { window: " ", coord_derived: "derived" };
    const nameOf = async (over: Record<string, unknown>) =>
      (await readOk(answer({ sessions: [{ ...SESSION, ...over }] })))
        .sessions[0]?.name;
    const census = { names };
    expect(
      await nameOf({ census, intent: "intent", workUnitSlug: "slug" })
    ).toBe("intent");
    expect(await nameOf({ census, workUnitSlug: "slug" })).toBe("slug");
    expect(await nameOf({ census })).toBe("derived");
    expect(await nameOf({ census: null })).toBe("01234567");
  });

  it.each([
    ["null: no computer reported a reason", null, null],
    ["no reasons in it", { reasons: [], since: null }, null],
    ["not carried", undefined, undefined],
    ["a word that is not one", { reasons: ["unsent_text", 7] }, undefined],
  ])("keeps the kinds of silence apart: %s", async (_name, held, expected) => {
    const { sessions } = await readOk(
      answer({ sessions: [{ ...SESSION, held }] })
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.held).toBe(expected);
  });

  it.each([null, { reasons: ["unsent_text"], since: null }])(
    "is not said to have no reason when coord could not read any: %j",
    async (held) => {
      const { sessions } = await readOk(
        answer({ sessions: [{ ...SESSION, held }], holdsPresent: false })
      );
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.held).toBeUndefined();
    }
  );

  it("never comes from a process that only the census sees", async () => {
    const { sessions } = await readOk(
      answer({ sessions: [{ sessionId: null, censusOnly: true }, SESSION] })
    );
    expect(sessions.map(({ sessionId }) => sessionId)).toEqual(["0123456789"]);
  });
});

describe("more than one page", () => {
  const row = (sessionId: string) => ({ ...SESSION, sessionId });

  it("follows the cursor and keeps the computers of the first page", async () => {
    const { result, fetchPage } = read(
      answer({ sessions: [row("a"), row("b")], nextCursor: "c1" }),
      answer({
        sessions: [row("b"), row("c")],
        computers: [{ ...COMPUTER, leftOpen: 99 }],
      })
    );
    const got = await result;
    if (got.kind !== "ok") throw new Error(got.kind);
    expect(got.sessions.map(({ sessionId }) => sessionId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(got.computers[0]?.leftOpen).toBe(1);
    expect(got.complete).toBe(true);
    expect(fetchPage.mock.calls).toEqual([[null], ["c1"]]);
  });

  it("says so when it stops before the end", async () => {
    const fetchPage = vi.fn(async () => answer({ nextCursor: "more" }));
    const got = await readLeftOpen(fetchPage);
    expect(got).toMatchObject({ kind: "ok", complete: false });
    expect(fetchPage).toHaveBeenCalledTimes(MAX_PAGES);
  });
});
