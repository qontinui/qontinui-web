/**
 * The Costs page's logged-time table: its declaration for the kit's
 * `RecordTable`, its CSV columns, and how a row becomes a write.
 *
 * Anyone on the team logs their own time; whoever may edit the project's costs
 * may also log and change other people's, by name. The server decides, per
 * entry (`editable`), and this only leaves out what it would refuse.
 *
 * Pure: no React, no network.
 */

import {
  nonEmptyLines,
  splitCsvLine,
  type CsvIssue,
  type CsvResult,
} from "@/components/overview/editing/csv";
import { isIsoDay } from "@/components/overview/editing/fields";
import type {
  FieldDeclaration,
  TableDeclaration,
} from "@/components/overview/editing/registry";
import type { EffortEntry } from "./effort-api";

export interface EffortRow {
  id: string;
  version: number;
  supplied?: string[];
  work_date: string;
  person: string;
  hours: string;
  role_code: string | null;
  phase_id: string | null;
  task_number: string;
  note: string;
  cost_micros: number | null;
  rate_currency: string | null;
  editable: boolean;
}

/** A role or phase of the baseline estimate that time can be logged against. */
export interface RoleChoice {
  code: string;
  name: string;
}
export interface PhaseChoice {
  id: string;
  code: string;
  name: string;
}

export interface EffortTableOptions {
  roles: RoleChoice[];
  phases: PhaseChoice[];
  /** The baseline's roles and phases are known. Until they are, a name that
   *  isn't among them means nothing, and a paste can't be matched to them. */
  known: boolean;
  /** Only some of the entries are listed (a day, or the viewer's own). */
  narrowed?: boolean;
  /** The viewer may log and change other people's time. */
  forOthers: boolean;
  /** Labour is billed by day rate: a role is needed, and prices the time. */
  dayRates: boolean;
}

const OWN_WRITABLE = [
  "work_date",
  "hours",
  "role_code",
  "phase_id",
  "task_number",
  "note",
] as const;

export function effortWritable(forOthers: boolean): readonly string[] {
  return forOthers ? [...OWN_WRITABLE, "person"] : OWN_WRITABLE;
}

export function effortToRow(e: EffortEntry): EffortRow {
  return {
    id: e.id,
    version: e.version,
    work_date: e.work_date,
    person: e.person,
    hours: e.hours,
    role_code: e.role_code,
    phase_id: e.phase_id,
    task_number: e.task_number ?? "",
    note: e.note,
    cost_micros: e.cost_micros,
    rate_currency: e.rate_currency,
    editable: e.editable,
  };
}

/**
 * A create body or a patch as the API takes it. A new entry naming nobody is
 * the writer's own. Whether another name corrects the old one or hands the
 * entry to somebody else is the server's to say.
 */
export function effortBody(
  fields: Partial<EffortRow>,
  mode: "create" | "update"
): Record<string, unknown> | string {
  const body: Record<string, unknown> = { ...fields };
  if ("person" in body) {
    if (String(body.person ?? "").trim() === "") {
      if (mode === "update") return "Say whose time this is.";
      delete body.person;
    }
  }
  return body;
}

/** Newest first: by the day worked, then by when it was logged. */
export function byDayWorked(a: EffortEntry, b: EffortEntry): number {
  if (a.work_date !== b.work_date) return a.work_date < b.work_date ? 1 : -1;
  return a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0;
}

function find<T>(choices: T[], text: string, names: (c: T) => string[]) {
  const wanted = text.trim().toLowerCase();
  return choices.find((c) => names(c).some((n) => n.toLowerCase() === wanted));
}

const phaseLabel = (p: PhaseChoice) => `${p.code} ${p.name}`;

