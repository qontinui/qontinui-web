import { describe, expect, it } from "vitest";
import { blockWords } from "@/app/(app)/admin/coord/work-units/blockReason";
import { blockedWords, isMachineNote } from "./blockedWords";
import { numberInName, phaseName, phasesNamedBy } from "./phaseLabels";
import { documentSays, statusKindOf } from "./statusWords";
import { NOW } from "./testData";
import {
  afterWhen,
  agoWords,
  askedWords,
  dayAndTimeWords,
  dayWords,
  DAY,
  durationWords,
  HOUR,
  listWords,
  msOf,
  onDayWords,
  reasonWords,
  repoName,
  closingWords,
  sessionName,
  shortened,
  sinceWords,
  spanWords,
  withoutMarks,
} from "./words";

describe("dates and spans", () => {
  const at = (...parts: [number, number, number, number, number]) =>
    new Date(...parts).getTime();

  it("names a day, with its year only when it is far away", () => {
    expect(dayWords(at(2027, 0, 29, 3, 7), NOW)).toBe("29 January");
    expect(dayWords(at(2026, 5, 29, 3, 7), NOW)).toBe("29 June 2026");
    expect(dayAndTimeWords(at(2027, 0, 29, 3, 7))).toBe(
      "29 January 2027, 03:07"
    );
  });

  it("says today, tomorrow and yesterday", () => {
    expect(onDayWords(at(2027, 0, 2, 3, 7), NOW)).toBe("today at 03:07");
    expect(onDayWords(at(2027, 0, 3, 3, 7), NOW)).toBe("tomorrow at 03:07");
    expect(onDayWords(at(2027, 0, 1, 18, 2), NOW)).toBe("yesterday at 18:02");
    expect(onDayWords(at(2027, 0, 29, 3, 7), NOW)).toBe("on 29 January");
    // The day on which the clocks change has 23 hours.
    for (const month of [2, 9])
      for (let day = 24; day <= 31; day++)
        expect(
          onDayWords(
            at(2027, month, day + 2, 0, 15),
            at(2027, month, day, 23, 30)
          )
        ).toMatch(/^on /);
  });

  it("says since when, and for how long once that is days ago", () => {
    expect(sinceWords(at(2027, 0, 2, 3, 7), NOW)).toBe("since 03:07");
    expect(sinceWords(at(2027, 0, 1, 18, 2), NOW)).toBe(
      "since yesterday at 18:02"
    );
    expect(sinceWords(NOW - 3 * DAY, NOW)).toBe("for 3 days");
  });

  it("counts one thing in the singular", () => {
    expect(spanWords(HOUR)).toBe("1 hour");
    expect(spanWords(5 * HOUR)).toBe("5 hours");
    expect(spanWords(DAY)).toBe("1 day");
    expect(spanWords(10)).toBe("1 minute");
  });

  it("never says that something happens in the future", () => {
    expect(agoWords(NOW + 5_000, NOW)).toBe("just now");
    expect(agoWords(NOW - 12 * 60_000, NOW)).toBe("12 minutes ago");
  });

  it("knows no time when there is none", () => {
    expect(msOf(null)).toBeNull();
    expect(msOf("soon")).toBeNull();
  });
});

