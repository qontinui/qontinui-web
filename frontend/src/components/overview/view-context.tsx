"use client";

/**
 * Who an overview page is shown to, where it is mounted, and which project its
 * requests go to (plan `2026-12-09-business-customers-web-views` Phase C10).
 *
 * The same pages serve two audiences:
 *
 * - **team** — the console's `/overview`. Requests carry no pin: `httpClient`
 *   sends the project selected in the sidebar, read when each attempt is made,
 *   as it always has.
 * - **client** — a business customer's workspace, one project per address. Its
 *   project comes from the URL, and the browser's stored selection says nothing
 *   about it, so EVERY request names the project ({@link ProjectPin}).
 *
 * A client request without a pin would be answered for whatever project the
 * browser last selected. So a client view with no pin throws
 * {@link ProjectPinMissingError} before any request, and a component that reads
 * with no view at all throws {@link OverviewViewMissingError} (a report block
 * says so in its place, and reads nothing). A view is never inferred, not even
 * inside the console's `TenantProvider`: a provider that was forgotten is an
 * error, never the ambient project.
 *
 * The pin travels as an argument from the component to its request. There is no
 * module-level or tab-wide override: two views in one tab must not affect each
 * other.
 */

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { TenantContextValue } from "@/contexts/tenant-context";
import type { ProjectPin } from "@/services/http-client";
import {
  OVERVIEW_ROOT,
  joinOverviewPath,
  type OverviewClientKey,
} from "./sections";

export type OverviewAudience = "team" | "client";

export interface OverviewView {
  audience: OverviewAudience;
  /** Where the overview is mounted, with no trailing slash. */
  basePath: string;
  /** The project every request names. Null for the team, whose requests go to
   *  the selected project; never null for a client ({@link requirePin}). */
  pin: ProjectPin | null;
  /** The project on screen: what drafts are kept under and reads re-run on.
   *  When there is a pin the pin decides, whatever this says. */
  projectId: string | null;
  /** Null while it is loading, when it could not be read, or when no project
   *  is selected. */
  projectName: string | null;
  /** The project is still being resolved. */
  loading: boolean;
  /** Issue no read yet: the project is unresolved, or resolving it failed. */
  hold: boolean;
  /** Why the project could not be resolved. */
  loadError: string | null;
  /** Sections the team has hidden from its customer; empty for the team.
   *  Nothing reads this yet: a hidden section still shows until Phase C11. */
  hiddenSections: readonly OverviewClientKey[];
  viewerId: string | null;
  /** Whether the viewer may act AS the customer (answer, send). False for the
   *  team, a team preview included. Nothing reads this yet either. */
  canAct: boolean;
  /** The height of the page frame. */
  frameClassName: string;
}

/** The console leaves the overview the viewport below its 44 px top bar. */
export const TEAM_FRAME_CLASS = "h-[calc(100vh-44px)]";
/** The workspace shell has bars of its own, so the frame fills what it is
 *  given: a fixed height would push the last rows under the bottom bar. */
export const CLIENT_FRAME_CLASS = "h-full min-h-0";

/** A client view that names no project: its request would go to whatever
 *  project the browser last selected. */
export class ProjectPinMissingError extends Error {
  constructor() {
    super(
      "This page doesn't say which project it shows, so nothing was requested."
    );
    this.name = "ProjectPinMissingError";
  }
}

/** An overview component mounted with nothing saying whose view it is. */
export class OverviewViewMissingError extends Error {
  constructor() {
    super(
      "An overview component was rendered outside an <OverviewViewProvider>, so its project is unknown."
    );
    this.name = "OverviewViewMissingError";
  }
}

const OverviewViewContext = createContext<OverviewView | null>(null);

export function OverviewViewProvider({
  view,
  children,
}: {
  view: OverviewView;
  children: ReactNode;
}) {
  return (
    <OverviewViewContext.Provider value={view}>
      {children}
    </OverviewViewContext.Provider>
  );
}

/** The team's view of the project selected in the console. */
export function teamOverviewView(
  {
    tenants,
    activeTenantId,
    loading,
    error,
  }: Pick<
    TenantContextValue,
    "tenants" | "activeTenantId" | "loading" | "error"
  >,
  viewerId: string | null
): OverviewView {
  return {
    audience: "team",
    basePath: OVERVIEW_ROOT,
    pin: null,
    projectId: activeTenantId,
    projectName: tenants?.find((t) => t.id === activeTenantId)?.name ?? null,
    loading,
    hold: loading || error !== null,
    loadError: error,
    hiddenSections: [],
    viewerId,
    canAct: false,
    frameClassName: TEAM_FRAME_CLASS,
  };
}

/** The view this component is in, or null: nobody has said which project this
 *  is. */
export function useOptionalOverviewView(): OverviewView | null {
  return useContext(OverviewViewContext);
}

export function useOverviewView(): OverviewView {
  const view = useOptionalOverviewView();
  if (!view) throw new OverviewViewMissingError();
  return view;
}

/**
 * The pin a request made in `view` must carry: a client's always, the team's
 * only when its view names a project. A pin with an empty id throws for either,
 * because `httpClient` fills in an empty project header from the stored
 * selection.
 */
export function requirePin(
  view: Pick<OverviewView, "audience" | "pin">
): ProjectPin | undefined {
  if (view.pin?.tenant) return view.pin;
  if (view.pin || view.audience === "client")
    throw new ProjectPinMissingError();
  return undefined;
}

/**
 * What to pass as `opts.pin` to every overview request. Undefined for the team.
 * The same object for as long as the project is the same, so it can be a hook
 * dependency.
 */
export function useOverviewPin(): ProjectPin | undefined {
  const tenant = requirePin(useOverviewView())?.tenant;
  return useMemo(
    () => (tenant === undefined ? undefined : { tenant }),
    [tenant]
  );
}

/**
 * `useState` for something that belongs to the pinned project: what a read
 * answered, a form's progress.
 *
 * When the pin changes the value is `initial` again at once — even while reads
 * are held — and a setter taken under the previous pin does nothing, so neither
 * its answer nor a write still in flight can land in the new project's page.
 * With no pin it is plain `useState`.
 */
export function usePinnedState<T>(
  pin: ProjectPin | undefined,
  initial: T
): [T, (next: SetStateAction<T>) => void] {
  const project = pin?.tenant ?? null;
  const [start] = useState<{ value: T }>({ value: initial });
  const [held, setHeld] = useState({ project, value: initial });
  const current = useRef(project);
  // A layout effect, so it runs before the effects that start new reads.
  useLayoutEffect(() => {
    current.current = project;
  }, [project]);
  const set = useCallback(
    (next: SetStateAction<T>) => {
      if (current.current !== project) return;
      setHeld((prev) => {
        const own = prev.project === project;
        const before = own ? prev.value : start.value;
        const value =
          typeof next === "function" ? (next as (prev: T) => T)(before) : next;
        return own && Object.is(value, before) ? prev : { project, value };
      });
    },
    [project, start]
  );
  return [held.project === project ? held.value : start.value, set];
}

/**
 * Where the overview is mounted, for building links. With no view it is the
 * console's: a link names a page, not a project, so it needs no pin and is safe
 * to draw anywhere markdown is.
 */
export function useOverviewBasePath(): string {
  return useOptionalOverviewView()?.basePath ?? OVERVIEW_ROOT;
}

/** The address of an overview page, given its path below the overview
 *  (`/wiki/x`, or `""` for the Summary). */
export function useOverviewHref(path: string): string {
  return joinOverviewPath(useOverviewBasePath(), path);
}
