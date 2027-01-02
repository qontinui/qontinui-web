import { describe, expect, it } from "vitest";
import { besideAnswer, blockWords, copiedFromPlan } from "./blockReason";

const says = (raw: string) => blockWords(raw)?.says ?? null;

describe("blockWords", () => {
  it.each([
    [
      "HELD: repo_intake HOLD repo_backlog (runner 17.6d, coord 15.1d); resume gate 5ddc2b16-8c65 (session b9671f3e)",
      "Waits until runner and coord take new work again: their backlogs are too long.",
    ],
    [
      "HELD by the repo-intake cap (acme-coord HOLD 9.8d, acme-config HOLD 65.0d; session 4263da48, plan 2026-12-16-a); resume gates fbfa593c-db88 + 51b0fad9-6b6b",
      "Waits until acme-coord and acme-config take new work again.",
    ],
    [
      "HELD behind acme/acme-runner repo_intake (session 82f72d40, Phase 0 done); resume gate cb21ac7e-a8cb",
      "Waits until acme-runner takes new work again.",
    ],
    [
      "HELD at /implement-plan Step 0.47: acme-coord repo_intake HOLD repo_backlog 14.96d (max 3); recheck gate 71d50eac-333e",
      "Waits until acme-coord takes new work again: its backlog is too long.",
    ],
    [
      "HELD behind acme/widget#3908 (and #3909) (session 1539b649); resume gate 3919e851-ec6f",
      "Waits for pull requests widget #3908 and #3909.",
    ],
    [
      "HELD behind acme/widget#3622 (session 80dd791c); resume gate c1638942-31ac",
      "Waits for pull request widget #3622.",
    ],
    [
      "Held behind resume gate 3d4ce51a-7614: coord worktree allocation refused blocking=disk (free 154.6GB < reserve 200.6GB, building=0); Phases 1-3 not started.",
      "Waits for free disk space. There was 154.6 GB, and 200.6 GB must stay free.",
    ],
    [
      "HELD: build worktree allocation refused on disk (session cb5a9fb1); resume gate a81ca997-c786",
      "Waits for free disk space.",
    ],
    [
      "HELD behind disk budget (session 7b8fa567); resume gate 2a188658-1129",
      "Waits for free disk space.",
    ],
    [
      "HELD behind the worktree cap on device bcf4751a, active 98 of max 80 (session 3980f188); resume gate c44a71fd-773a",
      "Waits for room for another working copy on its computer: 98 were in use, 80 are allowed.",
    ],
    [
      "HELD behind live session 24c3a76f's unpushed plan-A fix (session 14045735); resume gate a358b721-95ae",
      "Waits for another session to push its change.",
    ],
    [
      "HELD behind acme/acme-coord lane auto-9 batch 1 (session 70effcf3); resume gate 22cda79f-fc41",
      "Waits behind another batch of changes in acme-coord.",
    ],
    [
      "derived: `shipped` withheld by verification_refuted — a standing verification refutation — demoted to `blocked`",
      "Not counted as shipped: a check found that its result does not hold.",
    ],
    [
      "Rust test run: heavy build slot busy",
      "Waits for a free build slot to run its tests.",
    ],
    [
      "PR #2031 landing on acme-coord main",
      "Waits until pull request #2031 is on main in acme-coord.",
    ],
    [
      "part 2 landing on acme-coord main",
      "Waits until part 2 is on main in acme-coord.",
    ],
  ])("%s", (raw, sentence) => {
    expect(says(raw)).toBe(sentence);
  });

  it("names the operator and the question only where the text does", () => {
    expect(
      blockWords(
        "HELD behind operator question 6bd95fa5 (session 09fae1f0): Phase 0 falsified the lever. Resume gate 8496996f-9d3c."
      )
    ).toMatchObject({
      says: "Noted as waiting for your answer to a question.",
      question: "6bd95fa5",
      ends: expect.stringContaining("take it up again"),
    });
    expect(
      blockWords(
        "HELD behind gate 31bf60d9 (operator_approval): a disk is full; session b12efd0c; operator question aed42b7b"
      )
    ).toEqual({
      says: "Noted as waiting for your approval.",
      question: "aed42b7b",
      ends: null,
    });
  });

  it("does not drop a second wait that names the operator", () => {
    expect(
      blockWords(
        "HELD: repo_intake HOLD repo_backlog (runner 17.6d); operator question aed42b7b"
      )
    ).toMatchObject({
      says: "Waits until runner takes new work again: its backlog is too long. It is also noted as waiting for your answer.",
      question: "aed42b7b",
    });
    expect(
      blockWords("Waiting on operator question aed42b7b-1111")
    ).toMatchObject({
      says: "Noted as waiting for your answer to a question.",
      question: "aed42b7b",
    });
    // What only the text can say is left to it.
    for (const raw of [
      "HELD behind acme/widget#12; operator must approve the migration",
      "HELD behind acme/widget#12; needs approval",
      "HELD behind disk budget (session 7b8fa567); an operator question is open",
      "HELD behind acme/widget#1; operator question aed42b7b closed",
      "HELD behind operator question 6bd95fa5; operator question aed42b7b",
      "HELD behind operator question 6bd95fa5; needs operator approval",
      "HELD behind operator question 6bd95fa5 and aed42b7b",
      "HELD behind acme/widget#12; gate 31bf60d9 (operator_approval)",
      "HELD: repo_intake HOLD repo_backlog (runner 17.6d; operator must approve the cutover)",
      "HELD behind operator approval, disk 5 GB free < 10 GB",
    ]) {
      expect(blockWords(raw)).toBeNull();
    }
  });

  it("drops only the answer from two waits", () => {
    expect(
      besideAnswer("Noted as waiting for your answer to a question.")
    ).toBeNull();
    expect(
      besideAnswer(
        "Waits for free disk space. It is also noted as waiting for your answer."
      )
    ).toBe("Waits for free disk space.");
  });

  it.each([
    "HELD behind Depends-On 2026-11-09 slice (D6; fn symlink_below absent), resume gate c6e35623-3821",
    "HELD behind acme/host-agent crates/host-collector (repo is still a scaffold); resume gate 49f94696-18c8",
    "Plan is VETTED and HELD per its own status stamp (acme-notes#1197)",
    "Phases 2-4 deliberately held behind trigger gate 92009421 (rows_total)",
    "STOPPED by the plan's pre-registered rule: no operator question 6bd95fa5",
    "HELD by the repo-intake cap (no figures here)",
    "HELD by the repo-intake cap (acme-coord unknown, acme-web HOLD 3.0d)",
    "HELD behind acme/widget repo_intake probe failure",
    "HELD behind acme/widget#12, #13",
    "HELD behind acme/widget#12, operator approval of the migration",
    "HELD behind acme/widget#12 (session 1539b649), acme/other#13",
    "HELD behind acme/widget#12 and acme/other#13",
    "HELD behind acme/widget#12 (and #13, #14)",
    "Waits for the build slot",
  ])("leaves a text it does not know alone: %s", (raw) => {
    expect(blockWords(raw)).toBeNull();
  });

  it("says what ends it only for a gate that stands", () => {
    const ends = (tail: string) =>
      blockWords(`HELD behind acme/widget#1; ${tail}`)?.ends ?? null;
    expect(ends("resume gate 3919e851-ec6f, sibling 856d622d")).toContain(
      "take it up again"
    );
    expect(ends("recheck gate 3919e851-ec6f")).toContain("look at it again");
    expect(ends("resume gate 3919e851 expired")).toBeNull();
    expect(ends("resume gate 3919e851 (expired)")).toBeNull();
    expect(ends("resume gate 3919e851, cancelled")).toBeNull();
    expect(ends("resume gate 3919e851 fired")).toBeNull();
    expect(ends("resume gate 3919e851 (denied)")).toBeNull();
    expect(ends("resume gate 3919e851 (timed out)")).toBeNull();
    expect(ends("resume gate 3919e851 (already spent)")).toBeNull();
    expect(ends("fired resume gate 3919e851")).toBeNull();
    expect(ends("no resume gate 3919e851")).toBeNull();
  });

  it("names no computer for a full disk", () => {
    expect(
      says("HELD: box-1 disk 2.8 GB free < 32.2 GB allocation floor")
    ).toBe(
      "Waits for free disk space. There was 2.8 GB, and it takes 32.2 GB."
    );
  });

  it("knows the scanner's own note", () => {
    expect(copiedFromPlan("plan file status edge: draft -> blocked")).toBe(
      true
    );
    expect(copiedFromPlan("draft -> blocked by the disk")).toBe(false);
  });
});
