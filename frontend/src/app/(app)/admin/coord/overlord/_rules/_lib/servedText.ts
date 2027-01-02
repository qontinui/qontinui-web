/**
 * The text coord serves for a policy document with clauses, read back into clauses.
 *
 * Coord keeps earlier versions as text only, so this is how the pages show what a
 * rule said before a change. It reads the lines coord writes. Pure.
 */

import {
  CLAUSE_HEADER,
  WRITTEN_FROM_CLAUSES,
} from "../../../prompt-documents/_lib/clauseRows";
import type { Clause } from "../../../prompt-documents/types";

/** A labelled line: `- **trigger:** …`. Only `\n` ends it, as for coord. */
export const LABEL = /^\s*- \*\*(.*?):\*\*\s*(.*)$/s;
const ITEM = /^\s+[0-9]+\. (.*)$/s;

type Scalar = "trigger" | "action" | "bounds" | "escalate_if";
const SCALAR_OF: Record<string, Scalar | "category" | "status" | "tier"> = {
  category: "category",
  status: "status",
  tier: "tier",
  trigger: "trigger",
  action: "action",
  bounds: "bounds",
  "escalate if": "escalate_if",
};

export interface ServedText {
  /** The text before the first entry. */
  preamble: string;
  clauses: Clause[];
}

function emptyClause(clauseId: string, position: number): Clause {
  return {
    clause_id: clauseId,
    category: "",
    status: "proposed",
    tier: null,
    trigger: "",
    action: "",
    bounds: "",
    escalate_if: "",
    anti_triggers: [],
    depends_on: [],
    links: [],
    position,
    source: null,
  };
}

/**
 * The entries of a served body, in its order: how an earlier version read. Coord
 * keeps versions as text only, so this reads the lines coord writes. A field may
 * run over several lines and ends at a blank one; unknown labels are left out.
 */
export function parseServedText(body: string): ServedText {
  const preamble: string[] = [];
  const clauses: Clause[] = [];
  let current: Clause | null = null;
  let scalar: keyof Clause | null = null;
  let inItems = false;
  for (const raw of body.split("\n")) {
    const line = raw.replace(/\r+$/, "");
    const start = line.trimStart();
    if (start.startsWith(CLAUSE_HEADER)) {
      const id = start.slice(CLAUSE_HEADER.length).trim().split(/\s+/)[0] ?? "";
      current = emptyClause(id, clauses.length);
      clauses.push(current);
      scalar = null;
      inItems = false;
      continue;
    }
    if (current === null) {
      if (!start.startsWith(WRITTEN_FROM_CLAUSES)) preamble.push(line);
      continue;
    }
    const label = LABEL.exec(line);
    if (label) {
      scalar = null;
      inItems = false;
      const name = label[1] ?? "";
      const value = label[2] ?? "";
      const field = SCALAR_OF[name];
      if (field) {
        scalar = field;
        Object.assign(current, { [field]: value });
      } else if (name === "anti-triggers") {
        inItems = true;
      } else if (name === "links" || name === "depends on") {
        const items = value
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean);
        if (name === "links") current.links = items;
        else current.depends_on = items;
      }
      continue;
    }
    const item: RegExpExecArray | null = inItems ? ITEM.exec(line) : null;
    if (item) {
      current.anti_triggers.push((item[1] ?? "").trim());
    } else if (line.trim() === "") {
      scalar = null;
      inItems = false;
    } else if (scalar !== null) {
      Object.assign(current, { [scalar]: `${current[scalar]}\n${line}` });
    }
  }
  return { preamble: preamble.join("\n").trim(), clauses };
}
