"use client";

/**
 * The frame every overview page shares: the project's name, the section's
 * own sub-navigation, and a scrolling body.
 *
 * Whose project this is, where its pages are and how tall the frame is come
 * from the view (`components/overview/view-context.tsx`), so the same frame
 * serves the console, whose project is the one chosen in the sidebar's selector,
 * and a customer's workspace, whose project is the one in its address.
 */

import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import { Clock3 } from "lucide-react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/contexts/auth-context";
import { OverviewPermissionsProvider } from "@/components/overview/editing/permissions";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  OVERVIEW_SECTIONS,
  findOverviewSection,
  sectionHref,
} from "@/components/overview/sections";
import {
  requirePin,
  useOverviewView,
} from "@/components/overview/view-context";
import { cn } from "@/lib/utils";

export function OverviewShell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const pathname = usePathname();
  const view = useOverviewView();
  const pinnedTo = requirePin(view)?.tenant;

  // The sub-navigation scrolls sideways rather than wrapping, which on a
  // phone leaves sections off the right edge with nothing saying so. A fade
  // there is that signal — shown only while something IS cut off, so it never
  // dims the last tab on a screen wide enough to hold them all.
  // A callback ref, not `useRef` + a mount-only effect: the `<nav>` is below
  // the `if (!user) return null` guard, so on any first render without a user
  // a mount-only effect would read `null`, return, and never run again —
  // leaving the fade dead for the component's whole life.
  const [subnav, setSubnav] = useState<HTMLElement | null>(null);
  const [subnavHasMore, setSubnavHasMore] = useState(false);

  useEffect(() => {
    const nav = subnav;
    if (!nav) return;
    const update = () => {
      // 1px of slack: a fractional layout width otherwise leaves the fade on
      // permanently at the scroll end.
      setSubnavHasMore(nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
    };
    update();
    nav.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    return () => {
      nav.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [subnav]);

  if (!user) return null;

  const current = findOverviewSection(pathname, view.basePath);
  // What to do about a project with no name. A customer has no selector to
  // choose from, so without a failure there is nothing to tell them.
  const isTeam = view.audience === "team";
  const hint = view.loadError
    ? isTeam
      ? "The list of projects couldn’t be loaded, so this page can’t show which project it describes. Try again in a few minutes."
      : "This project couldn’t be loaded. Try again in a few minutes."
    : isTeam
      ? "Choose a project in the sidebar to see its overview."
      : null;

  return (
    <div
      className={cn(
        view.frameClassName,
        "flex flex-col bg-background overflow-hidden"
      )}
      data-ui-bridge-id="overview.page"
    >
      <header
        className="shrink-0 border-b border-border px-6 pt-6 sm:px-10"
        data-ui-bridge-id="overview.header"
      >
        <p className="text-sm text-muted-foreground">
          {current?.label ?? "Overview"}
        </p>
        <h1
          // Steps down below `sm`: at 390px a long project name in `text-3xl`
          // wrapped to three lines and pushed the sub-navigation off screen.
          className="mt-1 font-[family-name:var(--font-overview-serif)] text-2xl leading-tight tracking-[-0.01em] text-foreground sm:text-4xl"
          data-ui-bridge-id="overview.header.project-name"
        >
          {view.projectName ??
            (view.loading
              ? " "
              : view.loadError || !isTeam
                ? "Project name unavailable"
                : "Project not selected")}
        </h1>
        {!view.loading && view.projectName === null && hint && (
          <p
            className="mt-1 text-sm text-muted-foreground"
            data-ui-bridge-id="overview.header.project-hint"
          >
            {hint}
          </p>
        )}

        <div className="relative -mb-px mt-5">
          <nav
            ref={setSubnav}
            aria-label="Overview pages"
            className="flex gap-1 overflow-x-auto"
            data-ui-bridge-id="overview.subnav"
          >
            {OVERVIEW_SECTIONS.map((section) => {
              const active = current?.id === section.id;
              return (
                <Link
                  key={section.id}
                  href={sectionHref(section, view.basePath)}
                  aria-current={active ? "page" : undefined}
                  title={
                    section.available
                      ? section.description
                      : `${section.description} (not available yet)`
                  }
                  data-ui-bridge-id={`overview.subnav.${section.id}`}
                  className={cn(
                    "inline-flex items-center gap-1 whitespace-nowrap border-b-2 px-2.5 pb-2.5 pt-1 text-sm transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-t-sm",
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                >
                  {section.label}
                  {!section.available && (
                    <>
                      {/* A shape, not only a colour, marks an unbuilt page. */}
                      <Clock3 className="size-3 opacity-70" aria-hidden />
                      <span className="sr-only">(not available yet)</span>
                    </>
                  )}
                </Link>
              );
            })}
          </nav>
          <div
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent transition-opacity motion-reduce:transition-none",
              subnavHasMore ? "opacity-100" : "opacity-0"
            )}
          />
        </div>
      </header>

      <ScrollArea className="flex-1 min-h-0" fitWidth>
        {/* What the viewer may edit, for THIS project — every overview page
            gates its edit controls on it (never on `isCoordAdmin`). */}
        <OverviewPermissionsProvider
          tenantId={pinnedTo ?? view.projectId}
          hold={view.hold}
        >
          <div className="px-6 py-8 sm:px-10">
            {/* A page of its own per pinned project: an open form or an
                upload list must not carry over into another one's. */}
            <Fragment key={pinnedTo}>{children}</Fragment>
          </div>
        </OverviewPermissionsProvider>
      </ScrollArea>
    </div>
  );
}
