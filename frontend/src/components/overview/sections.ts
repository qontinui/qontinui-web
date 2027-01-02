/**
 * The Project Overview section's pages — the ONE list both the app sidebar
 * (`navigation/sidebar/nav-items.ts`) and the overview's own sub-navigation
 * (`app/(app)/overview/_components/OverviewShell.tsx`) are built from, so the
 * two can never disagree about which pages exist or what they are called.
 *
 * The overview is written for business leaders overseeing a project (plan
 * `2026-09-19-project-overview-for-business-leaders`), so labels and
 * descriptions are plain language rather than the console's vocabulary.
 */

import {
  BookOpen,
  CalendarRange,
  ChartLine,
  FileText,
  LayoutDashboard,
  Presentation,
  ShieldAlert,
  Target,
  Users,
  Wallet,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/**
 * The name a section goes by outside this file: what the team stores when it
 * hides one from its customer (`hidden_sections`). Each is its section's `id`
 * without the `overview-` prefix.
 */
export type OverviewClientKey =
  | "summary"
  | "objectives"
  | "reports"
  | "timeline"
  | "costs"
  | "team"
  | "risks"
  | "diagrams"
  | "documents"
  | "wiki"
  | "slides";

export interface OverviewSection {
  /** Sidebar id and UI Bridge id suffix. */
  id: `overview-${OverviewClientKey}`;
  /** {@link id} without its prefix. */
  clientKey: OverviewClientKey;
  label: string;
  /** Below wherever the overview is mounted; `""` is the Summary, at its
   *  root. Build an address with {@link sectionHref}. */
  route: "" | `/${string}`;
  icon: LucideIcon;
  /** What the page answers, in the reader's words. */
  description: string;
  /**
   * False while the page is still a placeholder. The sub-navigation marks
   * such pages with an icon (a shape, not colour alone) so a reader is not
   * surprised by an empty screen.
   */
  available: boolean;
}

/** Where the console mounts the overview. A customer's workspace mounts the
 *  same pages elsewhere, so a page builds its links from its view's base path
 *  (`view-context.tsx`), never from this. */
export const OVERVIEW_ROOT = "/overview";

const ID_PREFIX = "overview-";

const SECTIONS: readonly Omit<OverviewSection, "clientKey">[] = [
  {
    id: "overview-summary",
    label: "Summary",
    route: "",
    icon: LayoutDashboard,
    description: "What this project is, who it is for, and where it stands",
    available: true,
  },
  {
    id: "overview-objectives",
    label: "Objectives",
    route: "/objectives",
    icon: Target,
    description:
      "What the project is aiming for, and how each measure is doing",
    available: true,
  },
  {
    id: "overview-reports",
    label: "Reports",
    route: "/reports",
    icon: ChartLine,
    description:
      "Progress reports for stakeholders, with a timeline of how things changed",
    available: true,
  },
  {
    id: "overview-timeline",
    label: "Timeline",
    route: "/timeline",
    icon: CalendarRange,
    description: "Phases, gates and milestones, planned against actual",
    available: true,
  },
  {
    id: "overview-costs",
    label: "Costs",
    route: "/financials",
    icon: Wallet,
    description: "What the project has cost, by month and category",
    available: true,
  },
  {
    id: "overview-team",
    label: "Team",
    route: "/team",
    icon: Users,
    description: "Roles, allocation by phase, and who is doing the work",
    available: true,
  },
  {
    id: "overview-risks",
    label: "Risks & Decisions",
    route: "/risks",
    icon: ShieldAlert,
    description: "What could go wrong, and which decisions are still open",
    available: false,
  },
  {
    id: "overview-diagrams",
    label: "Diagrams",
    route: "/diagrams",
    icon: Workflow,
    description: "How the pieces fit together, drawn for a non-engineer",
    available: false,
  },
  {
    id: "overview-documents",
    label: "Documents",
    route: "/documents",
    icon: FileText,
    description: "Briefs, plans, contracts and reports",
    available: true,
  },
  {
    id: "overview-wiki",
    label: "Wiki",
    route: "/wiki",
    icon: BookOpen,
    description: "The project's terms and topics, explained in plain language",
    available: true,
  },
  {
    id: "overview-slides",
    label: "Slides",
    route: "/slides",
    icon: Presentation,
    description: "Decks to present, built from the project's own material",
    available: false,
  },
];

export const OVERVIEW_SECTIONS: readonly OverviewSection[] = SECTIONS.map(
  (section) => ({
    ...section,
    clientKey: section.id.slice(ID_PREFIX.length) as OverviewClientKey,
  })
);

/** The keys of every section, in menu order. */
export const OVERVIEW_CLIENT_KEYS: readonly OverviewClientKey[] =
  OVERVIEW_SECTIONS.map((s) => s.clientKey);

/** The address of `path`, a path below the overview, where the overview is
 *  mounted at `basePath`. */
export function joinOverviewPath(basePath: string, path: string): string {
  return `${basePath}${path}`;
}

/** The address of a section where the overview is mounted at `basePath`. */
export function sectionHref(
  section: Pick<OverviewSection, "route">,
  basePath: string
): string {
  return joinOverviewPath(basePath, section.route);
}

/**
 * An address written as `/overview/...` — in a document's text or a report's
 * link, which are stored once and shown to every audience — moved to where the
 * overview is mounted for this reader. Any other address is returned as it is.
 */
export function rebaseOverviewHref(href: string, basePath: string): string {
  const written = /^\/overview(?=$|[/?#])/;
  return written.test(href) ? href.replace(written, () => basePath) : href;
}

/** The section an address belongs to. The Summary is the overview's root
 *  itself, so it never claims a page below it. */
export function findOverviewSection(
  pathname: string,
  basePath: string
): OverviewSection | undefined {
  return OVERVIEW_SECTIONS.find((section) => {
    const href = sectionHref(section, basePath);
    return (
      pathname === href ||
      (section.route !== "" && pathname.startsWith(`${href}/`))
    );
  });
}
