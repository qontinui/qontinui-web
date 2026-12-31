/**
 * Both download pages, when the backend has no release it verified.
 *
 * GitHub's release list is where an unverified installer would be found, so the
 * pages must say in words why nothing is offered and must not link there.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AppDownloadPage from "./(app)/download/page";
import MarketingDownloadPage from "./(marketing)/runner/download/page";

const UNAVAILABLE = {
  version: null,
  tag: null,
  name: null,
  published_at: null,
  html_url: null,
  prerelease: false,
  assets: [],
  available: false,
  verified: false,
  reason: "verified_release_withdrawn",
};

function backendAnswers(answer: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(answer));
}

function releaseListLinks(): string[] {
  return [...document.querySelectorAll("a[href]")]
    .map((link) => link.getAttribute("href") ?? "")
    .filter((href) => /github\.com\/.*\/releases/.test(href));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  ["/download", AppDownloadPage],
  ["/runner/download", MarketingDownloadPage],
])("%s without a verified release", (_route, Page) => {
  it("says why and links to no release list", async () => {
    backendAnswers(async () => Response.json(UNAVAILABLE));
    render(<Page />);
    expect(
      await screen.findByText(/newest verified release was withdrawn/i)
    ).toBeInTheDocument();
    expect(releaseListLinks()).toEqual([]);
  });

  it("says so when the backend does not answer", async () => {
    backendAnswers(async () => new Response("", { status: 502 }));
    render(<Page />);
    expect(
      await screen.findByText(/could not look up the current release/i)
    ).toBeInTheDocument();
    expect(releaseListLinks()).toEqual([]);
  });
});
