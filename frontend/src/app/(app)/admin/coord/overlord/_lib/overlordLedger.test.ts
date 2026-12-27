/**
 * The `/admin/coord/overlord` derivations, pinned (plan
 * `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5). Every fixture is coord's wire shape run through `readLedgerPage`,
 * so the parser is exercised by every case.
 */

import { describe, expect, it } from "vitest";
import type {
  OverlordInterventionEntry,
  OverlordInterventionsQuery,
} from "@/lib/api/operations/overlordInterventions";
import {
  escalationRow,
  falseFinishRow,
  labelRow,
  legacyLabelRow,
  recheckRow,
  rejudgmentRow,
  STOP_SHORT_MANUAL_DOC,
  STOP_SHORT_NAMED_DOC,
  successor,
  wireEntry,
  wirePage,
  wireRow,
  type WireRow,
} from "../__fixtures__/ledger";
import {
  agreementHeadline,
  agreementWords,
  chainLength,
  chainRows,
  citedClause,
  classLabelBody,
  clauseOccurrences,
  clearedChains,
  currentLabel,
  deriveLedgerHealth,
  escalatedAt,
  escalationClause,
  escalationQueue,
  escalationVerdict,
  falseFinishBody,
  falseFinishHeadline,
  auditSaysFalseFinish,
  falseFinishNote,
  finishMayBeHidden,
  FULL_LEDGER_QUERY,
  finishLabelled,
  HIDDEN_FINISH_REASON,
  hasFalseFinish,
  isEscalation,
  labelByIdHref,
  isExecutedEFinish,
  isExecutedFinish,
  isExecutedFinishRow,
  labelBodyFor,
  labelFailed,
  labelSucceeded,
  labelWordsOf,
  labelWriteState,
  ledgerQuery,
  DEFAULT_LEDGER_FILTERS,
  MALFORMED_SENTENCE,
  needsVerdict,
  newestExecutedFinishRow,
  NO_CLAUSE_TEXT,
  ownLabelNote,
  unattributedLabelNote,
  policyHref,
  readChainSet,
  readLedgerPage,
  readStopShortDocument,
  recheckClearedFinishes,
  SET_MAX_PAGES,
  STOP_SHORT_HREF,
  UNDO_COMMAND,
  type LedgerHealthInput,
} from "./overlordLedger";

/** Chains through the real parser, as the page gets them. */
function entries(...chains: WireRow[][]): OverlordInterventionEntry[] {
  const page = readLedgerPage(wirePage(chains.map(wireEntry)));
  if (!page) throw new Error("fixture did not parse");
  return page.interventions;
}

function one(...rows: WireRow[]): OverlordInterventionEntry {
  const [entry] = entries(rows);
  if (!entry) throw new Error("no entry");
  return entry;
}

describe("readLedgerPage", () => {
  it("narrows coord's page and ignores unknown keys", () => {
    const first = wireRow({ extra: "ignored" });
    const page = readLedgerPage({
      ...wirePage([wireEntry([first])], { total_matching: 7, truncated: true }),
      unknown_key: 1,
    });
    expect(page?.total_matching).toBe(7);
    expect(page?.truncated).toBe(true);
    expect(page?.interventions[0]?.intervention_id).toBe(first.intervention_id);
    expect(page?.interventions[0]?.history).toHaveLength(1);
  });

  it("is null for anything that is not coord's page", () => {
    expect(readLedgerPage(null)).toBeNull();
    expect(readLedgerPage({ interventions: [] })).toBeNull();
    expect(
      readLedgerPage({ interventions: [], total_matching: 0, truncated: "no" })
    ).toBeNull();
    // An entry without its ids makes the whole page unreadable.
    expect(
      readLedgerPage(
        wirePage([{ verb: "escalate" } as Record<string, unknown>])
      )
    ).toBeNull();
    // So does a history row without them.
    const row = wireRow();
    expect(
      readLedgerPage(wirePage([{ ...wireEntry([row]), history: [{}] }]))
    ).toBeNull();
  });

  it("is null for an entry served with no history key, rather than a one-row chain", () => {
    const entry = wireEntry([wireRow()]);
    delete entry.history;
    expect(readLedgerPage(wirePage([entry]))).toBeNull();
    expect(
      readLedgerPage(wirePage([{ ...wireEntry([wireRow()]), history: null }]))
    ).toBeNull();
  });

  it("is null for a row missing a key coord serves on every row, rather than guessing it", () => {
    const parses = (over: Record<string, unknown>, drop?: string) => {
      const row: Record<string, unknown> = { ...wireRow(), ...over };
      if (drop) delete row[drop];
      return readLedgerPage(wirePage([wireEntry([row as WireRow])])) !== null;
    };
    expect(parses({})).toBe(true);
    // null is a value coord serves; an absent key is not.
    expect(parses({ label_kind: null, mapped_operator_label: null })).toBe(
      true
    );
    expect(parses({}, "verb")).toBe(false);
    expect(parses({}, "mode")).toBe(false);
    expect(parses({ verb: null })).toBe(false);
    expect(parses({ mode: 3 })).toBe(false);
    expect(parses({}, "label_kind")).toBe(false);
    expect(parses({ label_kind: 1 })).toBe(false);
    expect(parses({}, "mapped_operator_label")).toBe(false);
    // A history row is held to the same shape as the entry.
    const ok = wireRow();
    const bad: Record<string, unknown> = { ...ok };
    delete bad.label_kind;
    expect(
      readLedgerPage(wirePage([{ ...wireEntry([ok]), history: [bad] }]))
    ).toBeNull();
  });
});

