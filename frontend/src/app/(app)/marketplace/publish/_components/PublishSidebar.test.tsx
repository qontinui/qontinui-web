/**
 * The publish sidebar shows why a publish was refused and what still blocks
 * one (plan
 * `2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract`).
 *
 * Mutation: dropping the error, or its scan issues, reds the first case.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import { PublishVersionError } from "@/services/code-package-service";
import { PublishSidebar } from "./PublishSidebar";

function renderSidebar(
  props: Partial<ComponentProps<typeof PublishSidebar>> = {}
) {
  render(
    <PublishSidebar
      code="def run(): return 1"
      preCheckResult={null}
      fieldErrors={{}}
      publishError={null}
      isPublishing={false}
      onPreCheck={vi.fn()}
      onPublish={vi.fn()}
      {...props}
    />
  );
  return screen.getByRole("button", { name: /publish package/i });
}

describe("PublishSidebar", () => {
  it("shows a refused scan's sentence and its issues", () => {
    const body = {
      detail: "Security scan failed - version cannot be published",
      scan_result: {
        issues: [
          {
            severity: "critical",
            message: "Blocked import: 'os'",
            line_number: 1,
          },
        ],
      },
    };
    const publish = renderSidebar({
      publishError: new PublishVersionError(JSON.stringify(body), 400),
    });

    expect(screen.getByText(/Security scan failed/)).toBeInTheDocument();
    expect(screen.getByText(/Blocked import: 'os'/)).toBeInTheDocument();
    expect(publish).toBeEnabled();
  });

  it("names each unmet rule as the reason publishing is off", () => {
    const publish = renderSidebar({
      fieldErrors: { name: "Name is too short", code: "Code is too short" },
    });

    expect(publish).toBeDisabled();
    expect(publish).toHaveAccessibleDescription(
      /Name is too short.*Code is too short/
    );
  });
});