export function parseEffortCsv(
  text: string,
  { roles, phases, known, forOthers, dayRates }: EffortTableOptions
): CsvResult<EffortRow> {
  if (!known) {
    const message =
      "The roles and phases of the baseline estimate aren't loaded, so these lines can't be matched to them yet.";
    return {
      rows: [],
      issues: [{ line: 0, text: "", message, severity: "error" }],
      lines: [],
    };
  }
  const issues: CsvIssue[] = [];
  const rows: EffortRow[] = [];
  const rowLines: number[] = [];
  const lines = nonEmptyLines(text);
  const first = (splitCsvLine(lines[0]?.text ?? "")[0] ?? "")
    .trim()
    .toLowerCase();
  for (const entry of lines.slice(first === "date" ? 1 : 0)) {
    const [
      day = "",
      hours = "",
      role = "",
      phase = "",
      task = "",
      note = "",
      who = "",
    ] = splitCsvLine(entry.text).map((cell) => cell.trim());
    const fail = (message: string) =>
      issues.push({
        line: entry.line,
        text: entry.text,
        message,
        severity: "error",
      });
    if (!isIsoDay(day)) {
      fail(`“${day}” is not a date. Write it as 2026-10-20.`);
      continue;
    }
    const worked = Number(hours);
    if (!/^\d*(\.\d+)?$/.test(hours) || !(worked > 0) || worked > 24) {
      fail(`“${hours}” is not a number of hours. Write it as 7.5, up to 24.`);
      continue;
    }
    const roleFound = role
      ? find(roles, role, (r) => [r.code, r.name])
      : undefined;
    if (role && !roleFound) {
      fail(
        `There is no role “${role}” in the baseline estimate. Use one of: ${
          roles.map((r) => r.code).join(", ") || "add roles to it first"
        }.`
      );
      continue;
    }
    if (!roleFound && dayRates) {
      fail("Time is billed by day rate here, so it needs a role.");
      continue;
    }
    const phaseFound = phase
      ? find(phases, phase, (p) => [p.code, p.name, phaseLabel(p)])
      : undefined;
    if (phase && !phaseFound) {
      fail(
        `There is no phase “${phase}” in the baseline estimate. Use one of: ${
          phases.map((p) => p.code).join(", ") || "add phases to it first"
        }.`
      );
      continue;
    }
    if (who && !forOthers) {
      fail("You can log your own time only. Leave the name out.");
      continue;
    }
    rows.push({
      ...blankEffort(),
      work_date: day,
      hours,
      role_code: roleFound?.code ?? null,
      phase_id: phaseFound?.id ?? null,
      task_number: task,
      note,
      person: who,
    });
    rowLines.push(entry.line);
  }
  return { rows, issues, lines: rowLines };
}

export const OTHER_PHASE = "A phase of another estimate";
export const PHASE_NOT_LOADED = "Phase not loaded";

function blankEffort(): EffortRow {
  return {
    id: "",
    version: 0,
    work_date: "",
    person: "",
    hours: "",
    role_code: null,
    phase_id: null,
    task_number: "",
    note: "",
    cost_micros: null,
    rate_currency: null,
    editable: true,
  };
}

/** The choices, plus one for each value an entry already has that is not among
 *  them (an older estimate's phase, a role since renamed), so it can be read
 *  and an unrelated edit does not clear it. */
function withUsed(
  choices: { value: string; label: string }[],
  used: (string | null)[],
  label: (value: string) => string
) {
  const known = new Set(choices.map((c) => c.value));
  const extra = [...new Set(used)].filter(
    (v): v is string => v !== null && !known.has(v)
  );
  return [
    ...choices,
    ...extra.map((value) => ({ value, label: label(value) })),
  ];
}

export function effortTable(
  options: EffortTableOptions,
  entries: Pick<EffortEntry, "role_code" | "phase_id">[] = []
): TableDeclaration<EffortRow> {
  const { roles, phases, known, narrowed, forOthers, dayRates } = options;
  const cost: FieldDeclaration<EffortRow> = {
    field: "cost_micros",
    currencyField: "rate_currency",
    label: "Cost",
    kind: "money",
    emptyLabel: "no day rate",
    readOnly: true,
  };
  return {
    resource: "effort_entries",
    schemaDef: "EffortEntryCreate",
    singular: "time entry",
    plural: "time entries",
    emptyText: narrowed ? "No time matches." : "No time logged yet.",
    // The same hours on the same work, twice in a day, are two entries.
    identity: [],
    fields: [
      { field: "work_date", label: "Day", kind: "date", required: true },
      { field: "hours", label: "Hours", kind: "decimal", required: true },
      {
        field: "person",
        label: "Who",
        kind: "text",
        ...(forOthers
          ? { placeholder: "You" }
          : { readOnly: true, emptyLabel: "You" }),
      },
      {
        field: "role_code",
        label: "Role",
        kind: "select",
        required: dayRates,
        options: withUsed(
          roles.map((r) => ({ value: r.code, label: `${r.code} ${r.name}` })),
          entries.map((e) => e.role_code),
          (code) => code
        ),
        emptyLabel: "No role",
      },
      {
        field: "phase_id",
        label: "Phase",
        kind: "select",
        options: withUsed(
          phases.map((p) => ({ value: p.id, label: phaseLabel(p) })),
          entries.map((e) => e.phase_id),
          () => (known ? OTHER_PHASE : PHASE_NOT_LOADED)
        ),
        emptyLabel: "No phase",
      },
      { field: "task_number", label: "Task", kind: "code" },
      { field: "note", label: "What was done", kind: "text" },
      ...(dayRates ? [cost] : []),
    ],
    blank: blankEffort,
    csv: {
      label: "Paste time",
      help: `One entry per line: date, hours, role, phase, task number, what was done${
        forOthers ? ", and who did it (you, when left out)" : ""
      }. Date and hours are required${
        dayRates ? ", and so is the role" : ""
      }. A paste only adds entries.`,
      placeholder: `date,hours,role,phase,task,what${forOthers ? ",who" : ""}\n2026-10-20,7.5,BE,A1,1.2,Login page${
        forOthers ? ",Ana Horvat" : ""
      }`,
      parse: (text) => parseEffortCsv(text, options),
      keeps: "adds",
    },
  };
}