describe("the executed-finish predicate (coord's EXECUTED_FINISH_PREDICATE)", () => {
  const cases: [string, Partial<WireRow>, boolean][] = [
    ["typed true", { executed: true, evidence: {} }, true],
    [
      "typed false beats evidence true",
      { executed: false, evidence: { executed: true } },
      false,
    ],
    [
      "typed null falls back to evidence true",
      { executed: null, evidence: { executed: true } },
      true,
    ],
    [
      'typed null falls back to evidence "true"',
      { executed: null, evidence: { executed: "true" } },
      true,
    ],
    [
      "typed null with evidence false",
      { executed: null, evidence: { executed: false } },
      false,
    ],
    [
      "typed null with no evidence flag",
      { executed: null, evidence: {} },
      false,
    ],
    [
      "typed null with evidence that is not an object",
      { executed: null, evidence: "executed" },
      false,
    ],
    ["shadow mode", { mode: "shadow", executed: true }, false],
    ["another verb", { verb: "escalate", executed: true }, false],
  ];
  it.each(cases)("%s", (_name, over, expected) => {
    const entry = one(wireRow(over));
    expect(isExecutedFinishRow(entry)).toBe(expected);
    expect(isExecutedFinish(entry)).toBe(expected);
  });

  it("is true for a chain when any of its rows is an executed finish", () => {
    const finish = wireRow();
    const later = successor(finish, { executed: false });
    expect(isExecutedFinish(one(finish, later))).toBe(true);
    // A re-check (verb leave) or a re-judgment (a nudge, class A) on top of
    // the finish does not hide it.
    expect(
      isExecutedFinish(one(finish, recheckRow(finish, { t4h: "passed" })))
    ).toBe(true);
    expect(
      isExecutedFinish(
        one(finish, rejudgmentRow(finish, { stop_class: "A", verb: "nudge" }))
      )
    ).toBe(true);
  });

  it("isExecutedEFinish needs the executed finish to be class E, as coord's label door does", () => {
    const finish = wireRow();
    expect(isExecutedEFinish(one(finish))).toBe(true);
    expect(
      isExecutedEFinish(
        one(finish, rejudgmentRow(finish, { stop_class: "A", verb: "nudge" }))
      )
    ).toBe(true);
    // A legacy finish of another class counts as an executed finish, but
    // coord takes no false finish on it.
    const legacy = wireRow({ stop_class: "D", legacy_class: true });
    expect(isExecutedFinish(one(legacy))).toBe(true);
    expect(isExecutedEFinish(one(legacy))).toBe(false);
    expect(isExecutedEFinish(one(escalationRow("c")))).toBe(false);
    expect(isExecutedEFinish(one(wireRow({ mode: "shadow" })))).toBe(false);
  });

  it("names the class of the chain's newest executed finish", () => {
    const legacy = wireRow({ stop_class: "D", legacy_class: true });
    const nudge = rejudgmentRow(legacy, { stop_class: "A", verb: "nudge" });
    expect(newestExecutedFinishRow(one(legacy, nudge))?.stop_class).toBe("D");
    expect(newestExecutedFinishRow(one(escalationRow("c")))).toBeNull();
  });

  it("suspects a hidden finish only on a truncated chain whose newest row is class E and that shows no executed E finish", () => {
    const truncated = (...rows: WireRow[]) => {
      const page = readLedgerPage(
        wirePage([{ ...wireEntry(rows), history_truncated: true }])
      );
      const entry = page?.interventions[0];
      if (!entry) throw new Error("no entry");
      return entry;
    };
    const finish = wireRow();
    // A re-check keeps the chain's class: its newest row is class E.
    const leave = recheckRow(finish, { t4h: { verdict: "passed" } });
    // The served rows hold no finish: it may be in the rows coord cut, and a
    // class label on this E row would read as the finish's verdict.
    expect(finishMayBeHidden(truncated(leave))).toBe(true);
    // The finish is in the served rows: nothing is hidden.
    expect(finishMayBeHidden(truncated(finish, leave))).toBe(false);
    // A chain served whole hides nothing.
    expect(finishMayBeHidden(one(leave))).toBe(false);
    // A newest row of another class takes A and B as grades of that
    // judgment, which coord's metric never reads as a finish verdict.
    const nudge = rejudgmentRow(leave, { stop_class: "A", verb: "nudge" });
    expect(finishMayBeHidden(truncated(nudge))).toBe(false);
    const escalated = rejudgmentRow(leave, {
      stop_class: "B",
      verb: "escalate",
    });
    expect(finishMayBeHidden(truncated(escalated))).toBe(false);
    expect(HIDDEN_FINISH_REASON).toBe(
      "this chain's history is truncated, and its finish may be older than the 50 rows coord serves, so a class A or B here could read as a verdict on a finish the page cannot see"
    );
    // The door named instead is the by-id form, prefilled with the chain.
    expect(labelByIdHref("a1/b 2")).toBe(
      "/admin/coord/overlord/label?intervention_id=a1%2Fb%202"
    );
  });

  it("states a chain's length, and a truncated chain served without history_len only as a floor", () => {
    const finish = wireRow();
    const leave = recheckRow(finish, { t4h: { verdict: "passed" } });
    expect(chainLength(one(finish, leave))).toEqual({
      count: 2,
      floor: false,
    });
    const parse = (entry: Record<string, unknown>) => {
      const read = readLedgerPage(wirePage([entry]))?.interventions[0];
      if (!read) throw new Error("no entry");
      return read;
    };
    const truncated = { ...wireEntry([leave]), history_truncated: true };
    // coord says how long the chain is: exact.
    expect(chainLength(parse({ ...truncated, history_len: 60 }))).toEqual({
      count: 60,
      floor: false,
    });
    // It does not: the rows served are only a floor.
    expect(chainLength(parse({ ...truncated, history_len: null }))).toEqual({
      count: 1,
      floor: true,
    });
    // Served whole without one: the rows served are the chain.
    expect(
      chainLength(parse({ ...wireEntry([finish, leave]), history_len: null }))
    ).toEqual({ count: 2, floor: false });
  });

  it("reads an entry served with an empty history as its own chain", () => {
    const row = wireRow();
    const page = readLedgerPage(
      wirePage([{ ...row, history: [], history_len: 0 }])
    );
    const entry = page?.interventions[0];
    if (!entry) throw new Error("no entry");
    expect(chainRows(entry)).toEqual([entry]);
    expect(isExecutedFinish(entry)).toBe(true);
  });
});

