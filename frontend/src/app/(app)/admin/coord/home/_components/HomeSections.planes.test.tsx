/**
 * A plane with switched-off watchers reaches the page in words: parsed from
 * the wire shape of plan
 * `2026-12-27-coord-cloud-service-plane-reports-retired-resources-as-current`,
 * rendered by the section.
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
            },
            {
              name: "release_observer",
              state: "declared_off",
              reason: "declared_off",
            },
            { name: "github_ratelimit_watcher", state: "fresh" },
          ],
        },
      },
    },
  })!.degradations;

  render(<DegradingSection deg={deg} machines={MACHINES_NOT_READ} />);

  const section = screen.getByTestId("coord-home.degrading");
  const plane = section.querySelector('[data-plane="cloud_service"]');
  expect(plane?.textContent).toMatch(
    /: 2 of 3 watchers switched off in this deployment; the other is fresh$/
  );
});
