import { describe, expect, it } from "vitest";
import { readStoppedPlans, type StoppedSectionId } from "./stoppedPlans";
import { daysAgo, listOf, row } from "./testData";
import type { PlanRow, StoppedGroup } from "./types";

const inGroup = (
  slug: string,
  group: StoppedGroup | null,
  more: Partial<PlanRow> = {}
) => row({ slug, group, ...more });

const left = (left_count: number): PlanRow["phases"] => ({
  read_at: daysAgo(0),
  declared: 9,
  confirmed: 9 - left_count,
  left_count,
  left: [],
  partial: false,
});

const slugsOf = (rows: readonly PlanRow[]) => rows.map((r) => r.slug);

function sections(
  rows: PlanRow[],
  more: Parameters<typeof listOf>[2] = {}
): Partial<Record<StoppedSectionId, string[]>> {
  const reading = readStoppedPlans(listOf("stopped", rows, more));
  return Object.fromEntries(
    reading.sections.map((s) => [s.id, slugsOf(s.rows)])
  );
}

describe("the sections of the stopped plans", () => {
  it("sorts them by what is missing, the nearest to done first", () => {
    const reading = readStoppedPlans(
      listOf("stopped", [
        inGroup("closing", "only_needs_closing"),
        inGroup("reading", "not_read_yet", { phases: null }),
        inGroup("unread", "could_not_read", { phases: null }),
        inGroup("none", "no_phases"),
        inGroup("nothing", "nothing_confirmed"),
        inGroup("several", "several_phases_left"),
        inGroup("says", "one_phase_left", { document_status: "SHIPPED" }),
        inGroup("one", "one_phase_left"),
      ])
    );
    expect(reading.sections.map((s) => [s.id, slugsOf(s.rows)])).toEqual([
      ["one_left", ["one"]],
      ["several_left", ["several"]],
      ["none_confirmed", ["nothing"]],
      ["no_phases", ["none"]],
      ["could_not_read", ["unread"]],
      ["still_reading", ["reading"]],
      ["needs_closing", ["closing"]],
      ["say_finished", ["says"]],
    ]);
    expect(reading.total).toBe(8);
    expect(reading.final).toBe(true);
  });

  it("can still grow while it is not known whether more have stopped", () => {
    const reading = readStoppedPlans(
      listOf("stopped", [inGroup("one", "one_phase_left")], { left_out: 2 })
    );
    expect(reading.final).toBe(false);
    expect(reading.leftOut).toBe(2);
    expect(reading.total).toBe(1);
  });

  it("has no section without a plan", () => {
    expect(sections([inGroup("one", "one_phase_left")])).toEqual({
      one_left: ["one"],
    });
  });

  it("puts those with the fewest missing phases first, then the newest change", () => {
    expect(
      sections([
        inGroup("new, five left", "several_phases_left", { phases: left(5) }),
        inGroup("new, two left", "several_phases_left", { phases: left(2) }),
        inGroup("old, two left", "several_phases_left", { phases: left(2) }),
      ])
    ).toEqual({
      several_left: ["new, two left", "old, two left", "new, five left"],
    });
  });

  it.each(["SHIPPED 2026-12-30", "superseded", "OBSOLETE"])(
    "keeps a plan whose own text says %j apart",
    (document_status) => {
      const says = { document_status };
      expect(
        sections([
          inGroup("one", "one_phase_left", says),
          inGroup("none", "no_phases", says),
          inGroup("closing", "only_needs_closing", says),
          inGroup("reading", "not_read_yet", { ...says, phases: null }),
          inGroup("unread", "could_not_read", { ...says, phases: null }),
        ])
      ).toEqual({
        say_finished: ["one", "none"],
        needs_closing: ["closing"],
        still_reading: ["reading"],
        could_not_read: ["unread"],
      });
    }
  );

  it("does not take VETTED or an unread library for finished", () => {
    expect(
      sections([
        inGroup("vetted", "one_phase_left", { document_status: "VETTED" }),
      ])
    ).toEqual({ one_left: ["vetted"] });
    for (const document_status_read of [false, undefined]) {
      const answer = listOf("stopped", [inGroup("one", "one_phase_left")], {
        document_status_read,
      });
      expect(readStoppedPlans(answer).libraryRead).toBe(false);
    }
  });

  it("calls a group that it does not know not read", () => {
    const strange = "half_done" as StoppedGroup;
    expect(
      sections([inGroup("strange", strange), inGroup("none", null)])
    ).toEqual({ could_not_read: ["strange", "none"] });
  });
});

describe("the numbers of the stopped plans", () => {
  const rows = [
    inGroup("one", "one_phase_left"),
    inGroup("two", "not_read_yet", { phases: null }),
  ];

  it("add up to the number of stopped plans", () => {
    const many = (
      [
        "one_phase_left",
        "several_phases_left",
        "nothing_confirmed",
        "no_phases",
        "only_needs_closing",
      ] as const
    ).flatMap((group, g) =>
      Array.from({ length: 7 + g }, (_, i) =>
        inGroup(`${group}-${i}`, group, {
          document_status: i % 3 === 0 ? "shipped" : null,
        })
      )
    );
    const reading = readStoppedPlans(listOf("stopped", many));
    const sum = reading.sections.reduce((n, s) => n + s.rows.length, 0);
    expect(sum).toBe(reading.total);
    expect(reading.total).toBe(45);
  });

  it("are not final while coord still reads some of them", () => {
    const answer = listOf("stopped", rows, {
      progress_known: { plans: 2, known: 1, reading: true },
    });
    expect(readStoppedPlans(answer)).toMatchObject({
      final: false,
      stillReading: 1,
    });
  });

  it("do not say that coord still reads when it has ended, with a plan unread", () => {
    const answer = listOf("stopped", rows, {
      progress_known: { plans: 2, known: 1, reading: false },
    });
    expect(readStoppedPlans(answer)).toMatchObject({
      final: true,
      stillReading: 0,
    });
  });

  it("are not final when the answer was cut and coord did not count", () => {
    const counts = {
      stopped: null,
      ends_without_restart: null,
      needs_operator: null,
    };
    expect(
      readStoppedPlans(listOf("stopped", rows, { counts, truncated: true }))
    ).toMatchObject({ total: 2, missing: 0, final: false });
  });

  it("are not final when the answer leaves plans out", () => {
    const counts = {
      stopped: 3_000,
      ends_without_restart: 0,
      needs_operator: 0,
    };
    expect(
      readStoppedPlans(
        listOf("stopped", rows, { counts, total: 3_000, truncated: true })
      )
    ).toMatchObject({ total: 3_000, final: false, missing: 2_998 });
    expect(
      readStoppedPlans(
        listOf("stopped", rows, { counts: { ...counts, stopped: 5 } })
      )
    ).toMatchObject({ total: 5, final: false, missing: 3 });
  });

  it("come from the rows when coord did not count", () => {
    const counts = {
      stopped: null,
      ends_without_restart: null,
      needs_operator: null,
    };
    expect(readStoppedPlans(listOf("stopped", rows, { counts }))).toMatchObject(
      { total: 2, missing: 0 }
    );
  });
});
