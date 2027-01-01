"use client";

/**
 * /admin/coord/* — operator console shell.
 *
 * Plan `2026-05-19-coordinator-production-readiness.md` Phase 2 (Wave 2).
 *
 * Renders the CoordNav and routes the page body. It does NOT admin-gate:
 * any authenticated tenant member may VIEW these pages (see the note in the
 * component body) — pages gate their own mutations on `isCoordAdmin`. That
 * distinction is load-bearing for the connect-flow security reasoning in
 * `onboarding-status/page.tsx`, so do not restate it as "admin-gated".
 * Primary pages:
 *  - /admin/coord/pipeline
 *  - /admin/coord/trees
 *  - /admin/coord/plans (the plan CORPUS, reconciled three ways)
 *  - /admin/coord/devops (Dev Ops overview, incl. the Conditions panel)
 *  - /admin/coord/history
 *
 * The per-unit detail route is `/admin/coord/work-units/[slug]`: plan
 * `2026-09-20-the-operator-plans-page-reads-the-wrong-store` Phase 3 moved
 * coord's work-unit list — and its detail page with it — off `/plans`, which
 * now reads the plan library.
 *
 * Navigation between console pages is the app sidebar's Coord, Sessions and
 * Fleet sections (built from `components/admin/coord/coordNavModel.ts`).
 *
 * Every console page is under the presentation lens: `PresentationLens` (plan
 * `2026-10-23-console-presentation-spaces` D1, D2) gives the whole console
 * the tab's presentation mode and the tenant's redaction scope, and the
 * header's `PresentationModeToggle` flips it — or `?present=1` on any console
 * URL. The mode changes only what the pages RENDER (captions on, controls off,
 * redaction on); it is not an access decision, and the paragraph above about
 * who may view still holds. In presentation mode a page's body renders only
 * when the page is registered as presentation-ready (`PresentationPage`);
 * every other console page is withheld behind its caption, so a page nobody
 * converted cannot show its controls to an audience.
 */

import CoordNav from "@/components/admin/coord/CoordNav";
import RedMainBanner from "@/components/admin/coord/RedMainBanner";
import {
  PresentationLens,
  PresentationModeToggle,
  PresentationPage,
} from "@/components/presentation";

export default function CoordLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Any authenticated tenant member may VIEW the coordination pages. The
  // parent `(app)` AppAuthGate already redirects truly-unauthenticated
  // visitors to /login, so no per-section auth guard is needed here.
  // Mutation controls within each page gate on `isCoordAdmin` (read from
  // useAuth) so non-admin "Developer"-tier members see read-only views.
  return (
    <PresentationLens>
      <div
        data-testid="coord-layout"
        className="h-full flex flex-col bg-background overflow-hidden"
      >
        {/* One chrome row at every width: the page's name, the live badges,
            the presentation toggle. It stands over every page, so what does not
            fit gets shorter instead of wrapping to a second line. The row is a
            named query container: the sidebar takes 64 or 256px beside it, so
            only the row's own width says what fits.

            The title is the same on every visit and the sidebar's section says
            it too, so it is painted only on a very wide row and is always there
            for screen readers. Its exact text is asserted by role/name in e2e
            and page specs.

            While presenting, the toggle can carry a notice beside its words, so
            then the row may wrap: the way out of the mode is never cut off. */}
        <header className="@container/console-bar flex items-center gap-2 has-[[data-presentation-mode=on]]:flex-wrap has-[[data-presentation-mode=on]]:[&>nav]:basis-auto px-3 sm:px-6 py-1 border-b border-border bg-card shrink-0">
          <h1 className="text-sm font-semibold whitespace-nowrap @max-7xl/console-bar:sr-only">
            Coord operator console
          </h1>
          <CoordNav />
          <PresentationModeToggle className="ml-auto" />
        </header>

        {/* Red-main banner (plan 2026-07-06-coord-red-main-…, Phase 1
            D2): one persistent, non-dismissable row per repo whose main CI is
            red, driven solely by the coord `red_main:<repo>` alert rows, plus
            one per repo whose push-only DEPLOY is red (`deploy_red:<repo>`).
            A deploy row states coord's live `blocks_merging`: still counted
            toward main-red (naming which workflows), never worded as a land
            freeze; "this deploy failure does not block merges"; or no merge
            claim at all from an older coord. Mounted in the layout
            so it shows on EVERY coord console page. */}
        <RedMainBanner />

        <main className="flex-1 overflow-y-auto">
          <PresentationPage>{children}</PresentationPage>
        </main>
      </div>
    </PresentationLens>
  );
}
