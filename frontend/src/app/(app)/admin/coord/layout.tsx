"use client";

/**
 * /admin/coord/* — operator console shell.
 *
 * Plan `2026-05-19-coordinator-production-readiness.md` Phase 2 (Wave 2).
 *
 * Renders the CoordNav and routes the page body. It does NOT admin-gate:
 * any authenticated tenant member may VIEW these pages, and each page decides
 * who sees its write controls (see the note in the component body). That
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

import { Activity } from "lucide-react";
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
  // Write controls are each page's own to gate, with `CoordAdminOnly`: it asks
  // about the project on screen. Where a page does not (Prompt documents,
  // "Accept" on a policy gap), every member sees them and the backend refuses.
  return (
    <PresentationLens>
      <div
        data-testid="coord-layout"
        className="h-full flex flex-col bg-background overflow-hidden"
      >
        {/* One chrome row: title + the status row (crumb and live badges). The
            console's page links live in the app sidebar, and the project
            (tenant) selector moved there too. The h1 keeps its exact text:
            e2e + page specs assert it by role/name. The presentation toggle
            sits at the row's far end; while presenting it is the
            "Presentation mode" chip. */}
        <header className="flex items-center gap-2 flex-wrap px-3 sm:px-6 py-2 border-b border-border bg-card shrink-0">
          <Activity className="h-4 w-4 text-muted-foreground shrink-0" />
          <h1 className="text-sm font-semibold whitespace-nowrap">
            Coord operator console
          </h1>
          <div
            className="mx-1 sm:mx-2 h-5 w-px bg-border hidden sm:block"
            aria-hidden
          />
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
