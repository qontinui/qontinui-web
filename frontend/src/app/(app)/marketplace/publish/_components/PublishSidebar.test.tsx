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
    const sentence =
      "Security scan failed. Version 1.0.0 is now used: publish the corrected code under a new version number";
    // The body the API serves: the typed envelope beside the scan.
    const body = {
      error: "BAD_REQUEST",
      message: sentence,
      refusal: {
        code: "invalid_request",
        discriminator: "package_security_scan_failed",
        next_action: { kind: "fix_request", target: "code_content" },
        glossary_terms: [],
        detail: sentence,
        source: "web_backend",
        observed_at: "2026-12-29T16:00:00+00:00",
      },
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

    expect(screen.getByText(new RegExp(sentence))).toBeInTheDocument();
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
