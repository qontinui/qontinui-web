/**
 * CapturePolicyPanel — whether new plans, reports and prompts are saved.
 *
 * Through the real hook over a mocked client, because what matters crosses
 * the two: the level shown is the one READ, a costly change is asked first
 * and sent once, and nothing unread or unconfirmed is ever shown as a value.
 * The hook's own branches are in `../_hooks/usePlanCapturePolicy.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const getMock = vi.fn();
const putMock = vi.fn();
/** Each request with the project it named. */
const sentIn: string[] = [];
const TENANT_HEADER = "X-Qontinui-Active-Tenant";
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (
      url: string,
      init: { method?: string; body?: string; headers?: HeadersInit }
    ) => {
      const method = init.method ?? "GET";
      sentIn.push(`${method} ${new Headers(init.headers).get(TENANT_HEADER)}`);
      const out =
        method === "GET"
          ? await getMock(url)
          : await putMock(url, JSON.parse(init.body ?? "null"));
      return new Response(JSON.stringify(out ?? null));
    },
  },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { CapturePolicyPanel } from "./CapturePolicyPanel";

const view = (level: string, overrides: Record<string, unknown> = {}) => ({
  domain: "plan_capture",
  effective_level: level,
  master_enabled: true,
  resolved_scope: "tenant",
  can_edit: true,
  keys_not_shown: ["controls", "drain"],
  keys_not_shown_source: "fleet_resources_row",
  ...overrides,
});
const written = (level: string, overrides: Record<string, unknown> = {}) => ({
  ok: true,
  domain: "plan_capture",
  written_level: level,
  effective: view(level),
  readback_error: null,
  ...overrides,
});

const now = () => screen.getByTestId("plan-capture-effective");
/** The button that switches to a choice; the one in force has none. */
const button = (level: string) =>
  screen.queryByTestId(`plan-capture-level-${level}`);
const switchTo = (level: string) =>
  fireEvent.click(screen.getByTestId(`plan-capture-level-${level}`));
/** The choices marked as in force. */
const marked = () =>
  ["record", "off"].filter((level) =>
    screen
      .getByTestId(`plan-capture-choice-${level}`)
      .textContent?.includes("In force")
  );
const settled = (text: string) =>
  waitFor(() => expect(now()).toHaveTextContent(text));

beforeEach(() => {
  getMock.mockReset();
  putMock.mockReset();
  sentIn.length = 0;
});

describe("CapturePolicyPanel — what is set now", () => {
  it("names the value, who set it, and the default, without server words", async () => {
    getMock.mockResolvedValue(view("record"));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("On");
    expect(marked()).toEqual(["record"]);
    expect(screen.getByTestId("plan-capture-set-by")).toHaveTextContent(
      "Set for this project; the same as the default."
    );
    const card = screen.getByTestId("plan-capture-policy");
    expect(card).toHaveTextContent("On (default)");
    expect(card.textContent).not.toMatch(
      /scope band|fleet_resources|controls|resolve|tenant/
    );
  });

  it("says nobody chose it when no choice is stored", async () => {
    getMock.mockResolvedValue(view("record", { resolved_scope: "none" }));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("On");
    expect(screen.getByTestId("plan-capture-set-by")).toHaveTextContent(
      "The default. Nobody has changed it."
    );
  });

  it("names the default when something else is set, and a setting for all projects", async () => {
    getMock.mockResolvedValue(view("off", { resolved_scope: "system" }));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("Off");
    expect(screen.getByTestId("plan-capture-set-by")).toHaveTextContent(
      "Set for all projects; the default is On. A choice here counts for this project only."
    );
    // Off can be fixed for this project even though it is in force already.
    expect(button("off")).toHaveAccessibleName(
      "Set for this project: Save plans, reports and prompts"
    );
  });

  it("a failed first read is unknown: no choice marked, none can be pressed", async () => {
    getMock.mockRejectedValue(
      new Error(
        "GET /api/v1/operations/fleet-policy?domain=plan_capture failed: 502 - <html>"
      )
    );
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("unknown");
    expect(screen.getByTestId("plan-capture-error")).toHaveTextContent(
      "This setting could not be read (the server answered 502), so what is in force is unknown."
    );
    for (const level of ["record", "off"]) {
      expect(button(level)).toBeDisabled();
    }
    expect(marked()).toEqual([]);
    expect(screen.queryByTestId("plan-capture-set-by")).toBeNull();
    // Not being able to read is not the same as not being allowed.
    expect(screen.queryByTestId("plan-capture-readonly")).toBeNull();
  });

  it("a failed refresh keeps the value and says it is from before", async () => {
    getMock.mockResolvedValueOnce(view("record"));
    getMock.mockRejectedValueOnce(new Error("502"));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("On");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Refresh: Save plans, reports and prompts",
      })
    );
    expect(await screen.findByTestId("plan-capture-error")).toHaveTextContent(
      "This is what was read before it"
    );
    expect(now()).toHaveTextContent("On");
  });

  it("a level this page does not know is said, and marks no choice", async () => {
    getMock.mockResolvedValue(view("observe"));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("unknown");
    expect(screen.getByTestId("plan-capture-unrecognised")).toHaveTextContent(
      '"observe"'
    );
    expect(marked()).toEqual([]);
    expect(button("off")).toBeEnabled();
  });

  it("is look-only for someone who is not an admin", async () => {
    getMock.mockResolvedValue(view("record", { can_edit: false }));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("On");
    expect(screen.getByTestId("plan-capture-readonly")).toBeInTheDocument();
    expect(button("off")).toBeDisabled();
  });
});