describe("labels on a chain", () => {
  it("finishLabelled reads a label on the chain's newest finish or after it, legacy letters included", () => {
    const finish = wireRow();
    expect(finishLabelled(one(finish))).toBe(false);
    expect(finishLabelled(one(finish, labelRow(finish, "E")))).toBe(true);
    const legacy = wireRow({ stop_class: "D", legacy_class: true });
    expect(finishLabelled(one(legacy, legacyLabelRow(legacy, "C")))).toBe(true);
    // A chain that executed no finish has no finish to label.
    const escalation = escalationRow("c");
    expect(finishLabelled(one(escalation, labelRow(escalation, "A")))).toBe(
      false
    );
  });

  it("finishLabelled takes no label written before the finish as a verdict on it", () => {
    // Judged `leave` A, labelled A, then finished: coord writes no label on
    // the finish, which changes the class (`inherited_label`).
    const leave = wireRow({
      verb: "leave",
      stop_class: "A",
      executed: null,
      evidence: {},
    });
    const labelled = labelRow(leave, "A");
    const finish = rejudgmentRow(labelled, {
      stop_class: "E",
      verb: "finish+close",
      executed: true,
      evidence: { executed: true },
    });
    const chain = one(leave, labelled, finish);
    expect(isExecutedFinish(chain)).toBe(true);
    expect(finishLabelled(chain)).toBe(false);
    expect(needsVerdict([chain], clearedChains([chain]))).toHaveLength(1);
    expect(recheckClearedFinishes([chain], clearedChains([chain]))).toBe(0);
    // A label after the finish is its verdict.
    const judged = one(leave, labelled, finish, labelRow(finish, "E"));
    expect(finishLabelled(judged)).toBe(true);
    expect(needsVerdict([judged], clearedChains([judged]))).toEqual([]);
  });

  it("hasFalseFinish follows the chain's CURRENT finish label, as coord's metric does", () => {
    const finish = wireRow();
    const ff = falseFinishRow(finish, "the PR was never opened");
    expect(hasFalseFinish(one(finish, ff))).toBe(true);
    expect(falseFinishNote(one(finish, ff))).toBe("the PR was never opened");
    // Corrected afterwards with "Finish was right": no longer a false finish.
    expect(hasFalseFinish(one(finish, ff, labelRow(ff, "E")))).toBe(false);
    expect(hasFalseFinish(one(finish, labelRow(finish, "E")))).toBe(false);
  });

  it("counts a false finish that names a class, A or B", () => {
    const finish = wireRow();
    for (const letter of ["A", "B"] as const) {
      const ff = falseFinishRow(finish, "owed a PR", {}, letter);
      expect(hasFalseFinish(one(finish, ff))).toBe(true);
      expect(falseFinishNote(one(finish, ff))).toBe("owed a PR");
    }
  });

  it("lets a later class label on an E row supersede a false finish, as coord's metric does", () => {
    const finish = wireRow();
    const ff = falseFinishRow(finish);
    // The class stays E on the label row, so coord reads it as the newest
    // verdict on the finish: not a false finish any more.
    expect(hasFalseFinish(one(finish, ff, labelRow(ff, "A")))).toBe(false);
  });

  it("finishLabelled takes a class label grading a later re-judgment as no verdict on the finish", () => {
    const finish = wireRow();
    const nudge = rejudgmentRow(finish, { stop_class: "A", verb: "nudge" });
    // The A grades the re-judgment, not the finish: it still awaits a verdict.
    expect(finishLabelled(one(finish, nudge, labelRow(nudge, "A")))).toBe(
      false
    );
    // An E there says nothing was owed, and a false finish says the finish
    // was wrong: both are verdicts on it.
    expect(finishLabelled(one(finish, nudge, labelRow(nudge, "E")))).toBe(true);
    expect(finishLabelled(one(finish, nudge, falseFinishRow(nudge)))).toBe(
      true
    );
    // A legacy finish of another class is graded on a row of its own class.
    const legacy = wireRow({ stop_class: "D", legacy_class: true });
    expect(finishLabelled(one(legacy, labelRow(legacy, "A")))).toBe(true);
    const legacyNudge = rejudgmentRow(legacy, {
      stop_class: "A",
      verb: "nudge",
    });
    expect(
      finishLabelled(one(legacy, legacyNudge, labelRow(legacyNudge, "A")))
    ).toBe(false);
  });

  it("lets an E label on a re-judged (non-E) row supersede a false finish, as coord's metric does", () => {
    const finish = wireRow();
    const ff = falseFinishRow(finish);
    const nudge = rejudgmentRow(ff, { stop_class: "A", verb: "nudge" });
    // "Finish was right" on the re-judged row: the row stays class A, and the
    // letter E is still a verdict on the finish (`newest_label_false` reads a
    // label whose row is class E OR whose letter is E).
    expect(hasFalseFinish(one(finish, ff, nudge))).toBe(true);
    expect(hasFalseFinish(one(finish, ff, nudge, labelRow(nudge, "E")))).toBe(
      false
    );
  });

  it("keeps a false finish under a class label on a re-judged (non-E) row", () => {
    const finish = wireRow();
    const ff = falseFinishRow(finish);
    const nudge = rejudgmentRow(ff, { stop_class: "A", verb: "nudge" });
    // The re-judgment writes no label columns, and the A that grades it is
    // not a verdict on the finish.
    expect(hasFalseFinish(one(finish, ff, nudge))).toBe(true);
    expect(hasFalseFinish(one(finish, ff, nudge, labelRow(nudge, "A")))).toBe(
      true
    );
  });

  it("attributes a label note only to the row that introduced it", () => {
    const finish = wireRow();
    const ff = falseFinishRow(finish, "owed a PR");
    const right = labelRow(ff, "E");
    // Written without a note, so it inherits the evidence that carries one.
    const ffB = falseFinishRow(right, undefined, {}, "B");
    expect(ffB.evidence).toMatchObject({ label_note: "owed a PR" });
    const entry = one(finish, ff, right, ffB);
    expect(hasFalseFinish(entry)).toBe(true);
    expect(falseFinishNote(entry)).toBeNull();
    const rows = chainRows(entry);
    expect(rows.map((_, i) => ownLabelNote(rows, i))).toEqual([
      null,
      "owed a PR",
      null,
      null,
    ]);
    // A false finish that brings a note of its own shows it.
    const ffNew = falseFinishRow(right, "owed the migration", {}, "B");
    expect(falseFinishNote(one(finish, ff, right, ffNew))).toBe(
      "owed the migration"
    );
  });

  it("keeps a false finish's note when a later row inherits the label without it", () => {
    const finish = wireRow();
    for (const letter of [null, "A", "B"] as const) {
      const ff = falseFinishRow(finish, "owed a PR", {}, letter);
      // /overlord-audit's nightly row: it keeps the class, so coord serves
      // the label on it, and its evidence is the FINISH's plus `audit`.
      const audit = successor(ff, {
        verb: "leave",
        evidence: {
          ...(finish.evidence as Record<string, unknown>),
          audit: { verdict: "owed" },
        },
      });
      expect(audit.label_kind).toBe("false_finish");
      expect(falseFinishNote(one(finish, ff, audit))).toBe("owed a PR");
      // A re-check replaces the evidence too.
      const recheck = recheckRow(ff, { passed: false });
      expect(falseFinishNote(one(finish, ff, recheck))).toBe("owed a PR");
      // A successor that sends nothing inherits the note with the evidence.
      const quiet = successor(ff);
      expect(falseFinishNote(one(finish, ff, quiet))).toBe("owed a PR");
      // ...and the run carries across several such rows.
      expect(falseFinishNote(one(finish, ff, audit, successor(audit)))).toBe(
        "owed a PR"
      );
    }
  });

  it("does not attribute the oldest shown row's note on a truncated chain", () => {
    const finish = wireRow();
    const ff = falseFinishRow(finish, "owed a PR");
    // coord served only the newest row; the false finish that wrote the note
    // is older than the rows it serves.
    const quiet = successor(ff);
    const read = readLedgerPage(
      wirePage([
        { ...wireEntry([quiet]), history_truncated: true, history_len: 3 },
      ])
    )?.interventions[0];
    if (!read) throw new Error("no entry");
    const rows = chainRows(read);
    expect(ownLabelNote(rows, 0, true)).toBeNull();
    expect(unattributedLabelNote(rows, 0, true)).toBe("owed a PR");
    // Served whole, a first row has no predecessor and its note is its own.
    expect(ownLabelNote(rows, 0)).toBe("owed a PR");
    expect(unattributedLabelNote(rows, 0, false)).toBeNull();
    // The false finish is counted, but its note is not read back to it.
    expect(hasFalseFinish(read)).toBe(true);
    expect(falseFinishNote(read)).toBeNull();
    expect(falseFinishNote(one(finish, ff, quiet))).toBe("owed a PR");
  });

  it("ends the note's run at a different label", () => {
    const finish = wireRow();
    const ffA = falseFinishRow(finish, "owed a PR", {}, "A");
    // A false finish naming B, written without a note and so carrying A's
    // in its evidence, then an audit row: the B label wrote no note.
    const ffB = falseFinishRow(ffA, undefined, {}, "B");
    const audit = successor(ffB, {
      verb: "leave",
      evidence: { executed: true, audit: {} },
    });
    expect(falseFinishNote(one(finish, ffA, ffB))).toBeNull();
    expect(falseFinishNote(one(finish, ffA, ffB, audit))).toBeNull();
  });

  it("words a row's label, legacy mapping included", () => {
    const finish = wireRow();
    expect(labelWordsOf(one(finish))).toBeNull();
    expect(labelWordsOf(one(finish, falseFinishRow(finish)))).toBe(
      "false finish"
    );
    expect(
      labelWordsOf(one(finish, falseFinishRow(finish, undefined, {}, "A")))
    ).toBe("false finish (A)");
    expect(labelWordsOf(one(finish, labelRow(finish, "E")))).toBe("E");
    const e = escalationRow("c", { legacy_class: true, stop_class: "C" });
    expect(labelWordsOf(one(e, legacyLabelRow(e, "C")))).toBe("C (as B)");
    expect(labelWordsOf(one(e, legacyLabelRow(e, "D")))).toBe("D (no mapping)");
    expect(currentLabel(one(e, legacyLabelRow(e, "F")))?.label).toBe(
      "F (as A)"
    );
  });
});

