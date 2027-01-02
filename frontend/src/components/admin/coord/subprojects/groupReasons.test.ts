import { describe, expect, it } from "vitest";
import { groupCheck } from "./groupReasons";
import { because, gateOfGroup, group, member, unreadPart } from "./testGroup";

describe("what the automatic check says of a group", () => {
  const overdue = because("gate_should_have_fired", "gate `x` is late", {
    refs: [{ type: "gate", id: "g-1", label: "gate g-1" }],
  });

  it("is its word for the group, how much it read, and why", () => {
    expect(
      groupCheck(
        group({
          members_read: 25,
          members_total: 64,
          subproject: { sessions: { live: 0, total: 66 } },
          verdict: { headline: "stalled", reasons: [overdue] },
        })
      )
    ).toEqual({
      sentence: "The automatic check calls this group stalled.",
      unread: "It read the gates of 25 of its 64 sessions.",
      reasons: [
        {
          kind: "gate_should_have_fired",
          words: "It has waited for something longer than it should.",
          links: [{ words: "the gate", href: "/admin/coord/gates?gate=g-1" }],
          raw: ["gate `x` is late"],
        },
      ],
    });
  });

  it.each([
    ["needs_you", "says that this group needs you"],
    ["waiting", "says that this group waits"],
    ["working", "says that this group is being worked on"],
    ["done", "says that nothing is open in this group"],
    ["unknown", "could not say how this group stands"],
    ["brand_new", "could not say how this group stands"],
  ])("has words for %s", (headline, words) => {
    expect(groupCheck(group({ verdict: { headline } })).sentence).toBe(
      `The automatic check ${words}.`
    );
  });

  it.each([
    ["done", "only says that this group was marked as done"],
    ["archived", "only says that this group was archived"],
  ])(
    "does not say of one that was %s that nothing is open",
    (status, words) => {
      const detail = group({
        subproject: { status },
        verdict: { headline: "done" },
      });
      expect(groupCheck(detail).sentence).toBe(`The automatic check ${words}.`);
    }
  );

  it("names the other parts beside the number of sessions", () => {
    const detail = group({
      members_read: 25,
      members_total: 64,
      subproject: { sessions: { live: 0, total: 66 } },
      verdict: { sources: [unreadPart("gates"), unreadPart("questions")] },
    });
    expect(groupCheck(detail).unread).toBe(
      "It read the gates of 25 of its 64 sessions, and could not read the questions for you."
    );
  });

  it("names the parts that it could not read", () => {
    const source = (name: string, state: string) => ({
      source: name,
      state,
      as_of: null,
      error: '{"pages": "of JSON"}',
    });
    const unread = (...sources: ReturnType<typeof source>[]) =>
      groupCheck(group({ verdict: { sources } })).unread;
    expect(
      unread(source("gates", "could_not_read"), source("sessions", "read"))
    ).toBe("It could not read all of its gates.");
    expect(
      unread(source("gates", "stale"), source("pull_requests", "unknown"))
    ).toBe("It could not read all of its gates and its pull requests.");
    expect(unread(source("gates", "read"))).toBeNull();
  });

  it("links what each reason is about, in words", () => {
    const { reasons } = groupCheck(
      group({
        gates: [gateOfGroup({ gate_id: "g-2", phase_name: "The `lane`" })],
        sessions: [member({ agent_session_id: "s-1", name: "Repair" })],
        verdict: {
          reasons: [
            because("gate_unsatisfiable", "waits on o/r#7, closed", {
              refs: [
                { type: "gate", id: "g-2", label: "raw" },
                { type: "pr", id: "qontinui/qontinui-coord#7", label: "raw" },
                { type: "session", id: "s-1", label: "raw" },
                { type: "work_unit", id: "u", label: "2026-12-01-a-plan" },
                { type: "work_unit", id: "v", label: "no name {" },
                { type: "question", id: "q", label: "raw {" },
                { type: "odd", id: "x", label: "raw" },
              ],
            }),
          ],
        },
      })
    );
    expect(reasons[0]?.links).toEqual([
      { words: "The lane", href: "/admin/coord/gates?gate=g-2" },
      {
        words: "#7 in qontinui-coord",
        href: "https://github.com/qontinui/qontinui-coord/pull/7",
      },
      { words: "Repair", href: "/sessions/s-1" },
      {
        words: "2026-12-01-a-plan",
        href: "/admin/coord/subprojects/2026-12-01-a-plan",
      },
      { words: "the question", href: "/admin/coord/questions/q" },
    ]);
  });

  it("tells two gates without a name apart, and a session without one", () => {
    const refs = [
      { type: "gate", id: "a", label: "raw" },
      { type: "gate", id: "b", label: "raw" },
      { type: "session", id: "s-1", label: "raw" },
    ];
    const { reasons } = groupCheck(
      group({
        gates: [
          gateOfGroup({ gate_id: "a", phase_name: null }),
          gateOfGroup({
            gate_id: "b",
            phase_name: null,
            predicate_kind: "operator_approval",
          }),
        ],
        sessions: [member({ agent_session_id: "s-1", name: null })],
        verdict: {
          reasons: [because("gate_should_have_fired", "…", { refs })],
        },
      })
    );
    expect(reasons[0]?.links.map((l) => l.words)).toEqual([
      "A pull request lands",
      "Somebody approves something",
      "a session without a name",
    ]);
  });

  it.each([
    ["waiting_human", "One of its sessions waits for a person."],
    ["blocked", "One of its sessions is blocked."],
    ["working", "One of its sessions is stuck."],
  ])("says how a session stands still: %s", (session_status, words) => {
    const reason = because("session_stuck", "session x has been …", {
      refs: [{ type: "session", id: "s-1", label: "raw" }],
    });
    const { reasons } = groupCheck(
      group({
        sessions: [
          member({ agent_session_id: "s-1", liveness: "live", session_status }),
        ],
        verdict: { reasons: [reason] },
      })
    );
    expect(reasons[0]?.words).toBe(words);
  });

  it("keeps each of coord's texts as it is", () => {
    const text = 'spawn FAILED: {"code": 7}';
    const { reasons } = groupCheck(
      group({
        verdict: {
          reasons: [
            because("abandoned", text),
            because("abandoned", "another"),
            because("abandoned", text),
          ],
        },
      })
    );
    expect(reasons.map((r) => r.raw)).toEqual([[text, "another"]]);
  });

  it("cuts a long note, which stands in full beside it", () => {
    const long = "The runner was sold. ".repeat(100);
    const [reason] = groupCheck(
      group({ verdict: { reasons: [because("brand_new", long)] } })
    ).reasons;
    expect(reason?.words.length).toBeLessThan(270);
    expect(reason?.raw).toEqual([long.trim()]);
  });

  it("links another group, with what the check says of it when that is known", () => {
    const linkTo = (other_headline: string) =>
      groupCheck(
        group({
          verdict: {
            reasons: [
              because("gate_dependency_unowned", "…", {
                refs: [
                  { type: "subproject", id: "o-1", label: "`Profiles`" },
                  { type: "subproject", id: "o-2", label: "" },
                ],
                detail: { other_subproject: "o-1", other_headline },
              }),
            ],
          },
        })
      ).reasons[0]?.links;
    const first = {
      words: "Profiles",
      href: "/admin/coord/subprojects/o-1",
    };
    const second = {
      words: "the other group",
      href: "/admin/coord/subprojects/o-2",
    };
    expect(linkTo("needs_you")).toEqual([
      { ...first, headline: "needs you" },
      second,
    ]);
    expect(linkTo("half_stalled")).toEqual([first, second]);
  });

  it("says a reason once, with all that it is about, and failed checks last", () => {
    const late = (id: string) =>
      because("gate_should_have_fired", `gate ${id} is late`, {
        refs: [{ type: "gate", id, label: "raw" }],
      });
    const { reasons } = groupCheck(
      group({
        verdict: {
          reasons: [
            because("source_unreadable", "gates could not be read"),
            late("g-1"),
            because("abandoned", "…"),
            late("g-2"),
            late("g-1"),
          ],
        },
      })
    );
    expect(reasons.map((r) => [r.kind, r.links.map((l) => l.href)])).toEqual([
      [
        "gate_should_have_fired",
        ["/admin/coord/gates?gate=g-1", "/admin/coord/gates?gate=g-2"],
      ],
      ["abandoned", []],
      ["source_unreadable", []],
    ]);
  });

  it("gives failed checks and unknown reasons in words too", () => {
    const words = (kind: string, summary: string) =>
      groupCheck(group({ verdict: { reasons: [because(kind, summary)] } }))
        .reasons[0]?.words;
    expect(words("source_unreadable", "gates could not be read: {")).toBe(
      "A part of it could not be read."
    );
    expect(words("undetermined", "coord could not establish")).toBe(
      "Whether anything moves a part of it is not known."
    );
    expect(words("needs_operator", "…")).toBe("Something waits for you.");
    expect(words("brand_new", "The runner was sold.")).toBe(
      "Coord's note: “The runner was sold.”"
    );
    expect(words("brand_new", '{"a": 1}')).toBe(
      "This page has no words for the reason."
    );
  });
});
