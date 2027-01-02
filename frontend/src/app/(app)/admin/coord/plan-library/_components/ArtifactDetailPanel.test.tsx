/**
 * ArtifactDetailPanel — the four coord-link states, and the both-directions
 * provenance render.
 *
 * The coord block is where this page can most easily lie. "No linked work
 * unit", "coord doesn't have that work unit", "we couldn't reach coord" and
 * "the citation read did not happen" are four different facts, and three of
 * them are routinely rendered as an innocuous empty state by UIs that treat
 * absence as zero. Each gets its own assertion here — as does the same
 * distinction one level down, on a single PR row's merged state, where
 * `unknown` must not read as the fact "unmerged".
 *
 * ## What Phase 3 Wave 5 changed here, and what it did NOT
 *
 * The component was a `<Dialog>` and is now an expand-in-place
 * `<RecordDetail>` (plan
 * `2026-08-16-coord-console-ui-unification-pipeline-style.md`, R5). Nothing in
 * this file asserted dialog-ness — no `role="dialog"`, no focus trap, no
 * Escape, no `onOpenChange` — so every assertion survives. Two mechanical
 * edits: the `open` prop is gone (`artifactId === null` is now the closed
 * state, one flag instead of two that could disagree), and the tests still
 * render the component DIRECTLY rather than through `PlanLibraryList`.
 *
 * **That directness now matters more, not less.** In production the panel is
 * mounted under the expanded row, so switching artifacts UNMOUNTS it and the
 * `requestIdRef` guard cannot be exercised by a parent swap. The three
 * stale-resolution tests below drive `artifactId` with `rerender` on one
 * mounted instance, which is the only place that race is still reachable —
 * and it is still reachable for real, on the two paths that change
 * `artifactId` without unmounting: following a provenance edge from the pinned
 * panel, and the post-write refresh in `handleKind`. Deleting these because
 * "the list remounts anyway" would be trading a real guard for a vacuous
 * green.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  within,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { ArtifactDetailPanel } from "./ArtifactDetailPanel";
import { KIND_LABELS, SPEC_ARTIFACT_KINDS } from "../types";
import type { CandidateCoordLink, WorkArtifactDetail } from "../types";

const UNLINKED: CandidateCoordLink = {
  work_unit_slug: null,
  work_unit_state: "unlinked",
  work_unit_status: null,
  work_unit_title: null,
  linked_prs_state: "unlinked",
  linked_prs: [],
  unavailable_reason: null,
};

function detail(
  overrides: Partial<WorkArtifactDetail> = {}
): WorkArtifactDetail {
  return {
    id: "art-1",
    organization_id: null,
    created_by_user_id: null,
    kind: "plan",
    kind_locked: false,
    slug: "2026-08-10-a-plan",
    spec_ref: null,
    title: "A plan",
    status: "VETTED",
    content_sha256: "abcdef0123",
    source_path: "plans/a.md",
    source_repo: "qontinui-web",
    work_unit_slug: null,
    repos: [],
    intent_refs: [],
    authored_at: null,
    captured_by: "runner_scan",
    tenant_id: null,
    tenant_source: "unknown",
    current_version: 1,
    created_at: "2026-08-10T00:00:00Z",
    updated_at: "2026-08-10T00:00:00Z",
    body: "# body",
    versions: [],
    edges: [],
    coord: UNLINKED,
    status_currency: {
      state: "fed_in_step",
      as_of: "2026-08-10T00:00:00Z",
      ref_sha: "c0ffee",
      ref_age_secs: 5,
      detail: null,
    },
    ...overrides,
  };
}

function renderDialog(
  d: WorkArtifactDetail,
  { onOpenArtifact = vi.fn() } = {}
) {
  return render(
    <ArtifactDetailPanel
      artifactId={d.id}
      onClose={vi.fn()}
      fetchDetail={vi.fn().mockResolvedValue(d)}
      correctKind={vi.fn().mockResolvedValue(true)}
      onOpenArtifact={onOpenArtifact}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ArtifactDetailPanel — the coord link is four states, not two", () => {
  it("renders 'no linked work unit' as a normal state, not an error", async () => {
    renderDialog(detail());
    await waitFor(() =>
      expect(screen.getByTestId("coord-unlinked")).toBeInTheDocument()
    );
    expect(screen.queryByTestId("coord-unavailable")).not.toBeInTheDocument();
    expect(screen.getByTestId("coord-unlinked").textContent).toContain(
      "optional"
    );
  });

  it("renders a dangling slug as normal — the link has no foreign key", async () => {
    renderDialog(
      detail({
        work_unit_slug: "gone-unit",
        coord: {
          ...UNLINKED,
          work_unit_slug: "gone-unit",
          work_unit_state: "dangling",
          linked_prs_state: "unlinked",
        },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("coord-dangling")).toBeInTheDocument()
    );
    expect(screen.getByTestId("coord-dangling").textContent).toContain(
      "allowed to dangle"
    );
  });

  it("renders an unreachable coord as UNKNOWN, never as 'no work unit'", async () => {
    renderDialog(
      detail({
        work_unit_slug: "u1",
        coord: {
          ...UNLINKED,
          work_unit_slug: "u1",
          work_unit_state: "unavailable",
          linked_prs_state: "unavailable",
          unavailable_reason: "coord returned 502",
        },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("coord-unavailable")).toBeInTheDocument()
    );
    expect(screen.getByTestId("coord-unavailable").textContent).toContain(
      "unknown"
    );
  });

  it("renders 'PR citations unavailable' distinctly from 'no PRs'", async () => {
    // The work unit resolves, but the citation read did not happen — coord
    // refused the door, was unreachable, or answered that it could not read
    // the relation. An empty list would be a lie in every one of those cases.
    renderDialog(
      detail({
        work_unit_slug: "u1",
        coord: {
          work_unit_slug: "u1",
          work_unit_state: "linked",
          work_unit_status: "in_progress",
          work_unit_title: "The unit",
          linked_prs_state: "unavailable",
          linked_prs: [],
          unavailable_reason: "coord returned 404 for citations",
        },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("coord-prs-unavailable")).toBeInTheDocument()
    );
    expect(screen.queryByTestId("coord-prs-none")).not.toBeInTheDocument();
    expect(screen.getByTestId("coord-prs-unavailable").textContent).toContain(
      "not an empty list"
    );
  });

  it("renders a genuine empty citation list as such when coord ANSWERED", async () => {
    renderDialog(
      detail({
        work_unit_slug: "u1",
        coord: {
          work_unit_slug: "u1",
          work_unit_state: "linked",
          work_unit_status: "vetted",
          work_unit_title: "The unit",
          linked_prs_state: "available",
          linked_prs: [],
          unavailable_reason: null,
        },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("coord-prs-none")).toBeInTheDocument()
    );
    expect(
      screen.queryByTestId("coord-prs-unavailable")
    ).not.toBeInTheDocument();
  });

  it("lists the PR citations with their merged state", async () => {
    renderDialog(
      detail({
        work_unit_slug: "u1",
        coord: {
          work_unit_slug: "u1",
          work_unit_state: "linked",
          work_unit_status: "shipped",
          work_unit_title: "The unit",
          linked_prs_state: "available",
          linked_prs: [
            {
              repo: "qontinui-web",
              pr_number: 1425,
              state: "merged",
              merged: true,
              branch: "feat/x",
              cited_at: null,
              sources: [],
            },
          ],
          unavailable_reason: null,
        },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("coord-prs")).toBeInTheDocument()
    );
    expect(screen.getByTestId("coord-prs").textContent).toContain(
      "qontinui-web#1425"
    );
  });

  it("renders an UNKNOWN merged state distinctly from 'unmerged'", async () => {
    // The backend projects `merged: false` to `state: "unknown"` whenever
    // coord flagged `merged_degraded_reason` — its merged predicate is running
    // without the durable `merge_commit_sha` arm, so every PR it ff-landed
    // reads false. Coord ff-lands routinely, which is why that false must not
    // reach the operator as the fact "unmerged". Rendering the bare word in
    // the same outline chip "unmerged" uses puts the whole cost of that
    // distinction on the reader noticing one word.
    renderDialog(
      detail({
        work_unit_slug: "u1",
        coord: {
          work_unit_slug: "u1",
          work_unit_state: "linked",
          work_unit_status: "shipped",
          work_unit_title: "The unit",
          linked_prs_state: "available",
          linked_prs: [
            {
              repo: "qontinui-coord",
              pr_number: 1554,
              state: "unknown",
              merged: null,
              branch: null,
              cited_at: null,
              sources: [],
            },
            {
              repo: "qontinui-web",
              pr_number: 1021,
              state: "unmerged",
              merged: false,
              branch: null,
              cited_at: null,
              sources: [],
            },
          ],
          unavailable_reason: null,
        },
      })
    );

    await waitFor(() =>
      expect(screen.getByTestId("coord-pr-state-unknown")).toBeInTheDocument()
    );

    // The two states must not be one rendering. `unmerged` is an observation;
    // `unknown` is the absence of one.
    const unknown = screen.getByTestId("coord-pr-state-unknown");
    const unmerged = screen.getByTestId("coord-pr-state-unmerged");
    expect(unknown.className).not.toEqual(unmerged.className);
    expect(unknown.getAttribute("title")).toMatch(/degraded/i);
    expect(unmerged.getAttribute("title")).toBeNull();

    // …and the reason is on the page, not only in a hover the operator has to
    // discover.
    expect(screen.getByTestId("coord-pr-unknown-hint").textContent).toContain(
      'not "unmerged"'
    );
  });
});

describe("ArtifactDetailPanel — provenance renders BOTH directions", () => {
  it("shows an empty state per direction rather than hiding the half", async () => {
    renderDialog(
      detail({
        edges: [
          {
            id: "e1",
            from_id: "prompt-1",
            to_id: "art-1",
            relation: "authored_plan",
            note: null,
            created_by: "agent",
            created_at: "2026-08-10T00:00:00Z",
            direction: "incoming",
            peer_kind: "plan_authoring_prompt",
            peer_slug: "the-prompt",
            peer_title: "The prompt",
          },
        ],
      })
    );

    await waitFor(() =>
      expect(screen.getByTestId("edges-incoming")).toBeInTheDocument()
    );
    expect(screen.getByTestId("edges-incoming").textContent).toContain(
      "The prompt"
    );
    // The outgoing half is still rendered, saying it is empty — a direction
    // that silently disappears reads as "there is no such relationship".
    expect(screen.getByTestId("edges-outgoing").textContent).toContain(
      "Nothing recorded"
    );
  });
});

describe("ArtifactDetailPanel — a corrected edge says so", () => {
  const edge = {
    from_id: "art-1",
    to_id: "art-2",
    relation: "depends_on",
    note: null,
    created_by: "agent",
    created_at: "2026-08-10T00:00:00Z",
    direction: "outgoing" as const,
    peer_kind: "plan",
    peer_slug: "the-plan",
    peer_title: "The plan",
  };

  it("prints the latest reason and the claim it replaced", async () => {
    renderDialog(
      detail({
        edges: [
          { ...edge, id: "plain" },
          {
            ...edge,
            id: "fixed",
            source: "corrected",
            corrected_at: "2026-08-11T00:00:00Z",
            corrected_by: "operator@example.com",
            corrected_reason: "it was never a replacement",
            corrected_replaced: [
              {
                relation: "supersedes",
                to_id: null,
                note: "the earlier note",
                corrected_at: null,
                corrected_by: null,
                corrected_reason: null,
              },
              {
                relation: "depends_on",
                to_id: "art-9",
                note: null,
                corrected_at: "2026-08-10T12:00:00Z",
                corrected_by: "agent-7",
                corrected_reason: "wrong target",
              },
              {
                relation: "authored_plan",
                to_id: "art-2",
                note: null,
                corrected_at: null,
                corrected_by: null,
                corrected_reason: null,
              },
            ],
          },
        ],
      })
    );

    const correction = await screen.findByTestId("edge-correction-fixed");
    expect(correction).toHaveTextContent("by operator@example.com");
    expect(correction).toHaveTextContent("it was never a replacement");
    expect(correction).toHaveTextContent(
      "Before: supersedes → no artifact — the earlier note"
    );
    expect(correction).toHaveTextContent(
      new Date("2026-08-11T00:00:00Z").toLocaleString()
    );
    expect(correction).toHaveTextContent(
      "Before: depends_on → another artifact (itself a correction"
    );
    expect(correction).toHaveTextContent("by agent-7: wrong target)");
    expect(correction).toHaveTextContent(
      "Before: authored_plan → the same target"
    );
    expect(screen.queryByTestId("edge-correction-plain")).toBeNull();
  });

  it("links a replaced target, and names the open artifact", async () => {
    const onOpenArtifact = vi.fn();
    const claim = {
      relation: "depends_on",
      note: null,
      corrected_at: null,
      corrected_by: null,
      corrected_reason: null,
    };
    renderDialog(
      detail({
        edges: [
          {
            ...edge,
            id: "incoming",
            direction: "incoming",
            from_id: "art-2",
            to_id: "art-1",
            source: "corrected",
            corrected_replaced: [
              { ...claim, to_id: "art-1" },
              { ...claim, to_id: "art-9" },
            ],
          },
        ],
      }),
      { onOpenArtifact }
    );

    const correction = await screen.findByTestId("edge-correction-incoming");
    expect(correction).toHaveTextContent("Before: depends_on → this artifact");
    fireEvent.click(
      within(correction).getByRole("button", { name: "another artifact" })
    );
    expect(onOpenArtifact).toHaveBeenCalledWith("art-9");
  });

  it("an open follow-up says it has no artifact, not an empty link", async () => {
    renderDialog(
      detail({
        edges: [
          {
            ...edge,
            id: "open",
            to_id: null,
            relation: "spawned_followup",
            note: "surfaced work",
            peer_kind: null,
            peer_slug: null,
            peer_title: null,
          },
        ],
      })
    );

    const outgoing = await screen.findByTestId("edges-outgoing");
    expect(outgoing).toHaveTextContent("No artifact");
    expect(screen.queryByTestId("edge-peer-open")).toBeNull();
  });
});

describe("ArtifactDetailPanel — the kind lock is visible", () => {
  it("says a guessed kind is unlocked and a corrected one is locked", async () => {
    const { unmount } = renderDialog(detail({ kind_locked: false }));
    await waitFor(() =>
      expect(screen.getByTestId("artifact-kind-unlocked")).toBeInTheDocument()
    );
    unmount();

    renderDialog(detail({ kind_locked: true }));
    await waitFor(() =>
      expect(screen.getByTestId("artifact-kind-locked")).toBeInTheDocument()
    );
  });
});

describe("ArtifactDetailPanel — the status currency is shown with its evidence", () => {
  it("renders the served state and spells out detail, as-of and ref", async () => {
    renderDialog(
      detail({
        status_currency: {
          state: "fed_in_step",
          as_of: "2026-08-10T00:00:00Z",
          ref_sha: "c0ffeec0ffeec0ffee",
          ref_age_secs: 5,
          detail: "1 fresh reading(s) read a fresh ref",
        },
      })
    );
    const badge = await screen.findByTestId("artifact-detail-currency");
    expect(badge).toHaveAttribute("data-state", "fed_in_step");
    const evidence = screen.getByTestId("artifact-detail-currency-evidence");
    expect(evidence).toHaveTextContent("1 fresh reading(s) read a fresh ref");
    expect(evidence).toHaveTextContent("ref c0ffeec0ffee, ref age 5s");
  });

  it("keeps the served detail beside an unrecognised state, and reads the age in hours", async () => {
    renderDialog(
      detail({
        status_currency: {
          state: "fed_from_the_future",
          as_of: null,
          ref_sha: "c0ffee",
          ref_age_secs: 40000,
          detail: "a newer backend's reason",
        } as unknown as WorkArtifactDetail["status_currency"],
      })
    );
    const badge = await screen.findByTestId("artifact-detail-currency");
    expect(badge).toHaveAttribute("data-state", "unknown");
    const evidence = screen.getByTestId("artifact-detail-currency-evidence");
    expect(evidence).toHaveTextContent("fed_from_the_future");
    expect(evidence).toHaveTextContent("a newer backend's reason");
    expect(evidence).toHaveTextContent("ref age 11h");
  });

  it("renders an unserved currency as UNKNOWN and says it was not served", async () => {
    renderDialog(
      detail({
        status_currency:
          undefined as unknown as WorkArtifactDetail["status_currency"],
      })
    );
    const badge = await screen.findByTestId("artifact-detail-currency");
    expect(badge).toHaveAttribute("data-state", "unknown");
    const evidence = screen.getByTestId("artifact-detail-currency-evidence");
    expect(evidence).toHaveTextContent(
      "status currency not served by this backend"
    );
    expect(evidence).toHaveTextContent("as of unknown");
    expect(evidence).toHaveTextContent("no ref reading");
  });
});

describe("ArtifactDetailPanel — a failed fetch is not a loading state", () => {
  it("shows an error with a retry instead of an eternal skeleton", async () => {
    // `fetchDetail` returns null on failure, which leaves `detail` null and
    // `loading` false — a `loading || !detail` guard would spin forever and
    // describe a dead dialog as one that is still working.
    render(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-1"
        fetchDetail={vi.fn().mockResolvedValue(null)}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );

    await waitFor(() =>
      expect(screen.getByTestId("artifact-detail-error")).toBeInTheDocument()
    );
    expect(screen.getByTestId("artifact-detail-retry")).toBeInTheDocument();
  });

  it("recovers when the retry succeeds", async () => {
    const fetchDetail = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(detail());

    render(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-1"
        fetchDetail={fetchDetail}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );

    await waitFor(() =>
      expect(screen.getByTestId("artifact-detail-retry")).toBeInTheDocument()
    );
    fireEvent.click(screen.getByTestId("artifact-detail-retry"));

    await waitFor(() =>
      expect(screen.getByTestId("artifact-body")).toBeInTheDocument()
    );
    expect(
      screen.queryByTestId("artifact-detail-error")
    ).not.toBeInTheDocument();
  });
});

describe("ArtifactDetailPanel — a stale resolution must not paint", () => {
  it("keeps the newer artifact when an older fetch lands last", async () => {
    // Following a provenance edge switches `artifactId` while the first read
    // is still in flight. That read makes up to two 5s coord round-trips, so
    // out-of-order resolution is ordinary, not exotic. If the late one wins,
    // the dialog shows artifact A under artifact B's request — and the old
    // post-hoc guard then nulled it out, leaving a permanent skeleton.
    let resolveA: (v: WorkArtifactDetail) => void = () => {};
    const slowA = new Promise<WorkArtifactDetail>((r) => {
      resolveA = r;
    });
    const artifactB = detail({ id: "art-2", title: "The newer artifact" });

    const fetchDetail = vi
      .fn()
      .mockImplementationOnce(() => slowA)
      .mockResolvedValueOnce(artifactB);

    const { rerender } = render(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-1"
        fetchDetail={fetchDetail}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );

    // Follow the edge before A resolves.
    rerender(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-2"
        fetchDetail={fetchDetail}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText("The newer artifact")).toBeInTheDocument()
    );

    // NOW let the superseded request land.
    await act(async () => {
      resolveA(detail({ id: "art-1", title: "The stale artifact" }));
      await slowA;
    });

    expect(screen.getByText("The newer artifact")).toBeInTheDocument();
    expect(screen.queryByText("The stale artifact")).not.toBeInTheDocument();
    // And it must not have been nulled into a permanent skeleton either.
    expect(screen.getByTestId("artifact-body")).toBeInTheDocument();
    expect(
      screen.queryByTestId("artifact-detail-error")
    ).not.toBeInTheDocument();
  });

  it("does not paint a late FAILURE from A over a healthy B", async () => {
    // The second variant, and a genuinely distinct code path: `load` writes
    // `setFailed(full === null)`, so a superseded request that FAILED does not
    // merely overwrite the detail — it flips `failed` on and renders "could
    // not be loaded" over an artifact that is sitting there fetched and fine.
    // Guarding only the success branch would leave exactly this hole, which is
    // why it gets its own test rather than a second assertion above.
    let resolveA: (v: WorkArtifactDetail | null) => void = () => {};
    const slowA = new Promise<WorkArtifactDetail | null>((r) => {
      resolveA = r;
    });
    const artifactB = detail({ id: "art-2", title: "The healthy artifact" });

    const fetchDetail = vi
      .fn()
      .mockImplementationOnce(() => slowA)
      .mockResolvedValueOnce(artifactB);

    const { rerender } = render(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-1"
        fetchDetail={fetchDetail}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );

    rerender(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-2"
        fetchDetail={fetchDetail}
        correctKind={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText("The healthy artifact")).toBeInTheDocument()
    );

    // A resolves LAST, and resolves to a failure.
    await act(async () => {
      resolveA(null);
      await slowA;
    });

    expect(
      screen.queryByTestId("artifact-detail-error")
    ).not.toBeInTheDocument();
    expect(screen.getByText("The healthy artifact")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-body")).toBeInTheDocument();
  });
});

/** Open the kind dropdown and pick `label`. Radix needs real pointer events. */
async function correctKindTo(label: string) {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("artifact-kind-select"));
  await user.click(await screen.findByRole("option", { name: label }));
}