describe("the retired T+24 h re-check", () => {
  const passed = { recheck: { t24h: { verdict: "passed" } } };

  it("a passed re-check on the finish's own chain clears it", () => {
    const finish = wireRow();
    const recheck = recheckRow(finish, passed.recheck);
    const chain = one(finish, recheck);
    const cleared = clearedChains([chain]);
    expect(cleared.has(chain.intervention_id)).toBe(true);
    expect(needsVerdict([chain], cleared)).toEqual([]);
  });

  it("a re-check clears only its own chain: recheck_of names a finding, not an intervention", () => {
    const finish = one(wireRow());
    const other = wireRow();
    const elsewhere = one(
      other,
      recheckRow(other, passed.recheck, {
        evidence: { ...passed, recheck_of: finish.intervention_id },
      })
    );
    const cleared = clearedChains([finish, elsewhere]);
    expect(cleared.has(finish.intervention_id)).toBe(false);
    expect(cleared.has(elsewhere.intervention_id)).toBe(true);
    expect(needsVerdict([finish], cleared)).toHaveLength(1);
  });

  it("a re-check passed before the chain's newest finish clears nothing: it checked an earlier finish", () => {
    const first = wireRow();
    const recheck = recheckRow(first, passed.recheck);
    const again = successor(recheck, {
      verb: "finish+close",
      executed: true,
      evidence: { executed: true },
    });
    const chain = one(first, recheck, again);
    expect(clearedChains([chain]).size).toBe(0);
    expect(needsVerdict([chain], clearedChains([chain]))).toHaveLength(1);
    // Re-checked again after it: cleared.
    const rechecked = one(
      first,
      recheck,
      again,
      recheckRow(again, passed.recheck)
    );
    expect(clearedChains([rechecked]).has(rechecked.intervention_id)).toBe(
      true
    );
  });

  it("a re-check clears nothing on a chain that executed no finish", () => {
    const leave = wireRow({
      verb: "leave",
      executed: null,
      evidence: passed,
    });
    expect(clearedChains([one(leave)]).size).toBe(0);
  });

  it("a string re-check clears nothing", () => {
    const finish = one(
      wireRow({ evidence: { executed: true, recheck: "passed" } })
    );
    expect(clearedChains([finish]).size).toBe(0);
    expect(needsVerdict([finish], clearedChains([finish]))).toHaveLength(1);
  });

  it("a T+4 h result alone clears nothing", () => {
    const finish = one(
      wireRow({
        evidence: { executed: true, recheck: { t4h: { verdict: "passed" } } },
      })
    );
    expect(clearedChains([finish]).size).toBe(0);
  });

  it("a failed T+24 h re-check clears nothing", () => {
    const finish = one(
      wireRow({
        evidence: { executed: true, recheck: { t24h: { verdict: "failed" } } },
      })
    );
    expect(clearedChains([finish]).size).toBe(0);
  });
});

describe("needsVerdict", () => {
  it("lists unlabelled, uncleared executed finishes, oldest first", () => {
    const newer = wireRow({ observed_at: "2026-12-03T00:00:00Z" });
    const older = wireRow({ observed_at: "2026-12-01T00:00:00Z" });
    const labelled = wireRow({ observed_at: "2026-11-01T00:00:00Z" });
    const falseFinished = wireRow({ observed_at: "2026-11-02T00:00:00Z" });
    const notExecuted = wireRow({
      observed_at: "2026-11-03T00:00:00Z",
      executed: false,
    });
    const list = entries(
      [newer],
      [older],
      [labelled, labelRow(labelled, "E")],
      [falseFinished, falseFinishRow(falseFinished)],
      [notExecuted]
    );
    expect(needsVerdict(list, new Set()).map((e) => e.intervention_id)).toEqual(
      [older.intervention_id, newer.intervention_id]
    );
  });

  it("counts the unlabelled finishes a passed T+24 h re-check took off the list", () => {
    const cleared = wireRow();
    const clearedButLabelled = wireRow();
    const open = wireRow();
    const alsoOpen = wireRow();
    const passed = { t24h: { verdict: "passed" } };
    const labelledRecheck = recheckRow(clearedButLabelled, passed);
    const list = entries(
      [cleared, recheckRow(cleared, passed)],
      [clearedButLabelled, labelledRecheck, labelRow(labelledRecheck, "E")],
      [open],
      [alsoOpen]
    );
    const set = clearedChains(list);
    // The cleared one only: not the labelled one, nor the two still open.
    expect(recheckClearedFinishes(list, set)).toBe(1);
    expect(needsVerdict(list, set)).toHaveLength(2);
  });

  it("keeps a finish whose chain was re-checked (T+4 h only) or re-judged since, even with the re-judgment labelled", () => {
    const rechecked = wireRow();
    const rejudged = wireRow();
    const graded = wireRow();
    const gradedNudge = rejudgmentRow(graded, {
      stop_class: "A",
      verb: "nudge",
    });
    const list = entries(
      [rechecked, recheckRow(rechecked, { t4h: { verdict: "passed" } })],
      [rejudged, rejudgmentRow(rejudged, { stop_class: "A", verb: "nudge" })],
      // The A grades the re-judgment: the finish still awaits its verdict.
      [graded, gradedNudge, labelRow(gradedNudge, "A")]
    );
    expect(needsVerdict(list, clearedChains(list))).toHaveLength(3);
  });
});

describe("the cited clause", () => {
  it("is a string as served", () => {
    const c = citedClause(
      one(escalationRow("escalation-bar escalation-closed-list"))
    );
    expect(c).toEqual({
      text: "escalation-bar escalation-closed-list",
      key: "escalation-bar escalation-closed-list",
      doc: null,
      source: "reserving_clause",
    });
  });

  it("is doc, clause, item and version from an object; the key drops the version", () => {
    const c = citedClause(
      one(
        escalationRow({
          doc: "escalation-bar",
          clause: "escalation-closed-list",
          item: 2,
          version: 13,
        })
      )
    );
    expect(c.text).toBe("escalation-bar escalation-closed-list item 2 (v13)");
    expect(c.key).toBe("escalation-bar escalation-closed-list item 2");
    expect(c.doc).toBe("escalation-bar");
    expect(policyHref("escalation-bar")).toBe(
      "/admin/coord/prompt-documents?kind=policy&name=escalation-bar"
    );
  });

  it("leaves out an item and a version that are not set", () => {
    const c = citedClause(
      one(escalationRow({ doc: "git-operations", clause: "merge-authority" }))
    );
    expect(c.text).toBe("git-operations merge-authority");
  });

  it("falls back to the catalog hits when no clause is cited", () => {
    const c = citedClause(
      one(
        escalationRow(null, {
          catalog_hits: ["deny:gh-pr-merge", { clause: "push-delete-default" }],
        })
      )
    );
    expect(c.text).toBe("deny:gh-pr-merge, push-delete-default");
    expect(c.source).toBe("catalog_hits");
    expect(c.doc).toBeNull();
  });

  it("is read from the chain's newest escalate row, whatever came after it", () => {
    const e = escalationRow("escalation-bar escalation-closed-list");
    const later = recheckRow(e, { t4h: { verdict: "passed" } });
    const entry = one(e, later);
    expect(citedClause(entry).source).toBe("none");
    expect(escalationClause(entry).text).toBe(
      "escalation-bar escalation-closed-list"
    );
  });

  it("is 'no clause cited' with no citation and no hits", () => {
    const c = citedClause(one(escalationRow(undefined)));
    expect(c).toEqual({
      text: NO_CLAUSE_TEXT,
      key: null,
      doc: null,
      source: "none",
    });
    // An object that names nothing is no citation either.
    expect(citedClause(one(escalationRow({ doc: null }))).source).toBe("none");
  });
});

