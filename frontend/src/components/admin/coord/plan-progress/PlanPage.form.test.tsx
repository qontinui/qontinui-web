/**
 * The start form as it opens from a plan's page. The form is the real one:
 * it knows what the page knew, and sends nothing before its own button.
 */

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW, record, SLUG } from "./testData";
import { httpClientOf, planAnswer, testServer } from "./testServer";
import { read } from "./types";

const sent: unknown[] = [];
let server = testServer();
vi.mock("@/services/service-factory", async () => {
  const client = httpClientOf(() => server);
  return {
    httpClient: {
      ...client,
      fetch: (address: string, init?: RequestInit) => {
        if (init?.method && init.method !== "GET") sent.push(init);
        return client.fetch(address);
      },
    },
  };
});

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

import { PlanPage } from "./PlanPage";

async function openForm(button: string) {
  render(<PlanPage slug={SLUG} />);
  fireEvent.click(await screen.findByRole("button", { name: button }));
  return within(await screen.findByRole("dialog"));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  sent.length = 0;
  server = testServer();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the start form of a plan's page", () => {
  it("opens with the plan, how it stands and what nothing confirms, and sends nothing", async () => {
    server.plan = planAnswer({
      record: read(
        record({
          metadata: {
            phases: [
              { index: 1, name: "Phase 1 — The first part" },
              { index: 2, name: "Phase 2 — The second part" },
            ],
            repos: ["qontinui/qontinui-web", "qontinui/qontinui-coord"],
          },
        })
      ),
    });
    const form = await openForm("Start a session…");
    const text = form.getByTestId<HTMLTextAreaElement>(
      "coord-spawn-initial-prompt"
    ).value;
    expect(text).toContain(`\nPlan: ${SLUG}\nTitle: A plan with four phases\n`);
    expect(text).toContain("Find out first what is already built");
    expect(text).toContain(
      "Stopped. Nothing has changed for 50 days, and nothing is set to start it. 1 of 4 phases is confirmed."
    );
    expect(text).toContain(
      "- Phase 2 (nothing is recorded for it): The second part"
    );
    expect(text).not.toContain("The first part");

    // Offered, and not chosen: nothing is picked behind his back.
    const named = form.getByTestId("coord-spawn-named-repos");
    expect(named).toHaveTextContent(
      /The plan names qontinui-web, qontinui-coord\./
    );
    const web = form.getByTestId("coord-spawn-repo-qontinui-web");
    expect(web).not.toBeChecked();
    fireEvent.click(form.getByTestId("coord-spawn-select-named"));
    await waitFor(() => expect(web).toBeChecked());
    expect(sent).toEqual([]);
  });

  it("warns when the plan has no text, and asks for a tick", async () => {
    const none = { has_body: false, body_provenance: "never_scanned" } as const;
    server.plan = planAnswer({ record: read(record(none)) });
    const form = await openForm("Start a session…");
    expect(
      form.getByTestId("coord-spawn-body-confirm-absent")
    ).toHaveTextContent("This work has no plan document.");
    expect(
      form.getByTestId<HTMLTextAreaElement>("coord-spawn-initial-prompt").value
    ).not.toContain("Implement this plan");
  });

  it("asks for a check when the plan's own text says that it is finished", async () => {
    server.plan = { ...planAnswer(), document_status: "SHIPPED" };
    const form = await openForm("Check and close…");
    expect(
      form.getByTestId<HTMLTextAreaElement>("coord-spawn-initial-prompt").value
    ).toMatch(/^Check whether this plan is finished\./);
    expect(sent).toEqual([]);
  });
});
