import { describe, expect, it } from "vitest";

import {
  FINISH_DAY,
  NEW_FINISH_DAY,
  NEW_TOTAL_COST,
  TOTAL_COST,
} from "../film/project";
import {
  PART_IDS,
  TARGETS,
  askedNow,
  changesOf,
  largerLeft,
  newNote,
  nextStatus,
  planOf,
  reduce,
  statusText,
  suggestionsLeft,
  type Action,
  type Note,
  type Status,
  type Target,
} from "./model";

const run = (...actions: Action[]) =>
  actions.reduce<readonly Note[]>(reduce, []);
const send = (
  target: Target,
  text = TARGETS[target].suggestions[0]?.text ?? ""
): Action => ({ type: "send", target, text });
/** Moves every note on until none moves by itself any more. */
function settled(notes: readonly Note[]): readonly Note[] {
  const moving = notes.find((note) => nextStatus(note));
  return moving
    ? settled(reduce(notes, { type: "advance", id: moving.id }))
    : notes;
}
const LARGER = TARGETS.project.suggestions
  .filter(({ larger }) => larger)
  .map(({ text }) => text);

describe("a note", () => {
  it("is recognised as a suggestion whatever its spacing, capitals and full stop", () => {
    const { text } = TARGETS.sources.suggestions[0] ?? { text: "" };
    expect(
      newNote(1, "sources", `  ${text.toUpperCase().replace(".", "")}  `)
        .suggestion?.text
    ).toBe(text);
    expect(newNote(1, "sources", `${text} Please.`).suggestion).toBeUndefined();
    // The same words about another part are not that suggestion.
    expect(newNote(1, "slides", text).suggestion).toBeUndefined();
  });

  it("goes from sent to done, one step at a time", () => {
    let notes = run(send("sources"));
    const seen: Status[] = [];
    for (
      let next = nextStatus(notes[0] as Note);
      next && seen.length < 9;
      next = nextStatus(notes[0] as Note)
    ) {
      expect(next.after).toBeGreaterThan(0);
      notes = reduce(notes, { type: "advance", id: 1 });
      seen.push(next.status);
      expect(notes[0]?.status).toBe(next.status);
    }
    expect(seen).toEqual(["planned", "building", "done"]);
  });

  it("stops at 'planned' for work the example has not reached", () => {
    const [note] = settled(run(send("reports")));
    expect(note?.status).toBe("planned");
    expect(statusText(note as Note)).toBe(
      "Planned next. The monthly report comes first."
    );
  });

  it("in the visitor's own words gets an honest answer, not a pretended result", () => {
    const [note] = settled(run(send("answer", "Make it sing.")));
    expect(note?.status).toBe("yours");
    expect(statusText(note as Note)).toMatch(
      /can only carry out the suggested changes.*On your own project, Qontinui would/
    );
    expect(changesOf([note as Note]).size).toBe(0);
  });

  it("about something large waits for an answer", () => {
    const [note] = settled(run(send("project", LARGER[0])));
    expect(note?.status).toBe("proposed");
    expect(nextStatus(note as Note)).toBeNull();
  });
});

describe("the list of notes", () => {
  it("numbers them in the order they were sent and ignores an empty one", () => {
    const notes = run(send("sources"), send("slides", "   "), send("answer"));
    expect(notes.map(({ id, target }) => [id, target])).toEqual([
      [1, "sources"],
      [2, "answer"],
    ]);
  });

  it("moves only the note it was asked to move", () => {
    const notes = reduce(run(send("sources"), send("answer")), {
      type: "advance",
      id: 2,
    });
    expect(notes.map(({ status }) => status)).toEqual(["sent", "planned"]);
  });

  it("takes a decision only on a note that waits for one", () => {
    const waiting = settled(run(send("sources"), send("project", LARGER[0])));
    expect(
      reduce(waiting, { type: "decide", id: 1, agree: true })[0]?.status
    ).toBe("done");
    expect(
      reduce(waiting, { type: "decide", id: 2, agree: true })[1]?.status
    ).toBe("agreed");
    expect(
      reduce(waiting, { type: "decide", id: 2, agree: false })[1]?.status
    ).toBe("declined");
  });

  it("is empty after starting over", () => {
    expect(run(send("sources"), send("answer"), { type: "reset" })).toEqual([]);
  });
});

