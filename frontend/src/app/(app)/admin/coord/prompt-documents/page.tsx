"use client";

/**
 * /admin/coord/prompt-documents — tenant-scoped editor for every prompt-shaped
 * document coord serves the fleet (plan
 * `2026-07-17-session-autonomy-fabric.md`, Phase 9).
 *
 * One editor over all thirteen kinds, grouped into two bands (see
 * `PromptDocumentList`), replacing the kind-specific
 * `/admin/coord/policy-documents` page it supersedes. Coord seeds each
 * document, versions every edit, and serves it per tenant.
 *
 * **Behavior** — how a session must act: `session_briefing` (the text appended
 * to the system prompt of every session the runner hosts), `claude_settings`
 * (the fleet's Claude Code settings baseline a machine renders into its own
 * `.claude/settings.json`), `policy` (the canonical prose the agent Q&A
 * meta-answer composes in via `{{policy:<name>}}`), `response_prompt` (the
 * meta-answer template itself), `continuation_rules` (the Stop-hook umbrella
 * prompt), `agent_playbook` (e.g. the merge-shepherd playbook), and
 * `prompt_template` (the runner terminal `/prompt` library).
 *
 * **Intent** — what the tenant is building, for whom, and what "better" means
 * (plan `2026-08-21-project-intent-documents-and-the-selection-loop`):
 * `product_intent`, `initiative`, `success_metric`, `domain_spec`,
 * `audience_profile` and `decision_record`. The subject of these six is the
 * tenant's OWN product, not this platform.
 *
 * Reads are visible to any tenant member; edits + restore are re-checked as
 * tenant-admin by coord.
 *
 * The page also carries the **session compliance** surface (plan
 * `2026-07-30-session-compliance-report-enforcement.md` §B): the switch for the
 * check that holds closing sessions to the POLICY_COMPLIANCE report their
 * policy requires, the per-session verdicts, and the outstanding-work ledger.
 * It lives here — not behind its own nav entry — because what it enforces is
 * one of the documents listed above.
 *
 * Crawl-safety: a child of the `/admin/coord` layout, which gates the subtree on
 * `user?.is_superuser` and renders `null` otherwise — so the Spec-CI crawl (no
 * authenticated user) never mounts the body. Talks only to the always-registered
 * `httpClient` (no cloud-only extension slot), matching every sibling
 * admin/coord page.
 *
 * ## Console style (Phase 3 ride-along) — R9 only
 *
 * Plan `2026-08-16-coord-console-ui-unification-pipeline-style.md` classes this
 * route as a form/dialog surface, not a list, and says such routes "ride along
 * in whichever wave touches them, taking R9 + R3 only". No wave touched it, so
 * the ride-along is done here explicitly rather than left as a gap.
 *
 * - **R9** — the page `<h1>Prompt Documents</h1>` and its 5-size icon are gone
 *   (`coord/layout.tsx:41-53` already renders the console title and the nav
 *   crumb). The description STAYS: it is not a restatement of the title, it
 *   names which content this is and states the versioning contract an editor
 *   needs before their first edit. Body padding moves from `p-6` to the
 *   console's `p-3 sm:p-6`; `space-y-8` is deliberately KEPT rather than
 *   narrowed to `space-y-4`, because the two `border-t` sections below are
 *   separate governance controls and their separation is what stops them
 *   reading as one.
 * - **R3** — the page's attention surfaces are `PageWriteGuard`'s two
 *   notices, both RED and both outside its fieldset, each with a Reload:
 *   the cross-tab notice, which only the operator's Reload (or a switch back
 *   in the other tab) clears, and the project-list notice, shown when the
 *   layout's provider said its membership read failed and the page has no
 *   project to pin to, which only the operator's Reload clears. Both are R3's
 *   "the operator's move, now" (plan
 *   `2026-11-09-prompt-documents-cross-tab-write-guard` D5). Each is one
 *   callout with one state, not a kind→attention table, so there is nothing
 *   to enrol in `CONSOLE_PALETTES` (`components/console/consoleSurfaces.ts`,
 *   which `console/attention.test.ts` imports and audits). That registry
 *   holds the modules that export an attention table, typed as one or named
 *   `*ATTENTION*`, and `consoleSurfaces.test.ts` scans the console for them;
 *   this route exports none. The notices take the route's existing must-act
 *   red from `PromptDocumentClaims.tsx`, which is unregistered for the same
 *   reason. Their classes are not `AUTHOR_RED` or a drift of it, which that
 *   scan also checks.
 *
 * ## One cross-tab write guard for the whole page
 *
 * `PageWriteGuardProvider` takes the page's project and the guard against
 * another tab's project switch ONCE, for the list's rows and the five settings
 * sections alike (plan `2026-11-09-prompt-documents-cross-tab-write-guard`
 * D1): its notices, one fieldset around everything, and every section hook
 * refuses and pins beside its own send by reading the provider (D9). Nothing
 * is handed up from the list, and no section takes a guard as a prop.
 */

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { NotebookText } from "lucide-react";
import { KindAuthorshipTierControl } from "./_components/KindAuthorshipTierControl";
import {
  PageWriteGuardProvider,
  useRequiredPageWriteGuard,
} from "./_components/PageWriteGuard";
import {
  observedFromPublishAll,
  PolicyAutoPublishDialControl,
} from "./_components/PolicyAutoPublishDialControl";
import { OwnerPoliciesSection } from "./_components/OwnerPoliciesSection";
import { PolicyUpstreamDialControl } from "./_components/PolicyUpstreamDialControl";
import { PolicyWriteDialControl } from "./_components/PolicyWriteDialControl";
import { PromptDocumentList } from "./_components/PromptDocumentList";
import { usePublishAll, type PublishAllState } from "./_hooks/usePublishAll";
import { SessionComplianceSection } from "./_components/SessionComplianceSection";
import { parseDeepLink } from "./_lib/deepLink";

