/**
 * What coord serves for a plane whose watchers a deployment switched off
 * reaches the page in words: parsed from the wire, rendered by the section.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { parseProjectState } from "@/components/admin/coord/coordHomeStatus";
import { MACHINES_NOT_READ } from "../_lib/homeSupplements";
import { DegradingSection } from "./HomeSections";

afterEach(cleanup);

it("says a plane's watchers are switched off in this deployment", () => {
  const deg = parseProjectState({
    degradations: {
      state: "read",
      headline: "none",
      open: [],
      declared: [],
      recently_cleared: [],
      planes: {
        cloud_service: {
          fresh: null,
          watchers: [
            {
              name: "infra_health_observer",
              state: "declared_off",
              reason: "declared_off",
              declared_by: "QONTINUI_COORD_INFRA_HEALTH_OBSERVER_ENABLED",
            },
            {
              name: "release_observer",
              state: "declared_off",
              reason: "declared_off",
              declared_by: "QONTINUI_COORD_RELEASE_OBSERVER_ENABLED",
            },
          ],
          unwatched_by_declaration: [
            {
              watcher: "infra_health_observer",
              flag: "QONTINUI_COORD_INFRA_HEALTH_OBSERVER_ENABLED",
            },
            {
              watcher: "release_observer",
              flag: "QONTINUI_COORD_RELEASE_OBSERVER_ENABLED",
            },
          ],
        },
      },
    },
  })!.degradations;

  render(<DegradingSection deg={deg} machines={MACHINES_NOT_READ} />);

  const section = screen.getByTestId("coord-home.degrading");
  const plane = section.querySelector('[data-plane="cloud_service"]');
  expect(plane?.textContent).toMatch(
    /: all 2 watchers switched off in this deployment$/
  );
});
