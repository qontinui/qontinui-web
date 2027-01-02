import { afterEach, describe, expect, it, vi } from "vitest";
import { listOverlordInterventions } from "@/lib/api/operations/overlordInterventions";
import { decisionId } from "../../__fixtures__/activity";
import { wireDecision, wirePage } from "../../__fixtures__/record";
import { comment } from "../../_rules/__fixtures__/comments";
import { looksFor } from "./commentCase";

vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: vi.fn(),
}));
const PIN = { tenant: "here" };
const on = (day: number, hour: number) =>
  new Date(2027, 0, day, hour).toISOString();

afterEach(() => vi.resetAllMocks());

/** The ids of the looks that a comment of 2 January with these links is about. */
async function ids(...links: string[]): Promise<string[]> {
  vi.mocked(listOverlordInterventions).mockImplementation(
    async ({ claude_code_session_id: session }) =>
      wirePage(
        session === "one"
          ? [
              wireDecision(1, { observed_at: on(1, 9) }),
              wireDecision(2, { observed_at: on(2, 23) }),
              wireDecision(3, { observed_at: on(3, 1) }),
            ]
          : [wireDecision(4, { observed_at: on(2, 9) })]
      )
  );
  const about = comment("about", "2027-01-02", {
    links: ["operator 2027-01-02", ...links],
  });
  return (await looksFor(about, PIN)).map(({ id }) => id);
}

describe("the looks that a comment is about", () => {
  it("are the decisions that it names, in every session that it names", async () => {
    const wanted = [decisionId(3), decisionId(4)];
    expect(
      await ids(
        "session one",
        "session other",
        ...wanted.map((id) => `decision ${id}`)
      )
    ).toEqual(wanted);
    expect(vi.mocked(listOverlordInterventions).mock.calls).toEqual([
      [{ claude_code_session_id: "one", limit: 50 }, PIN],
      [{ claude_code_session_id: "other", limit: 50 }, PIN],
    ]);
  });

  it("are all up to its day, the newest first, where it names only a session", async () => {
    expect(await ids("session one")).toEqual([decisionId(2), decisionId(1)]);
  });

  it("are none where the records do not hold them", async () => {
    expect(await ids("session one", "decision gone")).toEqual([]);
  });
});