/**
 * The list, opened on `?kind=&name=` when the URL names a document (plan
 * `2026-10-06-overview-objectives-view` D2). Its own component because
 * `useSearchParams` must sit under a `<Suspense>` boundary in Next 15.
 */
function DeepLinkedList({
  publishAllState,
  documentsRefreshKey,
}: {
  publishAllState: PublishAllState;
  documentsRefreshKey: number;
}) {
  const params = useSearchParams();
  return (
    <PromptDocumentList
      publishAllState={publishAllState}
      documentsRefreshKey={documentsRefreshKey}
      deepLink={parseDeepLink(params)}
    />
  );
}

export default function PromptDocumentsPage() {
  return (
    <div className="p-3 sm:p-6" data-testid="prompt-documents-page">
      <PageWriteGuardProvider>
        <PromptDocumentsPageBody />
      </PageWriteGuardProvider>
    </div>
  );
}

/**
 * Everything on the page, under its one write guard. A component, not part of
 * `PromptDocumentsPage`, because a hook cannot read a provider its own
 * component renders: the status read below asks the provider which project to
 * send in.
 */
function PromptDocumentsPageBody() {
  // The page's send guard: `writeAllowed`, asked right before the dry run, the
  // armed run and a publish-mode PATCH are sent, and `resolvePin`, the
  // project the page's rows are pinned to, asked as each status read and
  // publish-all request is SENT. So one in flight when another tab switches
  // project — re-issued after a 429, replayed after a token refresh — cannot
  // land in, or answer from, that tab's project. Both keep one identity for
  // the page's lifetime, so the mount read below does not re-fire on them
  // (D9, D10).
  const guard = useRequiredPageWriteGuard();
  // ONE auto-publish status read for the whole page (plan
  // `2026-10-17-auto-publish-lands-via-coord-2290-adoption` Phase 4): the
  // list's badges and the dial's observed worker are two readings of the same
  // response, so they must not come from two fetches that can disagree. A
  // write to the D5 switch re-takes it, because the badges key on the switch.
  const publishAllState = usePublishAll(guard);
  // Copying the owner's policies replaces rows the list is showing.
  const [copies, setCopies] = useState(0);
  return (
    <div className="space-y-8">
      {/* R9 — no page <h1>: `coord/layout.tsx` already renders the console
          title and the nav crumb naming this route. The prose stays because it
          is not a restatement of the title — it names WHICH content this is and
          states the versioning contract an editor needs before their first
          edit. `space-y-8` is kept, not narrowed to `space-y-4`: the two
          `border-t` sections below are separate governance controls, and their
          separation is the thing that keeps them from reading as one. */}
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <NotebookText
          className="mt-0.5 size-4 shrink-0"
          aria-hidden
          data-testid="prompt-documents-icon"
        />
        <span>
          The prompt-shaped content coord serves your fleet, in two halves: how
          a session must act (session briefings, policy prose, response
          templates, continuation rules, agent playbooks, prompt templates, the
          Claude Code settings baseline) and what you are building (product
          intent, initiatives, success metrics, domain specs, audience profiles,
          decision records). Every edit is saved as a new version — prior
          wordings stay readable and restorable, and seeded documents can be
          reset to their shipped default.
        </span>
      </p>

      <OwnerPoliciesSection onCopied={() => setCopies((n) => n + 1)} />

      <Suspense
        fallback={
          <div className="py-10 text-center text-sm text-muted-foreground">
            Loading documents…
          </div>
        }
      >
        <DeepLinkedList
          publishAllState={publishAllState}
          documentsRefreshKey={copies}
        />
      </Suspense>

      {/*
        The tenant-wide autonomy dial sits with the per-document write-access
        control it composes with. Two controls governing one question — "what
        may an agent do to this policy?" — belong on one page; the per-document
        setting decides WHETHER, this decides HOW MUCH, and the answer is the
        more restrictive of the two. Coord's own refusal message sends operators
        to this page for the first, so the second must be here too.
      */}
      {/*
        The per-KIND authorship tier sits between the per-document control in
        the list above and the tenant-wide dial below, because that is where it
        sits in coord's resolution order: floor, then per-document, then
        per-kind, then coord's compile-time default. It is also the only one of
        the three that can be set for a document that does not exist yet, which
        is the case the per-document control structurally cannot reach.
      */}
      <div className="border-t border-border pt-8">
        <KindAuthorshipTierControl />
      </div>

      <div className="border-t border-border pt-8">
        <PolicyWriteDialControl />
      </div>

      {/*
        The upstream dial sits immediately after the policy-write dial because
        the two are one question asked from opposite ends: what may an agent
        INSIDE this tenant do to these documents, and what may the fleet
        OUTSIDE it do to them. Both govern the documents listed above, and an
        operator deciding how much autonomy to allow needs to see both answers
        without leaving the page.
      */}
      <div className="border-t border-border pt-8">
        <PolicyUpstreamDialControl />
      </div>

      {/*
        The automatic-publishing dial sits immediately after the upstream dial
        because it is that dial's outbound twin — what the fleet may do to this
        tenant's documents, then whether this tenant's documents may leave it on
        their own (plan `2026-09-19-policy-publish-all-and-auto-publish` D5).
        An operator deciding how much autonomy to allow needs all three answers
        on one page, and this is the only one whose failure mode is outward.
      */}
      <div className="border-t border-border pt-8">
        <PolicyAutoPublishDialControl
          onLevelChanged={() => void publishAllState.reload()}
          observed={observedFromPublishAll(publishAllState)}
        />
      </div>

      {/*
        Session compliance lives on this page rather than behind its own nav
        entry: the thing it enforces is one of the documents above, and the
        clause it names is edited a few inches away. Splitting the switch from
        the text it enforces is exactly how the two drift apart.
      */}
      <div className="border-t border-border pt-8">
        <SessionComplianceSection />
      </div>
    </div>
  );
}
