"use client";

import {
  requirePin,
  useOverviewView,
} from "@/components/overview/view-context";

/**
 * The project on screen, as every overview page reads it: the one the view
 * pins, else the one selected in the console. Reads hold until
 * the project list has resolved (the active-project header comes from the
 * same selection, so an earlier read could name a stale project) and while
 * it has failed (the server would answer for a project the page cannot
 * name); they re-run when the project changes (`projectId` as a reload key).
 */
export function useOverviewProject() {
  const view = useOverviewView();
  return {
    // The pin decides, so what a page keys its reads and drafts by is always
    // the project its requests go to.
    projectId: requirePin(view)?.tenant ?? view.projectId,
    hold: view.hold,
    tenantsError: view.loadError,
    /** What could not be loaded when `tenantsError` is set. A customer has one
     *  project, and no list to hear about. */
    unresolved:
      view.audience === "team" ? "the list of projects" : "this project",
    viewerId: view.viewerId,
  };
}
