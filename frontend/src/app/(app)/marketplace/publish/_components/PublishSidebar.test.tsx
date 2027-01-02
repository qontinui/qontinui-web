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
    // The form has no version field, so it says who picks the number.
    expect(
      screen.getByText(/new version number is chosen for you/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/code_content/)).not.toBeInTheDocument();
    expect(publish).toBeEnabled();
  });

  it("gives no version advice for a refusal that is not a scan's", () => {
    renderSidebar({
      publishError: new PublishVersionError(
        JSON.stringify({ error: "NOT_FOUND", message: "Package not found" }),
        404
      ),
    });

    expect(screen.getByText(/Package not found/)).toBeInTheDocument();
    expect(screen.queryByText(/chosen for you/)).not.toBeInTheDocument();
  });

  it("says who picks the number when the version is already published", () => {
    const sentence = "Version 1.0.1 already exists";
    renderSidebar({
      publishError: new PublishVersionError(
        JSON.stringify({
          error: "CONFLICT",
          message: sentence,
          refusal: {
            code: "conflict",
            discriminator: "package_version_exists",
            next_action: { kind: "fix_request", target: "version" },
            glossary_terms: [],
            detail: sentence,
            source: "web_backend",
            observed_at: "2026-12-29T16:00:00+00:00",
          },
        }),
        409
      ),
    });

    expect(
      screen.getByText(/new version number is chosen for you/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Correct the code/)).not.toBeInTheDocument();
    // The generic next step contradicts it: there is no "version" to correct.
    expect(
      screen.queryByText(/sending it unchanged fails/)
    ).not.toBeInTheDocument();
    expect(screen.getByText(sentence)).toBeInTheDocument();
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
