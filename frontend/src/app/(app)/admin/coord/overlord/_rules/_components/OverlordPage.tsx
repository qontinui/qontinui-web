"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useActiveTenantCoordAdmin } from "@/components/admin/coord/CoordAdminOnly";
import { PageWriteGuardProvider } from "../../../prompt-documents/_components/PageWriteGuard";
import { useRequiredPageWriteGuard } from "../../../prompt-documents/_hooks/usePageWriteGuardContext";
import {
  ACTIVITY_PAGE,
  LINK,
  RULES_PAGE,
  TRAINING_PAGE,
} from "../../_shared/links";
import type { OverlordPageName } from "../../_shared/useLastVisit";

/** Tells a member of the project why there is nothing to press that changes something. */
function MemberNote() {
  if (useActiveTenantCoordAdmin() !== false) return null;
  return (
    <p
      className="max-w-prose text-xs text-muted-foreground"
      data-testid="overlord-member-note"
    >
      You read this page as a member of the project. “You” on it means its
      administrators: only they can change something here.
    </p>
  );
}

const PAGES: [name: OverlordPageName, title: string, href: string][] = [
  ["activity", "Activity", ACTIVITY_PAGE],
  ["rules", "Rules", RULES_PAGE],
  ["training", "Training", TRAINING_PAGE],
];

/** The way to the other two pages, and the project that all three show. */
function PageLine({ page }: { page: OverlordPageName }) {
  const { pin, tenantContext } = useRequiredPageWriteGuard();
  const project = tenantContext?.tenants.find(({ id }) => id === pin?.tenant);
  return (
    <div className="flex items-baseline justify-between gap-4 text-xs text-muted-foreground">
      <nav aria-label="The overlord's pages" className="flex shrink-0 gap-3">
        {PAGES.map(([name, title, href]) =>
          name === page ? (
            <span
              key={name}
              aria-current="page"
              className="font-semibold text-foreground"
            >
              {title}
            </span>
          ) : (
            <Link key={name} href={href} className={LINK}>
              {title}
            </Link>
          )
        )}
      </nav>
      {project && (
        <p className="m-0 truncate" title={project.name}>
          {project.name}
        </p>
      )}
    </div>
  );
}

/** Starts anew with the project: what you wrote for one never reaches another. */
function OfOneProject({ children }: { children: ReactNode }) {
  const { pin } = useRequiredPageWriteGuard();
  return (
    <div key={pin?.tenant} className="space-y-4">
      {children}
    </div>
  );
}

/**
 * The frame of the overlord's pages. Everything in it belongs to one project; when
 * another tab switches to another one, nothing in it can be pressed any more, and
 * a notice above says why.
 */
export function OverlordPage({
  page,
  children,
}: {
  /** Which of the three pages this is; left out by a page that is none of them. */
  page?: OverlordPageName;
  children: ReactNode;
}) {
  return (
    <div className="@container/overlord space-y-4 p-3 sm:p-6">
      <MemberNote />
      <PageWriteGuardProvider label="The overlord">
        <OfOneProject>
          {page && <PageLine page={page} />}
          {children}
        </OfOneProject>
      </PageWriteGuardProvider>
    </div>
  );
}