describe("CapturePolicyPanel — before the project is known", () => {
  it("reads nothing, and says what it waits for", () => {
    render(<CapturePolicyPanel projectId={null} />);
    expect(screen.getByTestId("plan-capture-waiting")).toBeInTheDocument();
    expect(getMock).not.toHaveBeenCalled();
    expect(button("off")).toBeDisabled();
  });
});

describe("CapturePolicyPanel — changing it", () => {
  it("says before switching off that running sessions stop too and what is lost", async () => {
    getMock.mockResolvedValue(view("record"));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("On");
    button("off")?.focus();
    switchTo("off");
    const dialog = await screen.findByTestId("plan-capture-confirm");
    expect(dialog).toHaveTextContent("sessions already running included");
    expect(dialog).toHaveTextContent("may be missing for good");
    expect(putMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("plan-capture-confirm-cancel"));
    await waitFor(() =>
      expect(screen.queryByTestId("plan-capture-confirm")).toBeNull()
    );
    await waitFor(() => expect(button("off")).toHaveFocus());
    expect(putMock).not.toHaveBeenCalled();
    expect(marked()).toEqual(["record"]);
  });

  it("sends the confirmed change once, shows the value read back, and offers the way back", async () => {
    getMock.mockResolvedValue(view("record"));
    putMock.mockImplementation((_url: string, body: { level: string }) =>
      Promise.resolve(written(body.level))
    );
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("On");
    switchTo("off");
    const apply = await screen.findByTestId("plan-capture-confirm-apply");
    // A double press is one change.
    fireEvent.click(apply);
    fireEvent.click(apply);
    await settled("Off");
    expect(putMock).toHaveBeenCalledTimes(1);
    // In the project the page names, whatever another tab has selected since.
    expect(sentIn).toEqual(["GET project-1", "PUT project-1"]);
    expect(putMock.mock.calls[0]?.[1]).toMatchObject({
      domain: "plan_capture",
      scope_band: "tenant",
      level: "off",
    });
    expect(screen.getByTestId("plan-capture-change")).toHaveTextContent(
      "Changed from On to Off."
    );
    // The pressed button is gone, so the keyboard stays at this card.
    expect(
      screen.getByRole("heading", { name: /Save plans, reports/ })
    ).toHaveFocus();

    // Switching on costs nothing, so it is not asked.
    fireEvent.click(screen.getByTestId("plan-capture-change-back"));
    await settled("On");
    expect(putMock).toHaveBeenCalledTimes(2);
    expect(putMock.mock.calls[1]?.[1]).toMatchObject({ level: "record" });
  });

  it("shows the change is being sent and takes no second one meanwhile", async () => {
    getMock.mockResolvedValue(view("off"));
    let answer: (v: unknown) => void = () => {};
    putMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("Off");
    switchTo("record");
    await settled("saving…");
    expect(button("record")).toBeDisabled();
    // The old value stays marked until the new one is read.
    expect(marked()).toEqual(["off"]);
    answer(written("record"));
    await settled("On");
    expect(putMock).toHaveBeenCalledTimes(1);
  });

  it("a refused change says so and keeps the value that was read", async () => {
    getMock.mockResolvedValue(view("off"));
    putMock.mockRejectedValue(new Error("403 admin_required"));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("Off");
    switchTo("record");
    expect(await screen.findByTestId("plan-capture-change")).toHaveTextContent(
      "The change to On was not confirmed."
    );
    expect(now()).toHaveTextContent("Off");
    expect(marked()).toEqual(["off"]);

    // A refresh that lands answers the question, so the line goes.
    fireEvent.click(screen.getByTestId("plan-capture-refresh"));
    await waitFor(() =>
      expect(screen.queryByTestId("plan-capture-change")).toBeNull()
    );
  });

  it("a read from before the change does not settle whether it was saved", async () => {
    getMock.mockResolvedValueOnce(view("off"));
    let answer: (v: unknown) => void = () => {};
    getMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    putMock.mockRejectedValue(new Error("504"));
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("Off");
    fireEvent.click(screen.getByTestId("plan-capture-refresh"));
    switchTo("record");
    await screen.findByTestId("plan-capture-change");
    answer(view("off"));
    await waitFor(() =>
      expect(screen.getByTestId("plan-capture-refresh")).not.toHaveAttribute(
        "aria-busy"
      )
    );
    expect(screen.getByTestId("plan-capture-change")).toHaveTextContent(
      "The change to On was not confirmed."
    );
  });

  it("an accepted change that could not be read back is unknown, never the new value", async () => {
    // The re-read right after it fails too.
    getMock.mockResolvedValueOnce(view("off"));
    getMock.mockRejectedValue(new Error("504"));
    putMock.mockResolvedValue(
      written("record", { effective: null, readback_error: "502" })
    );
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("Off");
    switchTo("record");
    expect(
      await screen.findByTestId("plan-capture-readback-error")
    ).toHaveTextContent("On was accepted, but what is in force could not be");
    expect(now()).toHaveTextContent("unknown");
    expect(marked()).toEqual([]);
  });

  it("says when the saved choice is not the one in force", async () => {
    getMock.mockResolvedValue(view("off"));
    putMock.mockResolvedValue(
      written("record", { effective: view("off", { resolved_scope: "repo" }) })
    );
    render(<CapturePolicyPanel projectId="project-1" />);
    await settled("Off");
    switchTo("record");
    expect(await screen.findByTestId("plan-capture-change")).toHaveTextContent(
      "On was saved, but Off is in force."
    );
    expect(
      screen.getByTestId("plan-capture-overridden-by-repo")
    ).toBeInTheDocument();
  });
});