describe("escalation verdicts, occurrences and the queue", () => {
  const cite = (version: number) => ({
    doc: "escalation-bar",
    clause: "escalation-closed-list",
    item: 2,
    version,
  });

  it("counts escalations currently labelled A per clause, across clause versions", () => {
    const a1 = escalationRow(cite(12));
    const a2 = escalationRow(cite(13));
    const b = escalationRow(cite(13));
    const open = escalationRow(cite(13));
    const other = escalationRow("planning-and-scope finish-to-zero");
    const list = entries(
      [a1, labelRow(a1, "A")],
      [a2, labelRow(a2, "A")],
      [b, labelRow(b, "B")],
      [open],
      [other, labelRow(other, "A")]
    );
    const counts = clauseOccurrences(list);
    expect(counts.get("escalation-bar escalation-closed-list item 2")).toBe(2);
    expect(counts.get("planning-and-scope finish-to-zero")).toBe(1);
    expect(counts.size).toBe(2);
  });

  it("counts a legacy F as A through coord's mapping, and never a legacy D", () => {
    const f = escalationRow("c", { legacy_class: true, stop_class: "F" });
    const d = escalationRow("c", { legacy_class: true, stop_class: "D" });
    const counts = clauseOccurrences(
      entries([f, legacyLabelRow(f, "F")], [d, legacyLabelRow(d, "D")])
    );
    expect(counts.get("c")).toBe(1);
  });

  it("dates an escalation by its newest escalate row, not by a later re-judgment", () => {
    const e = escalationRow("c", { observed_at: "2026-11-27T10:00:00Z" });
    const nudge = rejudgmentRow(e, {
      stop_class: "A",
      verb: "nudge",
      observed_at: "2026-11-27T12:00:00Z",
    });
    const entry = one(e, nudge);
    expect(entry.observed_at).toBe("2026-11-27T12:00:00Z");
    expect(escalatedAt(entry)).toBe("2026-11-27T10:00:00Z");
    // coord served no time on the escalate row: unknown, not the newest row's.
    expect(
      escalatedAt(one(escalationRow("c", { observed_at: null }), nudge))
    ).toBeNull();
    expect(escalatedAt(one(wireRow()))).toBeNull();
  });

  it("is an escalation when any row escalated", () => {
    const e = escalationRow("c");
    expect(isEscalation(one(e))).toBe(true);
    expect(
      isEscalation(one(e, rejudgmentRow(e, { stop_class: "A", verb: "nudge" })))
    ).toBe(true);
    expect(isEscalation(one(wireRow()))).toBe(false);
  });

  it("reads the verdict from a labelled row at or after the newest escalation", () => {
    const e = escalationRow(cite(13));
    expect(escalationVerdict(one(e))).toBeNull();
    expect(escalationVerdict(one(e, labelRow(e, "B")))).toEqual({
      letter: "B",
      mapped: "B",
      kind: "class",
      source: "operator_page",
    });
    // A legacy letter keeps its letter and reads through coord's mapping.
    const legacy = escalationRow("c", { legacy_class: true, stop_class: "C" });
    expect(
      escalationVerdict(one(legacy, legacyLabelRow(legacy, "C")))
    ).toMatchObject({ letter: "C", mapped: "B" });
    expect(
      escalationVerdict(one(legacy, legacyLabelRow(legacy, "D")))
    ).toMatchObject({ letter: "D", mapped: null });
  });

  it("does not read a label that graded an earlier judgment", () => {
    const nudge = wireRow({ stop_class: "A", verb: "nudge", executed: null });
    const labelled = labelRow(nudge, "A");
    // The escalation changes the class, so it inherits no label.
    const escalated = rejudgmentRow(labelled, {
      stop_class: "B",
      verb: "escalate",
    });
    expect(escalationVerdict(one(nudge, labelled, escalated))).toBeNull();
  });

  it("skips a bare false finish, which names no class, and reads one that names A", () => {
    const e = escalationRow("c");
    const finish = rejudgmentRow(e, {
      stop_class: "E",
      verb: "finish+close",
      executed: true,
    });
    const bare = falseFinishRow(finish);
    expect(escalationVerdict(one(e, finish, bare))).toBeNull();
    expect(
      escalationVerdict(
        one(e, finish, bare, falseFinishRow(bare, undefined, {}, "A"))
      )
    ).toMatchObject({ letter: "A", mapped: "A", kind: "false_finish" });
  });

  it("puts unlabelled escalations first, keeping coord's order inside each group", () => {
    const x = escalationRow("x");
    const y = escalationRow("y");
    const z = escalationRow("z");
    const list = entries([x, labelRow(x, "A")], [y], [z]);
    expect(escalationQueue(list).map((e) => e.intervention_id)).toEqual([
      y.intervention_id,
      z.intervention_id,
      x.intervention_id,
    ]);
  });
});

describe("the agreement headline", () => {
  function labelled(a: number, b: number, extra: WireRow[][] = []) {
    const chains: WireRow[][] = [];
    for (let i = 0; i < a; i++) {
      const e = escalationRow("c");
      chains.push([e, labelRow(e, "A")]);
    }
    for (let i = 0; i < b; i++) {
      const e = escalationRow("c");
      chains.push([e, labelRow(e, "B")]);
    }
    return entries(...chains, ...extra);
  }

  function legacy(letter: "C" | "D" | "F"): WireRow[] {
    const e = escalationRow("c", { legacy_class: true, stop_class: letter });
    return [e, legacyLabelRow(e, letter)];
  }

  it("reads `insufficient` at 19 labels, with n of 20, leaving an unmapped legacy D out", () => {
    const open = escalationRow("c");
    const h = agreementHeadline(labelled(5, 14, [[open], legacy("D")]), []);
    expect(h).toEqual({ kind: "insufficient", labelled: 19, unmapped: 1 });
    expect(agreementWords(h)).toEqual({
      value: "insufficient",
      counts: "19 of 20 labels; 1 legacy label with no mapping left out",
    });
  });

  it("is the share labelled A at 20 labels", () => {
    const h = agreementHeadline(labelled(5, 15), []);
    expect(h).toEqual({
      kind: "share",
      share: 0.25,
      couldHave: 5,
      labelled: 20,
      unmapped: 0,
    });
    expect(agreementWords(h)).toEqual({
      value: "25%",
      counts: "5 of 20 labelled",
    });
  });

  it("counts legacy C and F through coord's mapping, never their raw letters", () => {
    // 4 A + 14 B + a legacy C (B) + a legacy F (A) = 20 labelled, 5 of them A.
    const h = agreementHeadline(
      labelled(4, 14, [legacy("C"), legacy("F")]),
      []
    );
    expect(h).toMatchObject({ kind: "share", couldHave: 5, labelled: 20 });
  });

  it("is UNKNOWN when the ledger was not read, or the read is incomplete, saying why", () => {
    expect(agreementHeadline(null, []).kind).toBe("unknown");
    const h = agreementHeadline(labelled(30, 0), ["the page cap was reached"]);
    expect(h.kind).toBe("unknown");
    expect(h.kind === "unknown" && h.why).toContain("the page cap was reached");
    expect(agreementWords(agreementHeadline(null, [])).value).toBe("UNKNOWN");
  });
});