describe("ArtifactDetailPanel — the kind correction obeys the same guard", () => {
  it("does not let its refresh paint over an artifact opened since", async () => {
    // `handleKind` used to call `fetchDetail` RAW — no generation bump, no
    // generation check — so it drove straight past the guard `load` installs.
    // The refresh makes up to two 5s coord round-trips, which is ample time to
    // follow a provenance edge; the late refresh then repaints A over B. And
    // because `handleKind` keys off `detail.id`, the operator's NEXT
    // correction PATCHes A while the dialog reads B — locking the wrong row.
    let resolveRefresh: (v: WorkArtifactDetail | null) => void = () => {};
    const slowRefresh = new Promise<WorkArtifactDetail | null>((r) => {
      resolveRefresh = r;
    });

    const fetchDetail = vi
      .fn()
      // 1: the initial load of A.
      .mockResolvedValueOnce(detail({ id: "art-1", title: "Artifact A" }))
      // 2: the post-correction refresh of A — still in flight.
      .mockImplementationOnce(() => slowRefresh)
      // 3: B, opened by following an edge.
      .mockResolvedValueOnce(detail({ id: "art-2", title: "Artifact B" }));
    const correctKind = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-1"
        fetchDetail={fetchDetail}
        correctKind={correctKind}
        onOpenArtifact={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText("Artifact A")).toBeInTheDocument()
    );

    await correctKindTo(KIND_LABELS.handoff);
    await waitFor(() =>
      expect(correctKind).toHaveBeenCalledWith("art-1", "handoff")
    );
    // The refresh must actually be out before we navigate, or the race the
    // test is about never happens.
    await waitFor(() => expect(fetchDetail).toHaveBeenCalledTimes(2));

    rerender(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-2"
        fetchDetail={fetchDetail}
        correctKind={correctKind}
        onOpenArtifact={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText("Artifact B")).toBeInTheDocument()
    );

    // NOW let the superseded refresh land.
    await act(async () => {
      resolveRefresh(detail({ id: "art-1", title: "Artifact A" }));
      await slowRefresh;
    });

    expect(screen.getByText("Artifact B")).toBeInTheDocument();
    expect(screen.queryByText("Artifact A")).not.toBeInTheDocument();
    expect(screen.getByTestId("artifact-body")).toBeInTheDocument();
  });

  it("surfaces a refresh that failed after the write succeeded", async () => {
    // `if (refreshed) setDetail(refreshed)` swallowed a null. The success
    // toast ("Kind set to … and locked") then sat next to a Select still
    // showing the OLD kind — a screen that asserts both that the write landed
    // and that it did not, with nothing telling the operator which is true.
    const fetchDetail = vi
      .fn()
      .mockResolvedValueOnce(detail({ id: "art-1", title: "Artifact A" }))
      .mockResolvedValueOnce(null);
    const correctKind = vi.fn().mockResolvedValue(true);

    render(
      <ArtifactDetailPanel
        onClose={vi.fn()}
        artifactId="art-1"
        fetchDetail={fetchDetail}
        correctKind={correctKind}
        onOpenArtifact={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText("Artifact A")).toBeInTheDocument()
    );

    await correctKindTo(KIND_LABELS.handoff);

    await waitFor(() =>
      expect(screen.getByTestId("artifact-detail-error")).toBeInTheDocument()
    );
    expect(screen.getByTestId("artifact-detail-retry")).toBeInTheDocument();
    // The stale view is gone rather than lingering as an unlabelled lie.
    expect(
      screen.queryByTestId("artifact-kind-select")
    ).not.toBeInTheDocument();
  });
});

