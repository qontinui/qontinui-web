"use client";

/**
 * "Held here, governed elsewhere" — the repositories the ACTIVE tenant holds
 * a `coord.tenant_repos` row for while another tenant (or no tenant) governs
 * them, with the hold's removal on each row.
 *
 * WHY THIS CARD EXISTS. The Connected Organizations card lists repos under
 * this tenant's OWN GitHub org logins, and the bindings card lists repos a
 * per-repo binding hands to it. A row this tenant holds on a repo of an org
 * bound to ANOTHER tenant — coord's `foreign_enrollment` — is on neither, so
 * the page's Un-enroll could not reach it. Measured 2026-12-21 by a read-only
 * production read (coord finding `89cc8859`): the qontinui tenant held owner
 * rows, profiles and the registry rows for four `portofino-pizzeria/*` repos
 * whose org is bound to the pizzeria tenant, and the operator could not remove
 * them from this page.
 *
 * SOURCE. coord's cross-tenant census, `cross_tenant_repos`, read through its
 * own door: web `GET /pr-merge/cross-tenant-repos` → coord
 * `GET /pr-merge/cross-tenant-repos` (the same rendering `/pr-merge/health`
 * and `coord_query_train_activity` embed,
 * `data::tenant_repos::cross_tenant_repos_fields`). It used to come off
 * `/pr-merge/health`, whose dozen other reads overran the proxy's 5 s timeout
 * on a loaded coord, so the card read UNKNOWN on 4 of 4 loads (2026-12-21,
 * coord finding `f4bd6ae6`). A
 * failed request is UNKNOWN with its status; coord answers
 * `cross_tenant_repos: null` + `cross_tenant_repos_error` when its read fails;
 * an absent field is UNKNOWN too — never "nothing held elsewhere" (served
 * policy `verification-and-evidence` `silent-empty-is-unknown`).
 *
 * THE ACTION is the existing un-enroll door (`unenrollRepo` → web DELETE
 * `/pr-merge/onboarding/repos/{repo}` → coord `pr_merge::unenroll::unenroll_repo`),
 * pinned to the active tenant by the consent dialog. It removes this
 * tenant's `tenant_repos` row and profile, and the repo's registry row when
 * that row is scoped to this tenant (or is a global row no other tenant
 * holds); the governing tenant's own rows are never touched. The confirm is a
 * `DestructiveButton`, so a synthetic click is refused: removing a hold is the
 * operator's own act.
 *
 * Status honesty (served policy `ux-priorities`
 * `a-status-signal-must-observe-the-state-it-names`): a row reads removed only
 * once a re-read of the census no longer lists this tenant's row for it. A
 * read-back that gives up says UNKNOWN.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Unlink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ReadOnlyNotice } from "@/components/admin/coord/CoordAdminOnly";
import {
  RecordDetail,
  RecordList,
  RecordRow,
  RefreshButton,
  RowTime,
  UNKNOWN_AMBER,
  absoluteTime,
} from "@/components/console";
import { useAuth } from "@/contexts/auth-context";
import { useTenant, type Tenant } from "@/contexts/tenant-context";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import { fetchCrossTenantRepos } from "@/lib/api/operations/prMerge";
import { unenrollRepo } from "@/lib/api/operations/prMergeOnboarding";
import { isActiveTenantCoordAdmin } from "@/lib/coord-admin";
import { readActiveTenantId } from "@/services/http-client";
import {
  StopGoverningDialog,
  UnenrollFailureText,
  unenrollFailureOf,
  type UnenrollFailure,
} from "./ConnectedOrgsUnenroll";

// ---------------------------------------------------------------------------
// Wire shape — coord's `CrossTenantRepo` (`data/tenant_repos.rs`)
// ---------------------------------------------------------------------------

/** One `coord.tenant_repos` row of a repo the census reports. */
export interface CrossTenantEnrollment {
  tenant_id: string;
  role: string;
  created_at: string;
  profile_source?: string | null;
  /** `owner` | `foreign_enrollment` | `unbound_owner` | `observer`. */
  classification: string;
}

/** A repo coord's cross-tenant census reports to the caller's tenant. */
export interface CrossTenantRepo {
  repo: string;
  /** The governing tenant; null = nobody governs it. */
  owning_tenant: string | null;
  /** `binding` | `org` | `unbound`. */
  governed_by: string;
  /** `cross_tenant` | `bound_elsewhere`. */
  classification: string;
  enrollments: CrossTenantEnrollment[];
}

