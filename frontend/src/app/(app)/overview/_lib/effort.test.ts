import { describe, expect, it } from "vitest";
import {
  byDayWorked,
  effortBody,
  effortTable,
  effortWritable,
  parseEffortCsv,
  type EffortTableOptions,
} from "./effort";
import { ledgerParams, NO_FILTER, type EffortEntry } from "./effort-api";

const OPTIONS: EffortTableOptions = {
  roles: [{ code: "BE", name: "Backend" }],
  phases: [{ id: "phase-1", code: "A1", name: "Discovery" }],
  known: true,
  forOthers: true,
  dayRates: false,
};

const fieldOf = (options: EffortTableOptions, name: string) =>
  effortTable(options).fields.find((f) => f.field === name);

describe("what a viewer may log", () => {
  it("offers other people's names only to whoever may log for them", () => {
    expect(fieldOf(OPTIONS, "person")?.readOnly).toBeUndefined();
    expect(effortWritable(true)).toContain("person");
    const own = { ...OPTIONS, forOthers: false };
    expect(fieldOf(own, "person")?.readOnly).toBe(true);
    expect(effortWritable(false)).not.toContain("person");
  });

  it("asks for a role, and shows the cost, only where day rates price time", () => {
    expect(fieldOf(OPTIONS, "role_code")?.required).toBe(false);
    expect(fieldOf(OPTIONS, "cost_micros")).toBeUndefined();
    const priced = { ...OPTIONS, dayRates: true };
    expect(fieldOf(priced, "role_code")?.required).toBe(true);
    expect(fieldOf(priced, "cost_micros")?.readOnly).toBe(true);
  });

  it("keeps a phase or role the baseline no longer has as a choice", () => {
    const table = effortTable(OPTIONS, [
      { role_code: "OLD", phase_id: "gone" },
      { role_code: "BE", phase_id: "phase-1" },
    ]);
    const options = (name: string) => {
      const field = table.fields.find((f) => f.field === name)!;
      return "options" in field ? field.options : undefined;
    };
    expect(options("role_code")).toEqual([
      { value: "BE", label: "BE Backend" },
      { value: "OLD", label: "OLD" },
    ]);
    expect(options("phase_id")).toEqual([
      { value: "phase-1", label: "A1 Discovery" },
      { value: "gone", label: "A phase of another estimate" },
    ]);
  });

  it("calls no phase another estimate's, and reads no paste, before the baseline is known", () => {
    const unread = { ...OPTIONS, known: false, roles: [], phases: [] };
    const phase = effortTable(unread, [
      { role_code: null, phase_id: "phase-1" },
    ]).fields.find((f) => f.field === "phase_id")!;
    expect("options" in phase && phase.options).toEqual([
      { value: "phase-1", label: "Phase not loaded" },
    ]);
    const { rows, issues } = parseEffortCsv("2026-10-20,2,BE", unread);
    expect(rows).toEqual([]);
    expect(issues[0]?.message).toContain("aren't loaded");
  });
});

describe("effortBody", () => {
  it("leaves a new entry's empty name out, so it is the writer's own", () => {
    expect(effortBody({ hours: "2", person: " " }, "create")).toEqual({
      hours: "2",
    });
  });

  it("leaves it to the server what another name does to the account", () => {
    expect(effortBody({ person: "Ivo" }, "update")).toEqual({ person: "Ivo" });
    expect(effortBody({ person: "Ivo" }, "create")).toEqual({ person: "Ivo" });
  });

  it("does not touch the person in an edit that doesn't", () => {
    expect(effortBody({ note: "x" }, "update")).toEqual({ note: "x" });
  });

  it("refuses to leave an entry with nobody's name", () => {
    expect(effortBody({ person: "" }, "update")).toBe(
      "Say whose time this is."
    );
  });
});

describe("parseEffortCsv", () => {
  const messages = (text: string, options = OPTIONS) =>
    parseEffortCsv(text, options).issues.map((i) => i.message);

  it("reads a role by code or name and a phase the same way", () => {
    const { rows, issues, lines } = parseEffortCsv(
      "date,hours,role,phase,task,what,who\n2026-10-20,7.5,be,Discovery,1.2,Login page,Ana\n2026-10-21,2",
      OPTIONS
    );
    expect(issues).toEqual([]);
    expect(lines).toEqual([2, 3]);
    expect(rows[0]).toMatchObject({
      work_date: "2026-10-20",
      hours: "7.5",
      role_code: "BE",
      phase_id: "phase-1",
      task_number: "1.2",
      note: "Login page",
      person: "Ana",
    });
    expect(rows[1]).toMatchObject({ role_code: null, phase_id: null });
  });

  it.each([
    ["20/10/2026,2", /is not a date/],
    ["2026-10-20,0", /not a number of hours/],
    ["2026-10-20,25", /not a number of hours/],
    ["2026-10-20,.", /not a number of hours/],
    ["2026-10-20,2,QA", /no role “QA”.*Use one of: BE/],
    ["2026-10-20,2,BE,Z9", /no phase “Z9”.*Use one of: A1/],
  ])("refuses %s", (line, message) => {
    expect(messages(line)).toEqual([expect.stringMatching(message)]);
  });

  it("needs a role where day rates price time", () => {
    expect(messages("2026-10-20,2", { ...OPTIONS, dayRates: true })).toEqual([
      expect.stringMatching(/needs a role/),
    ]);
  });

  it("takes nobody else's time from a viewer who may log only their own", () => {
    expect(
      messages("2026-10-20,2,,,,,Ana", { ...OPTIONS, forOthers: false })
    ).toEqual([expect.stringMatching(/your own time only/)]);
  });
});

it("orders by the day worked, then by when it was logged", () => {
  const at = (id: string, work_date: string, created_at: string) =>
    ({ id, work_date, created_at }) as EffortEntry;
  const sorted = [
    at("old", "2026-10-01", "2026-10-09"),
    at("first", "2026-10-02", "2026-10-03"),
    at("second", "2026-10-02", "2026-10-04"),
  ].sort(byDayWorked);
  expect(sorted.map((e) => e.id)).toEqual(["second", "first", "old"]);
});

it("sends only the ledger filters that are set", () => {
  expect(ledgerParams(NO_FILTER)).toEqual({});
  expect(
    ledgerParams({
      ...NO_FILTER,
      kind: "effort",
      phaseId: "none",
      to: "2026-10-31",
    })
  ).toEqual({ kind: "effort", phase_id: "none", to: "2026-10-31" });
});
