import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchPlansProgress,
  type PlansProgressAnswer,
  type PlansProgressQuery,
} from "@/lib/api/operations/coordPlanProgress";
import { readPlansByName, withEarlier, type NamedPlans } from "./planRows";
import { row } from "./testData";

vi.mock("@/lib/api/operations/coordPlanProgress", async (original) => ({
  ...(await original<object>()),
  fetchPlansProgress: vi.fn(),
}));

const fetched = vi.mocked(fetchPlansProgress);

const asked = (query: PlansProgressQuery) =>
  "slugs" in query ? [...query.slugs] : [];

function answerFor(
  query: PlansProgressQuery,
  more: Partial<PlansProgressAnswer> = {}
): PlansProgressAnswer {
  const names = asked(query);
  return {
    generated_at: "2027-01-02T03:30:00Z",
    view: null,
    counts: { stopped: null, ends_without_restart: null, needs_operator: null },
    groups: null,
    rule: null,
    progress_known: {
      plans: names.length,
      known: names.length,
      reading: false,
    },
    left_out: null,
    total: names.length,
    shown: names.length,
    truncated: false,
    not_found: [],
    plans: names.map((slug) => row({ slug })),
    ...more,
  };
}

/** A group of this size exists. */
const NAMES = Array.from({ length: 153 }, (_, i) => `plan-${i}`);

describe("plans asked for by name", () => {
  beforeEach(() => {
    fetched.mockReset();
  });

  it("are asked for a hundred at a time", async () => {
    fetched.mockImplementation(async (query) => answerFor(query));
    const { plans, reading, served } = await readPlansByName(NAMES);
    expect(fetched.mock.calls.map(([query]) => asked(query).length)).toEqual([
      100, 53,
    ]);
    expect(fetched.mock.calls.flatMap(([query]) => asked(query))).toEqual(
      NAMES
    );
    expect(plans.size).toBe(153);
    expect([...plans.values()].every((p) => p.state === "read")).toBe(true);
    expect({ reading, served }).toEqual({ reading: false, served: true });
  });

  it("stay unread only where their own read failed", async () => {
    fetched.mockImplementation(async (query) => {
      if (asked(query).includes("plan-100")) throw new Error("no answer");
      return answerFor(query);
    });
    const { plans, served } = await readPlansByName(NAMES);
    const states = NAMES.map((name) => plans.get(name)?.state);
    expect(states.slice(0, 100).every((s) => s === "read")).toBe(true);
    expect(states.slice(100).every((s) => s === "not_read")).toBe(true);
    expect(served).toBe(true);
  });

  it("can be unknown to coord, which is not the same as unread", async () => {
    fetched.mockImplementation(async (query) =>
      answerFor(query, { plans: [], not_found: ["gone"] })
    );
    const { plans } = await readPlansByName(["gone", "left-out"]);
    expect(plans.get("gone")).toEqual({ state: "no_such_plan" });
    expect(plans.get("left-out")).toEqual({ state: "not_read" });
  });

  it("are read on while coord is still reading some of them", async () => {
    fetched.mockImplementation(async (query) =>
      answerFor(query, {
        progress_known: { plans: 1, known: 0, reading: true },
      })
    );
    expect((await readPlansByName(["a"])).reading).toBe(true);
  });

  it("say when nobody could look into the plans' own texts", async () => {
    const unread = async (document_status_read?: boolean) => {
      fetched.mockImplementation(async (query) =>
        answerFor(query, { document_status_read })
      );
      return (await readPlansByName(["a"])).textsUnread;
    };
    expect(await unread(false)).toBe(true);
    expect(await unread(true)).toBe(false);
  });

  it("cannot be read from a coord that does not serve them", async () => {
    fetched.mockRejectedValue(
      new Error("GET /api/v1/operations/plans/progress failed: 404 - {}")
    );
    expect(await readPlansByName(["a"])).toMatchObject({ served: false });
  });

  it("cost no request when there are none", async () => {
    expect((await readPlansByName([])).plans.size).toBe(0);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("an answer after an earlier one", () => {
  const answerOf = (
    plans: [string, "read" | "not_read" | "no_such_plan"][],
    served = true
  ): NamedPlans => ({
    plans: new Map(
      plans.map(([slug, state]) => [
        slug,
        state === "read" ? { state, row: row({ slug }) } : { state },
      ])
    ),
    reading: false,
    served,
  });
  const states = ({ plans }: NamedPlans) =>
    [...plans].map(([slug, plan]) => `${slug} ${plan.state}`);

  it("keeps what was read before of a plan that it could not read", () => {
    const before = answerOf([
      ["a", "read"],
      ["b", "no_such_plan"],
      ["c", "not_read"],
    ]);
    const next = answerOf([
      ["a", "not_read"],
      ["b", "not_read"],
      ["c", "not_read"],
      ["d", "not_read"],
    ]);
    const kept = withEarlier(next, before);
    expect(states(kept)).toEqual([
      "a read",
      "b no_such_plan",
      "c not_read",
      "d not_read",
    ]);
    expect(kept.late).toBe(true);
  });

  it("takes everything that it read, and is not late then", () => {
    const before = answerOf([["a", "read"]]);
    const next = answerOf([["a", "no_such_plan"]]);
    expect(withEarlier(next, before)).toEqual({ ...next, late: false });
    expect(withEarlier(next, null)).toEqual({ ...next, late: false });
  });

  it("is not late when nothing was known of a plan before", () => {
    const nothing = answerOf([["a", "not_read"]]);
    expect(withEarlier(nothing, nothing).late).toBe(false);
  });

  it("keeps what was true of the rows that stay", () => {
    const before = {
      ...answerOf([["a", "read"]]),
      reading: true,
      textsUnread: true,
    };
    const gone = answerOf([["a", "not_read"]]);
    expect(withEarlier(gone, before)).toMatchObject({
      reading: true,
      textsUnread: true,
    });
    const anew = answerOf([["a", "read"]]);
    expect(withEarlier(anew, before).textsUnread).not.toBe(true);
  });

  it("does not forget that the read was served once", () => {
    const before = answerOf([["a", "read"]]);
    const gone = answerOf([["a", "not_read"]], false);
    expect(withEarlier(gone, before)).toMatchObject({
      served: true,
      late: true,
    });
    expect(withEarlier(gone, null)).toMatchObject({
      served: false,
      late: false,
    });
  });
});