describe("ArtifactDetailPanel — the specification family boundary", () => {
  async function openKindOptions(): Promise<string[]> {
    const user = userEvent.setup();
    await user.click(screen.getByTestId("artifact-kind-select"));
    const options = await screen.findAllByRole("option");
    return options.map((o) => o.textContent ?? "");
  }

  it("offers a spec artifact only its own kind, and shows its stable ref", async () => {
    renderDialog(
      detail({
        kind: "requirement",
        kind_locked: true,
        spec_ref: "REQ-0042",
        status: "approved",
      })
    );
    await waitFor(() =>
      expect(screen.getByText(/REQ-0042 · /)).toBeInTheDocument()
    );
    expect(await openKindOptions()).toEqual([KIND_LABELS.requirement]);
  });

  it("never offers a non-spec artifact a spec kind", async () => {
    renderDialog(detail());
    await waitFor(() =>
      expect(screen.getByTestId("artifact-kind-select")).toBeInTheDocument()
    );
    const offered = await openKindOptions();
    expect(offered).toContain(KIND_LABELS.handoff);
    for (const kind of SPEC_ARTIFACT_KINDS) {
      expect(offered).not.toContain(KIND_LABELS[kind]);
    }
  });
});

describe("<ArtifactDetailPanel> tenant line", () => {
  it.each([
    [null, "unknown", "tenant unattributed"],
    ["t-1", "declared", "tenant t-1 (declared)"],
    ["t-1", "ambiguous", "tenant contested"],
    [undefined as unknown as null, "", "tenant unknown"],
  ])("renders %s / %s", async (tenant_id, tenant_source, expected) => {
    renderDialog(detail({ tenant_id, tenant_source }));
    expect(
      await screen.findByTestId("artifact-detail-tenant")
    ).toHaveTextContent(expected);
  });
});

describe("ArtifactDetailPanel — the head digest", () => {
  it("shows the artifact's own digest, not the oldest version's", async () => {
    renderDialog(
      detail({
        content_sha256: "headdigest222",
        current_version: 2,
        versions: [
          {
            id: "v-1",
            document_id: "art-1",
            version_number: 1,
            content_sha256: "olddigest111",
            change_description: null,
            created_by: null,
            created_at: "2026-08-10T00:00:00Z",
          },
          {
            id: "v-2",
            document_id: "art-1",
            version_number: 2,
            content_sha256: "headdigest222",
            change_description: null,
            created_by: null,
            created_at: "2026-08-11T00:00:00Z",
          },
        ],
      })
    );
    const raw = await screen.findByText(/head sha256:/);
    expect(raw.textContent).toContain("head sha256: headdigest222");
    expect(raw.textContent).not.toContain("olddigest111");
  });
});