/** A repo the active tenant holds while it does not govern it. */
export interface HeldElsewhereRow {
  repo: string;
  owningTenant: string | null;
  governedBy: string;
  role: string;
  classification: string;
  heldSince: string;
}

export type CensusRead =
  | { state: "loaded"; repos: CrossTenantRepo[] }
  | { state: "unknown"; reason: string };

/**
 * Read the census out of a census (or `/pr-merge/health`) body. Absent (a
 * coord predating the field) and `null` (coord's own failed read, with
 * `cross_tenant_repos_error`) are both UNKNOWN.
 */
export function readCensus(health: unknown): CensusRead {
  const body =
    health && typeof health === "object"
      ? (health as Record<string, unknown>)
      : {};
  const value = body.cross_tenant_repos;
  if (Array.isArray(value)) {
    return { state: "loaded", repos: value as CrossTenantRepo[] };
  }
  const err = body.cross_tenant_repos_error;
  if (value === null && typeof err === "string" && err.trim()) {
    return {
      state: "unknown",
      reason: `coord could not read its cross-tenant census: ${err}`,
    };
  }
  return {
    state: "unknown",
    reason:
      "coord answered without a cross-tenant census (a coord build that predates it)",
  };
}

/**
 * The repos `tenantId` holds a row for while it is not their governing
 * tenant — a foreign enrollment, an observer row, or an owner row on a repo
 * nobody governs. A repo whose governing tenant is `tenantId` is never listed:
 * the connected-orgs and bindings cards own those.
 */
export function heldElsewhere(
  repos: readonly CrossTenantRepo[],
  tenantId: string | null
): HeldElsewhereRow[] {
  if (!tenantId) return [];
  const out: HeldElsewhereRow[] = [];
  for (const r of repos) {
    if (r.owning_tenant === tenantId) continue;
    const mine = (r.enrollments ?? []).find((e) => e.tenant_id === tenantId);
    if (!mine) continue;
    out.push({
      repo: r.repo,
      owningTenant: r.owning_tenant,
      governedBy: r.governed_by,
      role: mine.role,
      classification: mine.classification,
      heldSince: mine.created_at,
    });
  }
  return out.sort((a, b) => a.repo.localeCompare(b.repo));
}

/** A tenant id as the operator knows it: its project name when listed. */
export function tenantWords(
  tenantId: string | null,
  tenants: readonly Pick<Tenant, "id" | "name">[]
): string {
  if (tenantId === null) return "no tenant";
  const t = tenants.find((x) => x.id === tenantId);
  return t ? t.name : `tenant ${tenantId}`;
}

function governedByWords(g: string): string {
  switch (g) {
    case "binding":
      return "through a per-repository binding";
    case "org":
      return "through its GitHub organization's binding";
    case "unbound":
      return "— its organization is bound to no tenant";
    default:
      return `(${g})`;
  }
}

/**
 * Whether a census read shows `tenantId` still holding `repo`: a row of its
 * own on the repo, whoever governs it now. Read off the enrollments rather
 * than {@link heldElsewhere}, so a governance move to `tenantId` during the
 * read-back is not mistaken for the hold being gone. A repo the census no
 * longer lists holds no anomalous row of `tenantId`'s (coord lists every repo
 * carrying a foreign, unbound or second-tenant row).
 */
export function stillHolds(
  repos: readonly CrossTenantRepo[],
  tenantId: string,
  repo: string
): boolean {
  const key = repo.toLowerCase();
  return repos.some(
    (r) =>
      r.repo.toLowerCase() === key &&
      (r.enrollments ?? []).some((e) => e.tenant_id === tenantId)
  );
}

// ---------------------------------------------------------------------------
// The removal's state
// ---------------------------------------------------------------------------

export type RemovalOutcome =
  | { kind: "sending"; repo: string }
  | { kind: "reading-back"; repo: string; failure: UnenrollFailure | null }
  | { kind: "done"; repo: string }
  | {
      kind: "unknown";
      repo: string;
      /** What the last re-read saw: this tenant's row still listed, the
       *  census unreadable, or the project selection moved. */
      seen: "listed" | "unread" | "tenant-moved";
      failure: UnenrollFailure | null;
    }
  | { kind: "refused"; repo: string; failure: UnenrollFailure };

