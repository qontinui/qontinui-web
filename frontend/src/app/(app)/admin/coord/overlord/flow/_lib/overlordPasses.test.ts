import { describe, expect, it } from "vitest";
import { PASS_DETAIL, PASS_LIST, VERSION_OLD } from "../__fixtures__/flow";
import {
  PASS_LIST_LIMIT,
  accountWords,
  actionWords,
  asRecorded,
  passReason,
  passesQuery,
  readPassDetail,
  readPassList,
  reasonsWords,
  rowCountMismatch,
  skippedWords,
  type PassDetail,
  type PassList,
  type PassRow,
} from "./overlordPasses";

describe("passesQuery", () => {
  it("starts at the window's beginning and asks for coord's maximum", () => {
    const now = Date.parse("2026-11-02T12:00:00Z");
    const qs = new URLSearchParams(passesQuery(24, now));
    expect(qs.get("since")).toBe("2026-11-01T12:00:00.000Z");
    expect(qs.get("limit")).toBe(String(PASS_LIST_LIMIT));
  });
});

describe("readPassList", () => {
  it("narrows every pass, keeping coord's order", () => {
    const list = readPassList(PASS_LIST) as PassList;
    expect(list.passes.map((p) => p.passId)).toEqual(["p-new", "p-old"]);
    expect(list.total).toBe(2);
    expect(list.truncated).toBe(false);
    expect(list.passes[0]).toMatchObject({
      scope: "full",
      exitCode: 1,
      triageVersion: VERSION_OLD,
      skippedSteps: [],
    });
    expect(list.passes[1]).toMatchObject({
      exitCode: undefined,
      triageVersion: null,
      skippedSteps: ["layout"],
    });
  });

  it("refuses anything that is not a list answer", () => {
    expect(readPassList(null)).toBeNull();
    expect(readPassList({ ok: false, passes: [] })).toBeNull();
    expect(readPassList({ ok: true })).toBeNull();
  });

  it("makes the whole list unknown when any pass cannot be read", () => {
    expect(
      readPassList({
        ...PASS_LIST,
        passes: [PASS_LIST.passes[0], { pass_id: "p" }],
      })
    ).toBeNull();
  });

  it("keeps an absent truncation flag unknown", () => {
    const { truncated: _t, ...rest } = PASS_LIST;
    expect((readPassList(rest) as PassList).truncated).toBeUndefined();
  });

  it.each([
    ["started_at", { started_at: "garbage" }],
    ["ended_at", { ended_at: "garbage" }],
  ])("makes the list unknown over an unreadable %s", (_name, bad) => {
    expect(
      readPassList({
        ...PASS_LIST,
        passes: [{ ...PASS_LIST.passes[0], ...bad }],
      })
    ).toBeNull();
  });

  it("does not read an unknown scope or mode as a default", () => {
    const list = readPassList({
      ...PASS_LIST,
      passes: [{ ...PASS_LIST.passes[0], scope: "partial", mode: "dry" }],
    }) as PassList;
    expect(list.passes[0].scope).toBeNull();
    expect(list.passes[0].mode).toBeNull();
  });
});