describe("texts", () => {
  it("cuts a long text between words and shows that it was cut", () => {
    expect(shortened("one two three four", 13)).toBe("one two three…");
    expect(shortened("one two, three", 8)).toBe("one two…");
    expect(shortened("one two", 20)).toBe("one two");
  });

  it("shows the question when the text asks one early", () => {
    expect(
      askedWords(
        "May the old table be deleted? It has 4,000 rows and nobody reads it.",
        40
      )
    ).toBe("May the old table be deleted?");
  });

  it("takes the marks of a plan's text away", () => {
    expect(withoutMarks("**Read** `the` [list](https://example.test)")).toBe(
      "Read the list"
    );
  });

  it("takes the names of sessions and gates out of a reason", () => {
    expect(
      reasonWords(
        "Phase 2 waits for a decision (session 5e5cd665-a4c2-4bdb-923c-31c8118f00b6); gate 556a577e"
      )
    ).toBe("Phase 2 waits for a decision");
    // What follows the gate's name is the reason as well.
    expect(
      reasonWords(
        "HELD behind #12; resume gate 556a577e-c513-4bab-9891-b27e14808fda (pr_merged). The vendor signs on Friday."
      )
    ).toBe("HELD behind #12. The vendor signs on Friday.");
  });

  it.each([
    [
      "HELD until gate 556a577e-c513-4bab-9891-b27e14808fda clears, then Phase 2",
      "HELD until another wait clears, then Phase 2",
    ],
    [
      "It waits; recheck gate 556a577e is armed",
      "It waits; another wait is armed",
    ],
    [
      "HELD until resume gate 556a577e-c513-4bab-9891-b27e14808fda clears",
      "HELD until another wait clears",
    ],
    [
      "Waits for sibling gate 556a577e to clear",
      "Waits for another wait to clear",
    ],
    [
      "When #12 lands, gate 556a577e clears",
      "When #12 lands, another wait clears",
    ],
    ["Gate 556a577e must clear first", "Another wait must clear first"],
    ["Held behind the gate 556a577e", "Held behind another wait"],
    ["gates 556a577e and 6bd95fa5 hold it", "Other waits hold it"],
    ["Waits for a vendor; gate 556a577e (timer).", "Waits for a vendor."],
    [
      "Waits for 5e5cd665-a4c2-4bdb-923c-31c8118f00b6 to end",
      "Waits for … to end",
    ],
    ["Held behind trigger gate 556a577e", "Held behind another wait"],
    ["Waits (5e5cd665-a4c2-4bdb-923c-31c8118f00b6)", "Waits"],
  ])("leaves a whole sentence where a name stood in it: %s", (raw, words) => {
    expect(reasonWords(raw)).toBe(words);
  });

  it("says a time as exactly as somebody set it", () => {
    expect(durationWords(36 * HOUR)).toBe("1 day and 12 hours");
    expect(durationWords(3 * DAY)).toBe("3 days");
    expect(durationWords(90 * 60_000)).toBe("1 hour and 30 minutes");
  });

  it("shows no mark of the runner as a session's last sentence", () => {
    for (const mark of [
      "relayed_gate_outcome: pass",
      "swept-nothing-owed",
      "dismissed",
      " ",
      null,
    ])
      expect(closingWords(mark)).toBeNull();
    expect(closingWords("Dismissed the old lock.")).toBe(
      "Dismissed the old lock."
    );
  });

  it("joins a list, and goes on after when", () => {
    expect(listWords(["a"])).toBe("a");
    expect(listWords(["a", "b", "c"])).toBe("a, b and c");
    expect(afterWhen("A change arrives")).toBe("a change arrives");
    expect(afterWhen("#4760 lands")).toBe("#4760 lands");
    expect(afterWhen("You answer “Which?”")).toBe("you answer “Which?”");
    expect(afterWhen("Version v3 of X is published")).toBe(
      "version v3 of X is published"
    );
    expect(afterWhen("Youth has room")).toBe("Youth has room");
    expect(repoName("qontinui/qontinui-coord")).toBe("qontinui-coord");
  });
});

describe("a session's name", () => {
  const made = "gate-continuation:";
  it.each([
    ["one that it was given", "store the kinds", "store the kinds"],
    [
      "the label of the gate that started it",
      `${made}unit:7eb45548-c513-4bab-9891-b27e14808fda:Phase 34 (run 4): check`,
      "Session “Phase 34 (run 4): check”",
    ],
    [
      "the pull request that it was started for",
      `${made}claim:pr:qontinui/qontinui-coord#143`,
      "The session for #143 in qontinui-coord",
    ],
    [
      "no name, when it is a mark of coord that no rule knows",
      `${made}claim:lane:qontinui/qontinui-coord:auto-3`,
      null,
    ],
    ["no name, when it is an id", "7eb45548-c513-4bab-9891-b27e14808fda", null],
    ["none", null, null],
    ["an empty one", " ", null],
  ])("%s", (_name, raw, words) => {
    expect(sessionName(raw)).toBe(words);
  });
});

describe("a plan's status word", () => {
  it.each([
    ["shipped", "shipped"],
    ["done", "shipped"],
    ["landed", "shipped"],
    ["in-progress", "in_progress"],
    ["partial", "in_progress"],
    ["blocked", "blocked"],
    ["draft", "draft"],
    ["vetted", "vetted"],
    ["vetted_unattested", "vetted"],
    ["ready", "ready"],
    ["superseded", "replaced"],
    ["obsolete", "given_up"],
    ["", "none"],
    [null, "none"],
    ["napping", "unknown"],
  ])("%s means %s", (word, kind) => {
    expect(statusKindOf(word)).toBe(kind);
  });

  it.each([
    ["SHIPPED 2026-09-02", "finished"],
    ["CODE COMPLETE", null],
    ["complete", "finished"],
    ["SUPERSEDED 2026-11-02 by another", "replaced"],
    ["OBSOLETE", "given_up"],
    ["IN PROGRESS 2026-12-01", null],
    ["VETTED 2026-12-01, in progress", null],
    ["", null],
    [null, null],
  ])("a text that states %s says %s", (stamp, says) => {
    expect(documentSays(stamp)).toBe(says);
  });
});