/** Read-back budget: 3 s × 10 ≈ 30 s. Coord commits before it answers. */
export const READ_BACK_INTERVAL_MS = 3000;
export const READ_BACK_ATTEMPTS = 10;

function OutcomeLine({ outcome }: { outcome: RemovalOutcome }) {
  const stamp = {
    "data-testid": `held-elsewhere-outcome-${outcome.repo}`,
    "data-ui-bridge-id": "operations.held-elsewhere-outcome",
    "data-outcome": outcome.kind,
  };
  switch (outcome.kind) {
    case "sending":
      return (
        <p className="text-xs text-muted-foreground" role="status" {...stamp}>
          <Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden />
          Removing this project&apos;s hold on {outcome.repo}…
        </p>
      );
    case "reading-back":
      return (
        <p className="text-xs text-muted-foreground" role="status" {...stamp}>
          <Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden />
          {outcome.failure === null ? (
            `Coord accepted the removal of ${outcome.repo} — waiting for its census to stop listing this project's row…`
          ) : (
            <>
              The answer did not confirm the removal of {outcome.repo} (
              <UnenrollFailureText
                failure={outcome.failure}
                repo={outcome.repo}
              />
              ) — checking whether it was applied…
            </>
          )}
        </p>
      );
    case "done":
      return (
        <p className="text-xs text-muted-foreground" role="status" {...stamp}>
          This project no longer holds {outcome.repo}: coord&apos;s census no
          longer lists a row of this project&apos;s for it. The tenant that
          governs it is unaffected.
        </p>
      );
    case "unknown":
      return (
        <p
          className={`rounded-md border px-3 py-2 text-xs ${UNKNOWN_AMBER}`}
          role="alert"
          {...stamp}
        >
          Whether this project still holds {outcome.repo} is UNKNOWN:{" "}
          {outcome.seen === "listed"
            ? "after re-reading, coord's census still lists this project's row for it."
            : outcome.seen === "tenant-moved"
              ? "the project selected in this browser changed during the read-back, so the census read is no longer this project's."
              : "coord's census could not be re-read."}{" "}
          Refresh and check before trying again.
          {outcome.failure !== null && (
            <span className="block">
              <UnenrollFailureText
                failure={outcome.failure}
                repo={outcome.repo}
              />
            </span>
          )}
        </p>
      );
    case "refused":
      return (
        <p className="text-xs text-destructive" role="alert" {...stamp}>
          Coord did not remove this project&apos;s hold on {outcome.repo}:{" "}
          <UnenrollFailureText failure={outcome.failure} repo={outcome.repo} />
        </p>
      );
  }
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

export function HeldElsewhereRepos() {
  const { user } = useAuth();
  const { tenants, activeTenantId } = useTenant();
  const canAdmin = isActiveTenantCoordAdmin({ user, tenants, activeTenantId });

  const [read, setRead] = useState<{ state: "loading" } | CensusRead>({
    state: "loading",
  });
  const [measuredAt, setMeasuredAt] = useState<string | null>(null);
  const [dialogRow, setDialogRow] = useState<HeldElsewhereRow | null>(null);
  const [outcome, setOutcome] = useState<RemovalOutcome | null>(null);
  const readSeq = useRef(0);
  const busyRef = useRef(false);
  // Flipped by unmount and by a tenant switch, so a read-back in flight stops
  // instead of writing into a card that now shows another project.
  const epochRef = useRef(0);

  /** One census read; resolves to what it read (UNKNOWN on a failure). */
  const refetch = useCallback(async (): Promise<CensusRead> => {
    const seq = ++readSeq.current;
    let next: CensusRead;
    try {
      next = readCensus(await fetchCrossTenantRepos());
    } catch (err) {
      // `operationsErrorMessage` reduces a rejected body to status + one
      // sentence, so a gateway's HTML error page never lands in this line.
      next = {
        state: "unknown",
        reason: `the cross-tenant census read failed: ${operationsErrorMessage(err)}`,
      };
    }
    if (seq === readSeq.current) {
      setRead(next);
      setMeasuredAt(new Date().toISOString());
    }
    return next;
  }, []);

  useEffect(() => {
    if (!canAdmin) return;
    // A new project: drop the previous project's census and outcome first, so
    // they never render under this project's heading.
    const epoch = ++epochRef.current;
    setRead({ state: "loading" });
    setMeasuredAt(null);
    setOutcome(null);
    setDialogRow(null);
    void refetch();
    const epochs = epochRef;
    return () => {
      if (epochs.current === epoch) epochs.current++;
    };
  }, [canAdmin, activeTenantId, refetch]);

  const rows =
    read.state === "loaded" ? heldElsewhere(read.repos, activeTenantId) : [];

  const readBack = useCallback(
    async (
      repo: string,
      tenantId: string,
      failure: UnenrollFailure | null,
      epoch: number,
      observer: boolean
    ) => {
      let seen: "listed" | "unread" = "unread";
      for (let i = 0; i < READ_BACK_ATTEMPTS; i++) {
        if (i > 0) {
          await new Promise((r) => setTimeout(r, READ_BACK_INTERVAL_MS));
        }
        if (epochRef.current !== epoch) return;
        // The census is scoped to the browser's stored selection; once that
        // is no longer the project the removal was pinned to, no read here is
        // evidence about it.
        if ((readActiveTenantId() || null) !== tenantId) {
          setOutcome({ kind: "unknown", repo, seen: "tenant-moved", failure });
          return;
        }
        const census = await refetch();
        if (epochRef.current !== epoch) return;
        if (census.state !== "loaded") {
          seen = "unread";
          continue;
        }
        // Coord's census drops a lone observer row, so for an observer hold
        // whose removal was not answered with a 2xx, "not listed" does not
        // show the row gone.
        const listed = census.repos.some(
          (r) => r.repo.toLowerCase() === repo.toLowerCase()
        );
        if (!listed && observer && failure !== null) {
          seen = "unread";
          continue;
        }
        if (!stillHolds(census.repos, tenantId, repo)) {
          setOutcome({ kind: "done", repo });
          return;
        }
        seen = "listed";
      }
      setOutcome({ kind: "unknown", repo, seen, failure });
    },
    [refetch]
  );

  const confirm = useCallback(
    async (row: HeldElsewhereRow, reason: string, tenantId: string) => {
      if (busyRef.current) return;
      busyRef.current = true;
      const repo = row.repo;
      const epoch = epochRef.current;
      const observer = row.role === "observer";
      setDialogRow(null);
      setOutcome({ kind: "sending", repo });
      try {
        try {
          await unenrollRepo(repo, reason, tenantId);
        } catch (err) {
          const failure = unenrollFailureOf(err);
          if (failure.mayHaveLanded) {
            setOutcome({ kind: "reading-back", repo, failure });
            await readBack(repo, tenantId, failure, epoch, observer);
            return;
          }
          setOutcome({ kind: "refused", repo, failure });
          if (!failure.unpinned && epochRef.current === epoch) await refetch();
          return;
        }
        setOutcome({ kind: "reading-back", repo, failure: null });
        await readBack(repo, tenantId, null, epoch, observer);
      } finally {
        busyRef.current = false;
      }
    },
    [readBack, refetch]
  );

  const inFlight =
    outcome !== null &&
    (outcome.kind === "sending" || outcome.kind === "reading-back");

  return (
    <Card
      data-testid="held-elsewhere-repos"
      data-ui-bridge-id="operations.held-elsewhere-repos"
      data-read-state={canAdmin ? read.state : "admin-only"}
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Unlink className="h-4 w-4" />
          Held here, governed elsewhere
          {canAdmin && (
            <span
              className="ml-auto"
              data-ui-bridge-id="operations.held-elsewhere-refresh"
            >
              <RefreshButton
                onRefresh={refetch}
                label="Refresh held repositories"
                title="Re-reads coord's cross-tenant census for this tenant"
                data-testid="held-elsewhere-refresh"
              />
            </span>
          )}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Repositories this tenant holds an enrollment for while another tenant
          governs them (or none does). They are not under your connected
          organizations, so they are listed here, where you can remove this
          tenant&apos;s hold.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!canAdmin ? (
          <div
            data-testid="held-elsewhere-admin-only"
            data-ui-bridge-id="operations.held-elsewhere-admin-only"
          >
            <ReadOnlyNotice label="Administrator only — these holds are listed and removed by an administrator of the active tenant." />
          </div>
        ) : (
          <>
            {outcome && <OutcomeLine outcome={outcome} />}
            {read.state === "loading" && (
              <RecordList
                items={[]}
                itemKey={() => ""}
                renderRow={() => null}
                loaded={false}
              />
            )}
            {read.state === "unknown" && (
              <p
                className={`rounded-md border px-3 py-2 text-sm ${UNKNOWN_AMBER}`}
                role="alert"
                data-testid="held-elsewhere-unknown"
                data-ui-bridge-id="operations.held-elsewhere-unknown"
              >
                Held repositories UNKNOWN — {read.reason}.
              </p>
            )}
            {read.state === "loaded" && (
              <section
                data-testid="held-elsewhere-list"
                data-ui-bridge-id="operations.held-elsewhere-list"
              >
                <h3 className="text-sm font-medium flex items-center gap-2">
                  Held by this tenant
                  <Badge
                    variant="outline"
                    className="text-[10px]"
                    data-testid="held-elsewhere-count"
                    data-ui-bridge-id="operations.held-elsewhere-count"
                  >
                    {rows.length}
                  </Badge>
                </h3>
                <RecordList
                  items={rows}
                  itemKey={(r) => r.repo}
                  renderRow={(r, ctx) => {
                    const owner = tenantWords(r.owningTenant, tenants);
                    return (
                      <div
                        data-ui-bridge-id="operations.held-elsewhere-row"
                        data-classification={r.classification}
                      >
                        <RecordRow
                          identityIsName
                          identity={r.repo}
                          label={<span>governed by {owner}</span>}
                          time={<RowTime at={r.heldSince} verb="Held since" />}
                          expanded={ctx.expanded}
                          onToggle={ctx.onToggle}
                          data-testid={`held-elsewhere-row-${r.repo}`}
                        >
                          <RecordDetail
                            data-testid={`held-elsewhere-detail-${r.repo}`}
                            why={
                              <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
                                <dt className="text-muted-foreground">
                                  Governed by
                                </dt>
                                <dd>
                                  {owner} {governedByWords(r.governedBy)}
                                </dd>
                                <dt className="text-muted-foreground">
                                  This tenant&apos;s row
                                </dt>
                                <dd className="font-mono">
                                  {r.role} ({r.classification})
                                </dd>
                                <dt className="text-muted-foreground">
                                  Held since
                                </dt>
                                <dd>{absoluteTime(r.heldSince)}</dd>
                              </dl>
                            }
                            actions={
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={inFlight}
                                onClick={() => setDialogRow(r)}
                                data-testid={`held-elsewhere-stop-${r.repo}`}
                                data-ui-bridge-id="operations.held-elsewhere-stop"
                              >
                                Remove this tenant&apos;s hold
                              </Button>
                            }
                          />
                        </RecordRow>
                      </div>
                    );
                  }}
                  empty={
                    <p
                      className="text-xs text-muted-foreground"
                      data-testid="held-elsewhere-empty"
                      data-ui-bridge-id="operations.held-elsewhere-empty"
                    >
                      This tenant holds no repository another tenant governs
                      (measured {measuredAt ? absoluteTime(measuredAt) : "now"}
                      ).
                    </p>
                  }
                />
              </section>
            )}
          </>
        )}
      </CardContent>
      {dialogRow !== null && (
        <StopGoverningDialog
          key={dialogRow.repo}
          title={`Remove this project's hold on ${dialogRow.repo}?`}
          confirmLabel="Remove hold"
          repo={dialogRow.repo}
          onCancel={() => setDialogRow(null)}
          onConfirm={(_repo, reason, tenantId) =>
            void confirm(dialogRow, reason, tenantId)
          }
          description={
            <>
              <p className="break-words">
                This project stops holding the repository. The tenant that
                governs it keeps governing it: its pull requests, settings and
                enrollment are not touched.
              </p>
              <p className="mt-2 break-words">
                Coord records the removal, so the GitHub App and the enrollment
                paths do not put this project&apos;s row back.
              </p>
            </>
          }
          consequence={
            <p className="break-words">
              This project&apos;s merge settings for it are deleted, and so is a
              registry row scoped to this project (a shared registry row stays
              while another tenant holds the repository).{" "}
              {dialogRow.owningTenant !== null
                ? "If the governing tenant has the repository enrolled as its owner, coord registers it for that tenant at coord's next start or that tenant's next installation enrollment."
                : "No tenant governs this repository, so nothing registers it again."}
            </p>
          }
        />
      )}
    </Card>
  );
}
