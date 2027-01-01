/**
 * The follow-up panel over the REAL `HttpClient`, API modules and repo-list
 * parser; only the network is stubbed. The panel's other tests mock
 * `listRegisteredRepos`, which is how a backend that answered
 * `{canonical_repos}` to a page reading `{repos}` passed them all and told
 * every tenant it had no registered repos.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { TokenManager } from "@/services/auth/token-manager";

const holder = vi.hoisted(() => ({ client: null as object | null }));
vi.mock("@/services/service-factory", () => ({
  get httpClient() {
    return holder.client;
  },
}));

const NOTES = "qontinui/qontinui-dev-notes";
const WEB = "qontinui/qontinui-web";

const tokens = {
  getAccessToken: () => "tok",
  getRefreshToken: () => "refresh",
  getAccessTokenExpiry: () => Date.now() + 3_600_000,
  isAccessTokenExpired: () => false,
  isAccessTokenExpiringSoon: () => false,
  isAuthenticated: () => true,
  clearTokens: () => {},
} as object as TokenManager;

function row(repo: string) {
  return {
    repo,
    mirror_state: "synced",
    mirror: null,
    last_reconciled_at: null,
    created_at: null,
    owner_source: "registration",
  };
}

async function renderPanel(reposBody: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        String(input instanceof Request ? input.url : input),
        "http://localhost"
      );
      const repo = url.searchParams.get("repo");
      const body = url.pathname.endsWith("/operations/repos")
        ? reposBody
        : url.pathname.endsWith("/post-merge-followup-scope")
          ? {
              repo,
              scope: repo === NOTES ? "code_only" : "all",
              code_paths: repo === NOTES ? ["scripts/**"] : [],
              resolved_scope: "repo",
              mode: "shadow",
              can_edit: true,
            }
          : {
              repo,
              mode: "in_session_with_spawn_fallback",
              resolved_scope: "default",
              stored_value: null,
              provenance_known: true,
              can_edit: true,
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    })
  );
  const { RepoFollowupDialsPanel } = await import("./RepoFollowupDialsPanel");
  render(<RepoFollowupDialsPanel />);
}

beforeEach(async () => {
  // The repo list is cached in its module.
  vi.resetModules();
  const { HttpClient } = await import("@/services/http-client");
  holder.client = new HttpClient(tokens);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RepoFollowupDialsPanel, through the real client", () => {
  it("lists the repos the backend answers, each with its scope", async () => {
    await renderPanel({ repos: [row(NOTES), row(WEB)] });
    expect(await screen.findByText(NOTES)).toBeInTheDocument();
    expect(screen.getByText(WEB)).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(
        screen.getByTestId("repo-followup-summary-scopes")
      ).toHaveTextContent("every merge 1 · code only 1 · never 0")
    );
    expect(screen.queryByTestId("repo-followup-empty")).toBeNull();
  });

  it("says the list could not be read when the body has no repos", async () => {
    await renderPanel({ canonical_repos: [row(NOTES)] });
    expect(
      await screen.findByTestId("repo-followup-repos-error")
    ).toHaveTextContent("Couldn't read this tenant's repos");
    expect(screen.queryByTestId("repo-followup-empty")).toBeNull();
  });
});