describe("the phases a label is for", () => {
  it.each([
    ["Phase 3", ["3"]],
    ["Phase 4b cutover", ["4b"]],
    ["Phase B", ["B"]],
    ["Phase 10/12 worker reconciliation", ["10", "12"]],
    ["phases 10, 11 and 12", ["10", "11", "12"]],
    ["Phases 3-6", ["3", "4", "5", "6"]],
    ["Phase 6 start — after Phase 5", ["6"]],
    ["after Phase 5: start Phase 6", ["6"]],
    ["Phase 1 schema live -> start Phase 2", ["2"]],
    ["phase 3: phases 1 and 2 on main", ["3"]],
    ["Phase 6, part 1: compare the numbers", ["6"]],
    ["when Phase 2 has landed, Phase 3", ["3"]],
    ["waits for phase 2", ["2"]],
    // A time and a number of something are no phases.
    ["Phase 2, 24h soak", ["2"]],
    ["Phase 2 and 3d of quiet", ["2"]],
    ["Phase 2, 3 repositories", ["2"]],
    ["Phases 2-4 PRs, round 2", ["2", "3", "4"]],
    ["Phase 3c/3d", ["3c", "3d"]],
    ["vet→implement safety net", []],
    ["phase", []],
    [null, []],
  ])("%s", (label, phases) => {
    expect(phasesNamedBy(label)).toEqual(phases);
  });

  it("takes the number off a phase's name", () => {
    expect(phaseName("Phase 10 — the spec-ci ingester")).toBe(
      "The spec-ci ingester"
    );
    expect(phaseName("Phase 4b: `cutover`")).toBe("Cutover");
    expect(phaseName("Phase 7 — ")).toBe("");
    expect(phaseName("**Phase B**")).toBe("");
    expect(phaseName("Phase Cleanup")).toBe("Phase Cleanup");
    expect(phaseName("Phase 2: read-only first")).toBe("Read-only first");
  });

  it.each([
    "scripts/docker-container-reap.sh",
    "plumbing-push.sh: new .md puts",
    "time_elapsed{since_gate} on both",
    "captureTimeline {from, to}",
    "gates::evaluate",
    "qontinui-coord: one column",
    "ui-bridge: the client",
  ])("leaves %s as it is: its first word is a name", (name) => {
    expect(phaseName(`Phase 3 — \`${name}\``)).toBe(name);
    expect(numberInName("Phase 4b: cutover")).toBe("4b");
    expect(numberInName("The cutover")).toBeNull();
  });
});

describe("why a plan is blocked", () => {
  it("uses the words of the page Work Units for the shapes it knows", () => {
    expect(blockedWords("HELD behind qontinui/qontinui-coord#3901")).toBe(
      "Waits for pull request qontinui-coord #3901."
    );
  });

  it("shows any other note as a note, without the names of sessions", () => {
    expect(
      blockedWords(
        "The vendor must sign first (session 5e5cd665-a4c2-4bdb-923c-31c8118f00b6)"
      )
    ).toBe("Coord's note: “The vendor must sign first”");
  });

  it.each([
    [null],
    [""],
    ["plan file status edge: vetted -> blocked"],
    ["derived: phase evidence"],
    ["derived: the `shipped` predicate no longer holds (a phase)"],
  ])("says that none was recorded for %s", (note) => {
    expect(blockedWords(note)).toBe("No reason was recorded.");
  });

  it("keeps a program's note that the page Work Units has words for", () => {
    const note =
      "derived: `shipped` withheld by verification_refuted — the check found that it does not hold";
    expect(blockedWords(note)).toBe(blockWords(note)?.says);
    expect(blockedWords(note)).toContain("Not counted as shipped");
    expect(isMachineNote(note)).toBe(false);
  });

  it("takes the plan's own note before the change of its status", () => {
    expect(blockedWords("The vendor must sign first", "An older one")).toBe(
      "Coord's note: “The vendor must sign first”"
    );
    expect(
      blockedWords("plan file status edge: vetted -> blocked", "No licence")
    ).toBe("Coord's note: “No licence”");
  });
});
