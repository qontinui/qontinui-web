import { describe, expect, it } from "vitest";
import { NOW } from "../../__fixtures__/activity";
import type { Entry } from "../../_rules/_lib/ruleModel";
import {
  comment,
  COMMENTS,
  DELETED,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../../_rules/__fixtures__/comments";
import {
  ALL_COMMENTS,
  isFiltered,
  listed,
  listSentence,
  type ListFilter,
} from "./commentList";

const NOBODY = new Map<string, Entry>();
const ids = (entries: readonly Entry[]) => entries.map(({ id }) => id);
const list = (
  comments: readonly Entry[],
  filter: Partial<ListFilter> = {},
  before: ReadonlyMap<string, Entry> = NOBODY,
  unsaved: string[] = []
) =>
  listed(
    comments,
    { ...ALL_COMMENTS, ...filter },
    before,
    new Set(unsaved),
    NOW
  );
const inList = (...args: Parameters<typeof list>) =>
  ids(list(...args).comments);

describe("the list", () => {
  it("starts with what waits for you, then goes from the newest to the oldest", () => {
    const { comments, deleted } = list(COMMENTS);
    expect(ids(comments)).toEqual(
      ids([NOT_YOURS, RED_TESTS, RESTART, NO_WORDS])
    );
    expect(ids(deleted)).toEqual([DELETED.id]);
  });

  it("goes by the day when you last said it, then by the order of writing", () => {
    const again = comment("said-again", "2026-10-01", {
      position: 0,
      bounds: 'The operator, 2027-01-03: "again"',
    });
    const first = comment("first", "2027-01-02", { position: 1 });
    const second = comment("second", "2027-01-02", { position: 2 });
    const typed = comment("typed", "2027-01-02", {
      position: 0,
      links: ["operator 2027-01-02", "said 2027-01-02T08:00:00.000Z line 3"],
    });
    expect(inList([first, second, typed, again])).toEqual([
      "said-again",
      "typed",
      "second",
      "first",
    ]);
  });

  it("shows the last deleted one first", () => {
    const deletedOn = (id: string, date: string, position: number) =>
      comment(id, "2026-10-01", {
        status: "retired",
        bounds: `Changed ${date} by the operator: why`,
        position,
      });
    const gone = [
      deletedOn("earlier", "2026-12-01", 3),
      deletedOn("later", "2026-12-20", 1),
      deletedOn("later-too", "2026-12-20", 2),
    ];
    expect(ids(list(gone).deleted)).toEqual(["later-too", "later", "earlier"]);
  });
});

describe("the filter", () => {
  it("keeps the kind that you chose, and every text that holds your words", () => {
    expect(inList(COMMENTS, { kind: "behaviour" })).toEqual(
      ids([NOT_YOURS, NO_WORDS])
    );
    expect(inList(COMMENTS, { query: " WAITS for me " })).toEqual([RESTART.id]);
    expect(inList(COMMENTS, { query: "session one" })).toEqual([]);
    expect(inList(COMMENTS, { query: RESTART.id })).toEqual([RESTART.id]);
    expect(
      inList(COMMENTS, { kind: "work-left", query: "waits for me" })
    ).toEqual([]);
  });

  it("keeps a comment in sight for which you wrote something", () => {
    const filter = { kind: "work-left", query: "red" } as const;
    expect(inList(COMMENTS, filter, NOBODY, [RESTART.id])).toEqual(
      ids([RED_TESTS, RESTART])
    );
  });

  it("is on with a kind or a word, and not with a blank", () => {
    expect(isFiltered(ALL_COMMENTS)).toBe(false);
    expect(isFiltered({ kind: null, query: "  " })).toBe(false);
    expect(isFiltered({ kind: null, query: "red" })).toBe(true);
    expect(isFiltered({ kind: "general", query: "" })).toBe(true);
  });
});

describe("the numbers", () => {
  const numbers = (filter: Partial<ListFilter> = {}) => {
    const { found, kinds } = list(COMMENTS, filter);
    return [found, ...kinds.map((one) => `${one.kind} ${one.found}`)];
  };

  it("are those of every kind that occurs, without the deleted ones", () => {
    expect(numbers()).toEqual([
      4,
      "work-left 1",
      "needs-operator 1",
      "behaviour 2",
      "general 0",
    ]);
  });

  it("follow the search, and not the kind that is chosen", () => {
    expect(numbers({ kind: "work-left" })).toEqual(numbers());
    expect(numbers({ query: "red tests" })).toEqual([
      1,
      "work-left 1",
      "needs-operator 0",
      "behaviour 0",
      "general 0",
    ]);
  });
});

describe("the sentence above the list", () => {
  const sentence = (
    comments: readonly Entry[],
    filter: Partial<ListFilter> = {}
  ) =>
    listSentence(comments, list(comments, filter), {
      ...ALL_COMMENTS,
      ...filter,
    });

  it("says how many are in force: a question to you is not", () => {
    expect(sentence(COMMENTS)).toBe(
      "3 comments are in force, the newest first."
    );
    expect(sentence([RED_TESTS, DELETED])).toBe("1 comment is in force.");
    expect(sentence([DELETED])).toBe("No comment is in force.");
  });

  it("says how many of them a filter leaves", () => {
    expect(sentence(COMMENTS, { kind: "behaviour" })).toBe(
      "1 of 3 comments in force is listed."
    );
    expect(sentence(COMMENTS, { query: "nowhere" })).toBe("No comment fits.");
    expect(sentence(COMMENTS, { query: "every tab" })).toBe(
      "Only a deleted comment fits."
    );
  });

  it("does not count one that is removed and only kept for your text", () => {
    const filter = { ...ALL_COMMENTS, query: "restart" };
    const stored = COMMENTS.filter((one) => one !== RESTART);
    expect(listSentence(stored, list(COMMENTS, filter), filter)).toBe(
      "0 of 2 comments in force are listed."
    );
  });
});

describe("a comment that you changed", () => {
  const before = new Map([[RESTART.id, RESTART]]);

  it("keeps its place, and shows its new text", () => {
    const now: Entry = { ...RESTART, state: "deleted", title: "Changed" };
    const { comments, deleted } = list([RED_TESTS, now, NO_WORDS], {}, before);
    expect(comments).toEqual([RED_TESTS, now, NO_WORDS]);
    expect(deleted).toEqual([]);
  });

  it("stays in a filter that it fitted", () => {
    const now: Entry = { ...RESTART, kind: "finished", words: [] };
    const filter: Partial<ListFilter> = {
      kind: "needs-operator",
      query: "waits for me",
    };
    expect(inList([now], filter, before)).toEqual([RESTART.id]);
    expect(inList([now], filter)).toEqual([]);
  });
});