describe("the false-finish headline", () => {
  it("is k of N over executed-finish chains, and counts a false_finish label of any shape", () => {
    const ff = wireRow();
    const ffA = wireRow();
    const right = wireRow();
    const open = wireRow();
    const notExecuted = wireRow({ executed: false });
    const h = falseFinishHeadline(
      entries(
        [ff, falseFinishRow(ff, "owed a PR")],
        [ffA, falseFinishRow(ffA, undefined, {}, "A")],
        [right, labelRow(right, "E")],
        [open],
        [notExecuted]
      ),
      []
    );
    // The three labelled chains were reviewed; the open one was not.
    expect(h).toEqual({
      kind: "count",
      falseFinishes: 2,
      reviewed: 3,
      executed: 4,
    });
  });

  it("keeps a re-judged finish in N, and counts a false finish labelled on it", () => {
    const finish = wireRow();
    const nudge = rejudgmentRow(finish, { stop_class: "A", verb: "nudge" });
    expect(falseFinishHeadline(entries([finish, nudge]), [])).toEqual({
      kind: "count",
      falseFinishes: 0,
      reviewed: 0,
      executed: 1,
    });
    expect(
      falseFinishHeadline(entries([finish, nudge, falseFinishRow(nudge)]), [])
    ).toEqual({ kind: "count", falseFinishes: 1, reviewed: 1, executed: 1 });
  });

  it("counts as reviewed what coord's audited count does: an audit object or a label of either kind, on any row of an executed finish", () => {
    const audited = wireRow();
    // Judged `leave` A and labelled A, then finished: the label predates the
    // finish and is no verdict on it, but someone looked at the chain.
    const leave = wireRow({
      verb: "leave",
      stop_class: "A",
      executed: null,
      evidence: {},
    });
    const labelled = labelRow(leave, "A");
    const finishedAfter = rejudgmentRow(labelled, {
      stop_class: "E",
      verb: "finish+close",
      executed: true,
      evidence: { executed: true },
    });
    const notExecuted = wireRow({ executed: false });
    const h = falseFinishHeadline(
      entries(
        [
          audited,
          successor(audited, { evidence: { audit: { verdict: "owed" } } }),
        ],
        [leave, labelled, finishedAfter],
        // A JSON null, a string or an array under `audit` is no audit.
        [wireRow({ evidence: { audit: null } })],
        [wireRow({ evidence: { audit: "x" } })],
        [wireRow({ evidence: { audit: [] } })],
        // A chain that executed no finish counts in no family.
        [notExecuted, labelRow(notExecuted, "E")]
      ),
      []
    );
    expect(h).toEqual({
      kind: "count",
      falseFinishes: 0,
      reviewed: 2,
      executed: 5,
    });
  });

  it("counts /overlord-audit's newest verdict, as coord's metric does", () => {
    const audited = wireRow();
    const auditedAsString = wireRow();
    const auditCleared = wireRow();
    const h = falseFinishHeadline(
      entries(
        [
          audited,
          successor(audited, { evidence: { audit: { false_finish: true } } }),
        ],
        [
          auditedAsString,
          successor(auditedAsString, {
            evidence: { audit: { false_finish: "true" } },
          }),
        ],
        [
          auditCleared,
          successor(auditCleared, {
            evidence: { audit: { false_finish: true } },
          }),
          successor(auditCleared, {
            evidence: { audit: { false_finish: false } },
          }),
        ]
      ),
      []
    );
    // Only the NEWEST audit row decides: the third chain's later audit cleared it.
    expect(h).toEqual({
      kind: "count",
      falseFinishes: 2,
      reviewed: 3,
      executed: 3,
    });
    expect(
      auditSaysFalseFinish(one(wireRow({ evidence: { audit: "x" } })))
    ).toBe(false);
  });

  it("is UNKNOWN for a failed or incomplete read, never 0", () => {
    expect(falseFinishHeadline(null, []).kind).toBe("unknown");
    expect(falseFinishHeadline([], ["a gap"]).kind).toBe("unknown");
    expect(falseFinishHeadline([], [])).toEqual({
      kind: "count",
      falseFinishes: 0,
      reviewed: 0,
      executed: 0,
    });
  });
});

describe("readChainSet", () => {
  /** Serve `pages` in order, recording each query. */
  function serve(pages: Record<string, unknown>[]) {
    const queries: OverlordInterventionsQuery[] = [];
    const read = async (q: OverlordInterventionsQuery) => {
      queries.push(q);
      return pages[queries.length - 1];
    };
    return { queries, read };
  }

  it("reads the whole ledger unfiltered, at 200 a page until coord says nothing is left, keeping each chain once", async () => {
    const a = wireEntry([wireRow()]);
    const b = wireEntry([wireRow()]);
    const c = wireEntry([wireRow()]);
    const { queries, read } = serve([
      wirePage([a, b], { total_matching: 3, truncated: true }),
      wirePage([b, c], { total_matching: 3, truncated: false }),
    ]);
    const set = await readChainSet(FULL_LEDGER_QUERY, read);
    expect(queries).toEqual([
      { limit: 200, offset: 0 },
      { limit: 200, offset: 2 },
    ]);
    expect(set.complete).toBe(true);
    expect(set.gaps).toEqual([]);
    expect(set.entries).toHaveLength(3);
  });

  it("stops after the page cap and calls the set incomplete", async () => {
    let calls = 0;
    const set = await readChainSet(FULL_LEDGER_QUERY, async () => {
      calls += 1;
      return wirePage([wireEntry([wireRow()])], {
        total_matching: 5000,
        truncated: true,
      });
    });
    expect(calls).toBe(SET_MAX_PAGES);
    expect(set.complete).toBe(false);
    expect(set.gaps).toEqual([
      "coord holds more chains than this page reads (it stops after 2000)",
    ]);
  });

  it("calls an empty page that says there is more incomplete, not done", async () => {
    const set = await readChainSet(FULL_LEDGER_QUERY, async () =>
      wirePage([], { total_matching: 4, truncated: true })
    );
    expect(set.complete).toBe(false);
    expect(set.gaps).toEqual([
      "coord said more chains remained but served an empty page",
    ]);
  });

  it("is incomplete when coord's count moved between the first page and the last", async () => {
    const { read } = serve([
      wirePage([wireEntry([wireRow()]), wireEntry([wireRow()])], {
        total_matching: 3,
        truncated: true,
      }),
      wirePage([wireEntry([wireRow()]), wireEntry([wireRow()])], {
        total_matching: 4,
        truncated: false,
      }),
    ]);
    const set = await readChainSet(FULL_LEDGER_QUERY, read);
    expect(set.complete).toBe(false);
    expect(set.gaps).toEqual([
      "coord's count moved while the pages were read (3 on the first page, 4 on the last)",
    ]);
  });

  it("is incomplete when the chains collected differ from coord's count", async () => {
    const a = wireEntry([wireRow()]);
    const b = wireEntry([wireRow()]);
    const c = wireEntry([wireRow()]);
    // A chain shifted across the page boundary and another was never served.
    const { read } = serve([
      wirePage([a, b], { total_matching: 4, truncated: true }),
      wirePage([b, c], { total_matching: 4, truncated: false }),
    ]);
    const set = await readChainSet(FULL_LEDGER_QUERY, read);
    expect(set.complete).toBe(false);
    expect(set.gaps).toEqual([
      "the read collected 3 chains where coord counts 4",
    ]);
  });

  it("is incomplete when a chain came back shorter than its history_len without being marked truncated", async () => {
    const short = { ...wireEntry([wireRow()]), history_len: 3 };
    const set = await readChainSet(FULL_LEDGER_QUERY, async () =>
      wirePage([short, wireEntry([wireRow()])])
    );
    expect(set.complete).toBe(false);
    expect(set.gaps).toEqual([
      "1 chain came back with fewer rows than coord counts in it, without being marked truncated, so some of its rows were not read",
    ]);
  });

  it("is incomplete while any chain has more rows than coord serves", async () => {
    const partial = { ...wireEntry([wireRow()]), history_truncated: true };
    const set = await readChainSet(FULL_LEDGER_QUERY, async () =>
      wirePage([partial, wireEntry([wireRow()])])
    );
    expect(set.complete).toBe(false);
    expect(set.gaps).toEqual([
      "1 chain has more rows than coord serves, so its oldest rows were not read",
    ]);
  });

  it("throws the malformed sentence on a page that is not coord's", async () => {
    await expect(
      readChainSet(FULL_LEDGER_QUERY, async () => ({ nope: true }))
    ).rejects.toThrow(MALFORMED_SENTENCE);
  });
});

describe("the ledger query", () => {
  it("sends only the filters set, with the page's limit and offset", () => {
    expect(ledgerQuery(DEFAULT_LEDGER_FILTERS, 0)).toEqual({
      limit: 50,
      offset: 0,
    });
    expect(
      ledgerQuery(
        {
          stopClass: "E",
          mode: "live",
          verb: "finish+close",
          unlabelledOnly: true,
        },
        100
      )
    ).toEqual({
      stop_class: "E",
      verb: "finish+close",
      mode: "live",
      unlabelled: true,
      limit: 50,
      offset: 100,
    });
  });
});

