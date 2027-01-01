/**
 * /sessions — the console's honesty fixes, entered where the operator enters:
 * through `SessionsPage`, not through `SessionsConsole` directly.
 *
 * Plan `2026-11-08-sessions-console-hides-its-columns-and-paints-a-green-empty-fleet-before-the-first-read`
 * (qontinui-dev-notes). The component tests beside `SessionsConsole` render the
 * console on its own; these two prove the page the population loads mounts the
 * console with the same behaviour — an amber, all-dash first paint inside a
 * container-query root, and the 500-row ceiling disclosed once the read lands.
 *
 * Only the page's data hooks and the one network read are stubbed; the page
 * and the console render for real.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const listConsolidatedSessions = vi.fn();

vi.mock("@/lib/api/operations/sessions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/operations/sessions")>();
  return {
    ...actual,
    listConsolidatedSessions: (...args: unknown[]) =>
      listConsolidatedSessions(...args),
  };
});

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "u1", email: "op@example.com" } }),
}));

vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [],
    activeTenantId: null,
    loading: false,
    error: null,
    setActiveTenantId: () => {},
    refresh: async () => {},
  }),
}));

vi.mock("@/components/operations/useDeviceStatusStream", () => ({
  useDeviceStatusStream: () => ({
    byHostname: new Map(),
    connected: true,
    error: null,
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

import SessionsPage from "./page";
import { cappedLifecycleEnvelope } from "./__tests__/sessionsPageFixtures";

beforeEach(() => {
  listConsolidatedSessions.mockReset();
});

describe("SessionsPage — the population's entry point", () => {
  it("says it is reading, with every count a dash, before the first read", () => {
    listConsolidatedSessions.mockImplementation(() => new Promise(() => {}));
    render(<SessionsPage />);

    const root = document.querySelector(
      '[data-ui-bridge-id="sessions.console"]'
    );
    expect(root).not.toBeNull();
    expect(root!.className).toMatch(/(^|\s)@container(\s|$)/);

    const health = screen.getByTestId("sessions-console-health");
    expect(health).toHaveTextContent(/Reading sessions/);
    expect(health).not.toHaveAttribute("data-health-level", "green");
    expect(health.textContent).not.toMatch(/\d|No session/);
    const tabs = screen.getAllByTestId(/^sessions-console-status-/);
    expect(tabs.length).toBeGreaterThan(3);
    for (const tab of tabs) expect(tab).toHaveTextContent(/–$/);
  });

  it("mounts the console inside a fitWidth page ScrollArea", () => {
    // Belt-and-braces beside the console's own container root: the page
    // body's ScrollArea passes `fitWidth`, so Radix's `display: table` wrapper
    // cannot grow to the widest child of ANYTHING in this scroll area.
    listConsolidatedSessions.mockImplementation(() => new Promise(() => {}));
    render(<SessionsPage />);

    const root = document.querySelector(
      '[data-ui-bridge-id="sessions.console"]'
    );
    expect(root).not.toBeNull();
    const viewport = root!.closest('[data-slot="scroll-area-viewport"]');
    expect(viewport).not.toBeNull();
    expect(viewport!.className).toContain("[&>div]:!block");
  });

  it("discloses the 500-row ceiling once a capped read lands", async () => {
    listConsolidatedSessions.mockResolvedValue(cappedLifecycleEnvelope());
    render(<SessionsPage />);

    const note = await screen.findByTestId("sessions-console-truncated");
    expect(note).toHaveTextContent(/the 500 sessions started last/);
    expect(note).toHaveTextContent(/Older ones may be missing/);
    // Only the capped half is named.
    expect(note).not.toHaveTextContent(/agents/);
  });
});
