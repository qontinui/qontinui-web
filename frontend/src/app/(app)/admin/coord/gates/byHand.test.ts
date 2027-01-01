import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approvalKindOf, parseApprovalKind } from "./approvals";
import { isByHandJob, jobLinks, jobReason } from "./byHand";

describe("isByHandJob", () => {
  // Shortened from approvals that waited on 2027-01-01.
  it.each([
    "Add https://qontinui.io/x to the GitHub App's Callback URLs (App settings).",
    "Onboarding is code-complete. Blocked on operator: confirm the Callback URL.",
    "Phase 6 needs two things only the operator can do: (1) turn on sync.",
    "gh pr create is refused. EITHER unblocks it: (a) Settings > Actions > General.",
    "/tmp: raise nr_inodes on tmp.mount. ROOT REQUIRED.",
    "Trusted publishing for two crates. Approve once all of this is done.",
    "Provision a credential. Steps: (1) create the secret. (2) Approve this gate.",
    "Has Google Play approved the key reset? Approve once Play Console shows it.",
    "No device can claim a job. RECOMMENDATION: start the runner, then approve this gate.",
    "Send one real proposal yourself (agents must not send test proposals).",
  ])("is a job: %s", (text) => expect(isByHandJob(text)).toBe(true));

  it.each([
    "Approve making the kit PUBLIC (irreversible)? needs the operator",
    "Decision: adopt the new sizing. It needs root on each box. Approve when done.",
    "May one read-only count run on monster? Run this once, then approve this gate.",
    "Make the check required in the ruleset? Approve once you have added it in Settings → Rules.",
    "Restore label ci to nawa-runner-1/2?",
    "Stop the two idle runners? RECOMMEND APPROVE.",
    "Production action. Approve an agent (or do it yourself) to install it. Attest when done.",
    "Attach an explicit Deny. RECOMMENDATION: approve when the census reads zero.",
    "Delete the old table (irreversible). Only the operator can approve this.",
    "Deploy is ready. Roll it to production? Approve once you have read the diff.",
    "Run the destructive migration on production. RECOMMENDATION: approve.",
    "Move coord to the larger instance class. Approve or reject.",
    "Grant agents write access to prod. RECOMMENDATION: approve.",
    "Set the budget to $500. Recommended: approve.",
    "Run the migration. RECOMMENDATION — approve.",
    "Drop the table. Recommended: approve once the census is zero.",
    "Production deploy. Blocked on operator approval.",
    "Publish the crate. Needs the operator to decide.",
    "Verify the dashboard on-page once coord deploys the observer.",
    "Implement the plan now? It was held on your instruction.",
    "Business milestone: the revenue tier exists.",
    "",
  ])("stays a decision: %s", (text) => expect(isByHandJob(text)).toBe(false));

  it("leaves an approval with no question, and a branch question, where they were", () => {
    const kind = (prompt?: string) =>
      approvalKindOf({
        predicate: { kind: "operator_approval", prompt },
        continuation_spawn: null,
        continuation_will_dispatch: null,
        continuation_action: null,
      });
    expect(kind()).toBe("decision");
    expect(kind("Reap branch a/b:run/x? then approve")).toBe("branch-cleanup");
    expect(kind("Rotate the key, then approve.")).toBe("by-hand");
  });
});

describe("what a job's row says", () => {
  it("links the pages the text names, once, and no value, check or script address", () => {
    expect(
      jobLinks(
        "Open (https://qontinui.io/signup), /admin/coord/devops. and https://qontinui.io/signup; " +
          "base_url https://api.example.com/v1 http://127.0.0.1:9876/x dir/admin/coord/prs javascript:alert(1)"
      )
    ).toEqual([
      { href: "https://qontinui.io/signup", internal: false },
      { href: "/admin/coord/devops", internal: true },
    ]);
    expect(jobLinks("https://[ https://github.com@evil.example/x")).toEqual([]);
    expect(
      jobLinks(
        "**https://a.example/b** /admin/coord/prs?repo=a/b&q=x,y#top."
      ).map((l) => l.href)
    ).toEqual(["https://a.example/b", "/admin/coord/prs?repo=a/b&q=x,y#top"]);
  });

  it("reads hostile text in linear time", () => {
    const start = performance.now();
    for (const text of [
      "\n".repeat(100_000),
      `a. ${" ".repeat(100_000)}x`,
      `https://a.example/${".".repeat(100_000)}x`,
    ]) {
      jobLinks(text);
      jobReason(text);
      isByHandJob(text);
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("gives the text's own reason only when the collapsed row may hide it", () => {
    const long = `Do it. ${"Step. ".repeat(40)}`;
    expect(jobReason(`${long}Why: the token expired (v1.2). Approve.`)).toBe(
      "the token expired (v1.2)."
    );
    expect(jobReason(`${long}Until then nothing runs. More.`)).toBe(
      "Until then nothing runs."
    );
    expect(jobReason(`${long}Until then nothing runs.`, 380)).toBeNull();
    expect(jobReason("Do it. Unblocks the round-trip.")).toBeNull();
    expect(jobReason(`${long}WHY IT IS LOW PRIORITY NOW: no.`)).toBeNull();
  });
});

describe("the retired Action items page", () => {
  const frontend = join(__dirname, "../../../../../..");
  it("redirects to the group, with nothing left at the old path", async () => {
    const config = (
      await import(/* @vite-ignore */ join(frontend, "next.config.mjs"))
    ).default;
    const entry = (await config.redirects()).find(
      (r: { source: string }) => r.source === "/admin/coord/action-items"
    );
    expect(entry.permanent).toBe(true);
    const to = new URL(entry.destination, "http://x");
    expect(to.pathname).toBe("/admin/coord/gates");
    expect(parseApprovalKind(to.searchParams.get("kind"))).toBe("by-hand");
    expect(existsSync(join(__dirname, "../action-items"))).toBe(false);
  });
});