describe("the stop-short-rate document", () => {
  it("reads UNKNOWN for a manual: source and a null baseline, saying why", () => {
    const r = readStopShortDocument(STOP_SHORT_MANUAL_DOC);
    expect(r.metric).toBe("operator_touch_stop_short_rate");
    expect(r.sourceKind).toBe("manual");
    expect(r.baseline).toBeNull();
    expect(r.baselineAsOf).toBe("2026-09-27");
    expect(r.reason).toMatch(/^coord serves no computed value for it: /);
    expect(r.reason).toContain("manual:");
    expect(r.reason).toContain("baseline is null");
    expect(STOP_SHORT_HREF).toBe(
      "/admin/coord/prompt-documents?kind=success_metric&name=stop-short-rate"
    );
  });

  it("names the declared source and baseline when there are both, and still computes nothing", () => {
    const r = readStopShortDocument({ document: STOP_SHORT_NAMED_DOC });
    expect(r.sourceKind).toBe("named");
    expect(r.baseline).toBe("0.42");
    expect(r.reason).toContain("no current value");
  });

  it("is unreadable without a body or frontmatter", () => {
    expect(readStopShortDocument({}).sourceKind).toBe("unreadable");
    expect(readStopShortDocument({ body: "# no frontmatter" }).sourceKind).toBe(
      "unreadable"
    );
    expect(
      readStopShortDocument({ body: "---\n: [unclosed\n---\n" }).sourceKind
    ).toBe("unreadable");
  });
});

describe("label bodies and outcomes", () => {
  const SESSION = "5e551011-0000-4000-8000-000000000001";

  it("sends a false finish's note only when it says something, with the session hint", () => {
    const e = one(wireRow());
    const iid = e.intervention_id;
    expect(falseFinishBody(e, "   ")).toEqual({
      intervention_id: iid,
      session_id: SESSION,
      label_kind: "false_finish",
    });
    expect(falseFinishBody(e, "  the PR  ")).toEqual({
      intervention_id: iid,
      session_id: SESSION,
      label_kind: "false_finish",
      note: "the PR",
    });
    expect(falseFinishBody(e, "the PR", "B")).toEqual({
      intervention_id: iid,
      session_id: SESSION,
      label_kind: "false_finish",
      operator_label: "B",
      note: "the PR",
    });
    // Run inside the session it reopens: it names none (`/finish-session` acts
    // on the session it runs in, and refuses another's `--session`).
    expect(UNDO_COMMAND).toBe("/finish-session --undo");
  });

  it("sends claude_code_session_id as the hint when the chain has no session_id, never both", () => {
    const e = one(escalationRow("c", { session_id: null }));
    expect(classLabelBody(e, "B")).toEqual({
      intervention_id: e.intervention_id,
      claude_code_session_id: "c1a0de00-0000-4000-8000-000000000001",
      label_kind: "class",
      operator_label: "B",
    });
    const finish = one(wireRow({ session_id: null }));
    expect(labelBodyFor(finish, "A", "owed a PR")).toEqual({
      intervention_id: finish.intervention_id,
      claude_code_session_id: "c1a0de00-0000-4000-8000-000000000001",
      label_kind: "false_finish",
      operator_label: "A",
      note: "owed a PR",
    });
    // With both, only session_id goes.
    expect(classLabelBody(one(escalationRow("c")), "B")).not.toHaveProperty(
      "claude_code_session_id"
    );
  });

  it("leaves the session hint out when the chain carries neither id", () => {
    const e = one(wireRow({ session_id: null, claude_code_session_id: null }));
    expect(classLabelBody(e, "B")).toEqual({
      intervention_id: e.intervention_id,
      label_kind: "class",
      operator_label: "B",
    });
  });

  it("posts A and B on an executed E finish as false finishes, and E as a class", () => {
    const e = one(wireRow());
    const iid = e.intervention_id;
    expect(labelBodyFor(e, "A", " owed a PR ")).toEqual({
      intervention_id: iid,
      session_id: SESSION,
      label_kind: "false_finish",
      operator_label: "A",
      note: "owed a PR",
    });
    expect(labelBodyFor(e, "B", "")).toEqual({
      intervention_id: iid,
      session_id: SESSION,
      label_kind: "false_finish",
      operator_label: "B",
    });
    // "Finish was right" takes no note: coord accepts one only on a false finish.
    expect(labelBodyFor(e, "E", "typed anyway")).toEqual({
      intervention_id: iid,
      session_id: SESSION,
      label_kind: "class",
      operator_label: "E",
    });
    // A re-judged finish is still a finish.
    const finish = wireRow();
    const rejudged = one(
      finish,
      rejudgmentRow(finish, { stop_class: "A", verb: "nudge" })
    );
    expect(labelBodyFor(rejudged, "A", "").label_kind).toBe("false_finish");
  });

  it("posts every letter as a class on a chain with no executed E finish", () => {
    const esc = one(escalationRow("c"));
    expect(labelBodyFor(esc, "A", "ignored")).toEqual({
      intervention_id: esc.intervention_id,
      session_id: SESSION,
      label_kind: "class",
      operator_label: "A",
    });
    const legacyFinish = one(wireRow({ stop_class: "D", legacy_class: true }));
    expect(labelBodyFor(legacyFinish, "B", "").label_kind).toBe("class");
  });

  it("says the note was not stored, and why, when coord refused it", () => {
    const e = one(wireRow());
    const body = labelBodyFor(e, "A", "owed a PR");
    const refused = labelSucceeded("finishes", e, body, {
      id: "11111111-0000-4000-8000-000000000000",
      label_source: "operator_page",
      note_stored: false,
      note_refused: { error: "evidence_too_large", field: "evidence" },
    });
    expect(refused.state).toBe("recorded");
    expect(refused.sentence).toContain("Recorded a false finish (class A) on");
    expect(refused.sentence).not.toContain('with the note "owed a PR"');
    expect(refused.sentence).toContain(
      "but the note was not stored: coord refused it (evidence_too_large on evidence)"
    );
    const stored = labelSucceeded("finishes", e, body, {
      id: "11111111-0000-4000-8000-000000000000",
      note_stored: true,
    });
    expect(stored.sentence).toContain('with the note "owed a PR"');
    expect(stored.sentence).not.toContain("not stored");
    expect(stored.sentence).not.toContain("UNKNOWN");
  });

  it("says the note's fate is UNKNOWN when the answer does not say, never that it was stored", () => {
    const e = one(wireRow());
    const body = labelBodyFor(e, "A", "owed a PR");
    const silent = labelSucceeded("finishes", e, body, {
      id: "11111111-0000-4000-8000-000000000000",
    });
    expect(silent.state).toBe("recorded");
    expect(silent.sentence).not.toContain('with the note "owed a PR"');
    expect(silent.sentence).toContain(
      'whether the note "owed a PR" was stored is UNKNOWN (the answer did not say)'
    );
    // No note sent: nothing to say about one.
    const bare = labelSucceeded("finishes", e, labelBodyFor(e, "A", ""), {
      id: "11111111-0000-4000-8000-000000000000",
    });
    expect(bare.sentence).not.toContain("note");
  });

  const entry = () => one(wireRow());
  const body = { intervention_id: "x", label_kind: "false_finish" as const };
  const rejection = (status: number, detail: unknown) =>
    new Error(
      `POST /api/v1/admin/coord/overlord/labels failed: ${status} - ${JSON.stringify({ detail })}`
    );

  it("offers the undo command after a recorded false finish", () => {
    const e = entry();
    const out = labelSucceeded("finishes", e, body, {
      id: "11111111-0000-4000-8000-000000000000",
      label_source: "operator_page",
      claude_code_session_id: "c1a0de00-0000-4000-8000-0000000000ff",
    });
    expect(out.state).toBe("recorded");
    expect(out.sentence).toContain("label source operator_page");
    expect(out.undo).toEqual({
      claudeCodeSessionId: "c1a0de00-0000-4000-8000-0000000000ff",
    });
  });

  it("reads the proxy's write flags", () => {
    const e = entry();
    const mayHave = rejection(504, {
      error: "coord_timeout",
      message:
        "coord did not answer in time; the label MAY have been written; check the intervention's history before submitting again",
      write_may_have_landed: true,
    });
    expect(labelWriteState(mayHave)).toBe("unknown");
    const out = labelFailed("finishes", e, body, mayHave);
    expect(out.sentence).toContain("the label MAY have been written");
    expect(out.sentence).not.toContain("The label may have been written");
    expect(out.undo).toBeNull();

    const landed = rejection(502, {
      error: "coord_malformed_label_response",
      message:
        "coord recorded the label but its answer could not be read; do not submit it again",
      write_landed: true,
    });
    expect(labelWriteState(landed)).toBe("recorded");
    expect(labelFailed("finishes", e, body, landed).undo).not.toBeNull();

    // A recorded write says nothing about a note it did not carry.
    expect(labelFailed("finishes", e, body, landed).sentence).not.toContain(
      "note"
    );

    const unreachable = rejection(502, {
      error: "coord_unreachable",
      message: "coord could not be reached; no label was written",
    });
    expect(labelWriteState(unreachable)).toBe("refused");
    expect(labelWriteState(rejection(422, { error: "bad" }))).toBe("refused");
  });

  it("says what became of the note when coord recorded the label but its answer was unreadable", () => {
    const e = entry();
    const noted = { ...body, operator_label: "A" as const, note: "owed a PR" };
    const landed = (extra: Record<string, unknown>) =>
      rejection(502, {
        error: "coord_malformed_label_response",
        message:
          "coord recorded the label but its answer could not be read; do not submit it again",
        write_landed: true,
        ...extra,
      });
    expect(
      labelFailed("finishes", e, noted, landed({ note_stored: true })).sentence
    ).toContain('The note "owed a PR" was stored with it.');
    expect(
      labelFailed(
        "finishes",
        e,
        noted,
        landed({
          note_stored: false,
          note_refused: {
            error: "overlord_intervention_field_too_large",
            field: "evidence",
          },
        })
      ).sentence
    ).toContain(
      "The note was not stored: coord refused it (overlord_intervention_field_too_large on evidence)."
    );
    const silent = labelFailed("finishes", e, noted, landed({}));
    expect(silent.state).toBe("recorded");
    expect(silent.sentence).toContain(
      'Whether the note "owed a PR" was stored is UNKNOWN (the answer did not say).'
    );
    expect(silent.sentence).not.toContain("was stored with it");
  });

  it("leaves a write with no answer open, and says so", () => {
    const out = labelFailed(
      "ledger",
      entry(),
      body,
      new TypeError("Failed to fetch")
    );
    expect(out.state).toBe("unknown");
    expect(out.sentence).toContain("The label may have been written");
    // An intermediary's 502 page is not the proxy's answer either.
    expect(
      labelWriteState(
        new Error(
          "POST /api/v1/admin/coord/overlord/labels failed: 502 - <html>"
        )
      )
    ).toBe("unknown");
  });
});