describe("what the notes change", () => {
  it("on the screen: nothing before a note is done, and every finished one together", () => {
    const sent = run(send("sources"), send("answer"));
    expect(changesOf(sent).size).toBe(0);
    expect([...changesOf(settled(sent))].sort()).toEqual(["short", "years"]);
    // Planned work that is only an outline on the screen may show its plan.
    expect([...changesOf(settled(run(send("reports"))))]).toEqual(["report"]);
  });

  it("every part has at least one suggestion, and every suggestion does something", () => {
    for (const target of [...PART_IDS, "project"] as const) {
      expect(TARGETS[target].suggestions.length, target).toBeGreaterThan(0);
      for (const { text, change, larger, result } of TARGETS[target]
        .suggestions) {
        expect(change ?? larger, text).toBeTruthy();
        // What changes on the screen is easy to miss, and some visitors cannot see it: words say it too.
        if (change) expect(result, text).toMatch(/\.$/);
      }
    }
  });

  it("in the plan: nothing until a larger change is agreed", () => {
    const asked = settled(run(send("project", LARGER[0])));
    expect(planOf(asked, false)).toMatchObject({
      finish: FINISH_DAY,
      cost: TOTAL_COST,
      phases: [],
    });
    expect(planOf(asked, true)).toMatchObject({
      finish: NEW_FINISH_DAY,
      cost: NEW_TOTAL_COST,
    });
    const agreed = reduce(asked, { type: "decide", id: 1, agree: true });
    expect(planOf(agreed, false)).toMatchObject({
      finish: NEW_FINISH_DAY,
      cost: NEW_TOTAL_COST,
    });
    const declined = reduce(asked, { type: "decide", id: 1, agree: false });
    expect(planOf(declined, true)).toMatchObject({
      finish: FINISH_DAY,
      cost: TOTAL_COST,
      phases: [],
    });
  });

  it("two larger changes at once are asked about one after the other, each with its own figures", () => {
    const both = settled(
      run(send("project", LARGER[0]), send("project", LARGER[1]))
    );
    expect(both.map(({ status }) => status)).toEqual(["proposed", "proposed"]);
    expect(askedNow(both)?.id).toBe(1);
    expect(planOf(both, true).phases).toHaveLength(1);
    const first = reduce(both, { type: "decide", id: 1, agree: true });
    expect(askedNow(first)?.id).toBe(2);
    const second = TARGETS.project.suggestions.find(
      ({ text }) => text === LARGER[1]
    )?.larger;
    expect(planOf(first, true).cost).toBe(
      NEW_TOTAL_COST + (second?.cost ?? NaN)
    );
    expect(planOf(first, false).cost).toBe(NEW_TOTAL_COST);
  });
});

describe("the suggestions still offered", () => {
  it("leave out the ones already sent, whatever became of them", () => {
    const all = TARGETS.project.suggestions.map(({ text }) => text);
    expect(suggestionsLeft("project", [])).toEqual(all);
    const declined = reduce(settled(run(send("project", all[0]))), {
      type: "decide",
      id: 1,
      agree: false,
    });
    expect(suggestionsLeft("project", declined)).toEqual(all.slice(1));
    expect(suggestionsLeft("sources", settled(run(send("sources"))))).toEqual(
      []
    );
  });

  it("offer the next larger change until there is none", () => {
    expect(largerLeft(run(send("sources")))).toBe(LARGER[0]);
    expect(largerLeft(run(send("project", LARGER[0])))).toBe(LARGER[1]);
    expect(
      largerLeft(run(send("project", LARGER[0]), send("project", LARGER[1])))
    ).toBeUndefined();
  });
});