describe("readPassDetail", () => {
  const detail = () => readPassDetail(PASS_DETAIL) as PassDetail;

  it("leads with the rows the pass could not read", () => {
    expect(detail().rows.map((r) => r.verdict)).toEqual([
      "UNKNOWN",
      "BUSY",
      "STOPPED",
    ]);
  });

  const read = (over: object): PassRow =>
    (
      readPassDetail({
        ok: true,
        pass: {
          ...PASS_DETAIL.pass,
          rows: [{ ...PASS_DETAIL.pass.rows[0], ...over }],
        },
      }) as PassDetail
    ).rows[0]!;

  it("says why in a sentence, and never shows a round's own notes as one", () => {
    const [unread, busy] = detail().rows;
    expect(reasonsWords(unread)).toBe(
      "The program of its tab was not found on the computer."
    );
    expect(asRecorded(unread)).toEqual([]);
    // Rounds before 9 December 2026 wrote notes in place of codes.
    expect(reasonsWords(busy)).toBeNull();
    expect(asRecorded(busy)).toEqual(["input prompt not found on screen"]);
  });

  it("keeps no reason recorded apart from a reason it cannot read", () => {
    expect(reasonsWords(read({ detail: {} }))).toBe("no reason recorded");
    for (const unreadable of [{ reasons: "x" }, { reasons: [1] }, "x"]) {
      expect(reasonsWords(read({ detail: unreadable }))).toBe(
        "not known: the reason could not be read"
      );
    }
  });

  it("shows what it has no words for only as it was recorded", () => {
    const row = read({
      verdict: "PARKED",
      reason_codes: ["busy.tool_shell", "busy.new_reason"],
      action: "merge",
      detail: { reasons: 1 },
    });
    expect(reasonsWords(row)).toBe("A command is running in it.");
    expect(asRecorded(row)).toEqual(["PARKED", "busy.new_reason", "merge"]);
    expect(
      reasonsWords(read({ reason_codes: ["busy.new_reason"] }))
    ).toBeNull();
  });

  it("does not call an account by a word that stands for none", () => {
    expect(accountWords(read({ account: "jan" }))).toBe("jan");
    for (const account of [null, undefined, "unknown"]) {
      expect(accountWords(read({ account }))).toBe("not known");
    }
  });

  it("makes the whole pass unknown when any row cannot be read", () => {
    expect(
      readPassDetail({
        ok: true,
        pass: { ...PASS_DETAIL.pass, rows: [{ terminal_id: "t" }] },
      })
    ).toBeNull();
  });

  it("treats a pass with no rows list as unreadable, not as no rows", () => {
    expect(readPassDetail({ ok: true, pass: PASS_LIST.passes[0] })).toBeNull();
  });

  it("says when coord served other than the rows the pass recorded", () => {
    expect(rowCountMismatch(detail())).toBeNull();
    const short = readPassDetail({
      ok: true,
      pass: { ...PASS_DETAIL.pass, rows: PASS_DETAIL.pass.rows.slice(0, 2) },
    }) as PassDetail;
    expect(rowCountMismatch(short)).toBe(
      "This round recorded 3 tabs, but 2 are listed here: the table is not complete."
    );
  });
});

describe("the words of a round", () => {
  const passWith = (over: object) =>
    (
      readPassList({
        ...PASS_LIST,
        passes: [{ ...PASS_LIST.passes[0], ...over }],
      }) as PassList
    ).passes[0]!;

  it("words an action with its outcome", () => {
    const [unread, , stopped] = (readPassDetail(PASS_DETAIL) as PassDetail)
      .rows;
    expect(actionWords(unread)).toBe("nothing");
    expect(actionWords(stopped)).toBe("send a message: sent, not confirmed");
    expect(actionWords({ ...stopped, actionOutcome: "unknown" })).toBe(
      "send a message: outcome not known"
    );
    expect(actionWords({ ...stopped, action: "merge" })).toBe(
      "something else: sent, not confirmed"
    );
  });

  it("names the largest numbers, and always what could not be read", () => {
    const verdict_histogram = {
      BUSY: 61,
      STOPPED: 49,
      FINISHED: 21,
      HELD: 5,
      UNKNOWN: 2,
    };
    expect(passReason(passWith({ verdict_histogram, exit_code: 0 }))).toBe(
      "61 counted as working · 49 stopped · 21 finished · 2 could not be read · 1 other state."
    );
  });

  it("says how a round ended, unless every step was done", () => {
    const verdict_histogram = { BUSY: 1 };
    const ended = (exit_code: number | null) =>
      passReason(passWith({ verdict_histogram, exit_code }));
    expect(ended(1)).toBe(
      "1 counted as working. Something did not work or could not be confirmed."
    );
    expect(ended(2)).toBe("1 counted as working. It ended with an error.");
    expect(ended(null)).toBe(
      "1 counted as working. How it ended is not known."
    );
  });

  it("says that no tab is recorded only when none is", () => {
    const found = (over: object) =>
      passReason(passWith({ exit_code: 0, ...over }));
    expect(found({ verdict_histogram: {} })).toBe(
      "What it found is not recorded."
    );
    expect(found({ verdict_histogram: {}, row_count: 0 })).toBe(
      "No tab is recorded."
    );
    expect(found({ verdict_histogram: { BUSY: "1" } })).toBe(
      "What it found could not be read."
    );
  });

  it("names the steps that were left out", () => {
    const left = (skipped_steps: unknown) =>
      skippedWords(passWith({ skipped_steps }));
    expect(left([])).toBe("No step was left out.");
    expect(left(["limit", "nudge_send", "dance"])).toBe(
      "Left out: handing over sessions at their usage limit, sending the messages, another step."
    );
    expect(left(undefined)).toBe("Which steps were left out is not known.");
  });
});