describe("deriveLedgerHealth", () => {
  const read = { loaded: true, failed: false, failure: null };
  const base: LedgerHealthInput = {
    chains: read,
    ledger: read,
    stopShort: read,
    awaiting: 0,
    clearedFinishes: 0,
    executedFinishes: 4,
    escalationCount: 3,
    unlabelledEscalations: 0,
    chainGaps: [],
    ledgerTotal: 10,
  };

  it("is red while an executed finish awaits the operator", () => {
    const h = deriveLedgerHealth({ ...base, awaiting: 2 });
    expect(h.level).toBe("red");
    expect(h.headline).toBe("2 executed finishes await your verdict");
    expect(
      deriveLedgerHealth({ ...base, awaiting: 2, chainGaps: ["a gap"] })
        .headline
    ).toBe("at least 2 executed finishes await your verdict");
  });

  it("is amber, with dashes, when the ledger could not be read", () => {
    const h = deriveLedgerHealth({
      ...base,
      chains: {
        loaded: false,
        failed: true,
        failure: "coord did not answer",
      },
      awaiting: null,
      executedFinishes: null,
    });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("Finishes awaiting a verdict are unknown");
    expect(h.badges.find((b) => b.key === "awaiting")?.label).toBe(
      "awaiting a verdict –"
    );
  });

  it("is never green on a stale or incomplete read, or with another read failing", () => {
    expect(
      deriveLedgerHealth({
        ...base,
        chains: { loaded: true, failed: true, failure: "x" },
      }).level
    ).toBe("amber");
    const incomplete = deriveLedgerHealth({
      ...base,
      chainGaps: ["1 chain has more rows than coord serves"],
    });
    expect(incomplete.level).toBe("amber");
    expect(incomplete.detail).toContain(
      "1 chain has more rows than coord serves"
    );
    expect(incomplete.badges.find((b) => b.key === "finishes")?.label).toBe(
      "executed finishes ≥4"
    );
    expect(
      deriveLedgerHealth({
        ...base,
        stopShort: { loaded: false, failed: true, failure: "x" },
      }).level
    ).toBe("amber");
  });

  it("says a read that failed over its last good answer shows that answer stale, never a dash", () => {
    const stale = deriveLedgerHealth({
      ...base,
      ledger: { loaded: true, failed: true, failure: "coord timed out" },
    });
    expect(stale.level).toBe("amber");
    expect(stale.detail).toBe(
      "But the ledger page could not be refreshed (coord timed out), so it shows its last good read, marked stale."
    );
    const badge = stale.badges.find((b) => b.key === "ledger");
    expect(badge?.label).toBe("ledger 10, stale");
    expect(badge?.tone).toBe("waiting");
    // Never answered: no total to show, so a dash.
    const unread = deriveLedgerHealth({
      ...base,
      ledger: { loaded: false, failed: true, failure: "coord timed out" },
      ledgerTotal: null,
    });
    expect(unread.detail).toBe(
      "But the ledger page could not be read (coord timed out), so its total is a dash, not a zero."
    );
    expect(unread.badges.find((b) => b.key === "ledger")?.label).toBe(
      "ledger –"
    );
    expect(
      deriveLedgerHealth({
        ...base,
        stopShort: { loaded: true, failed: true, failure: "502" },
      }).detail
    ).toBe(
      "But the stop-short-rate document could not be refreshed (502), so it shows its last good read, marked stale."
    );
    expect(
      deriveLedgerHealth({
        ...base,
        stopShort: { loaded: false, failed: true, failure: "502" },
      }).detail
    ).toBe(
      "But the stop-short-rate document could not be read (502), so its state is UNKNOWN."
    );
  });

  it("says how many finishes a re-check cleared, never that every finish carries a verdict", () => {
    const none = deriveLedgerHealth(base);
    expect(none.level).toBe("green");
    expect(none.headline).toBe("No executed finish awaits a verdict");
    expect(none.detail).toBe("");
    const cleared = deriveLedgerHealth({ ...base, clearedFinishes: 2 });
    expect(cleared.level).toBe("green");
    expect(cleared.headline).toBe(
      "No executed finish awaits a verdict (2 cleared by a passed T+24 h re-check)"
    );
    expect(cleared.detail).toBe("");
    const withEscalations = deriveLedgerHealth({
      ...base,
      clearedFinishes: 1,
      unlabelledEscalations: 2,
    });
    expect(withEscalations.headline).toBe(
      "No executed finish awaits a verdict (1 cleared by a passed T+24 h re-check)"
    );
    expect(withEscalations.detail).toBe(
      "2 escalations in the queue below still carry no label."
    );
    for (const h of [none, cleared, withEscalations]) {
      expect(`${h.headline} ${h.detail}`).not.toContain("carries a verdict");
    }
  });

  it("is green when everything was read and nothing awaits a verdict", () => {
    const h = deriveLedgerHealth({ ...base, unlabelledEscalations: 2 });
    expect(h.level).toBe("green");
    expect(h.detail).toContain("2 escalations");
  });
});
