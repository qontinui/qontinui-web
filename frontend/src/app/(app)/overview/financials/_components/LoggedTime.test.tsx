import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

const may = vi.hoisted(() => ({ edit: {} as Record<string, boolean> }));
vi.mock("@/components/overview/editing/permissions", () => ({
  useCanEdit: (resource: string) => may.edit[resource] ?? false,
  useResourceDescriptor: () => null,
}));
vi.mock("@/components/overview/editing/ChangeLogPanel", () => ({
  ChangeLogPanel: () => null,
}));
const store = vi.hoisted(() => ({
  items: [] as unknown[],
  read: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/components/overview/editing/useResource", () => ({
  useResourceList: (_path: string, options: { params: object }) => ({
    ...store.read(options.params),
    list: { state: "ready", items: store.items, total: 1, canEdit: true },
    create: store.create,
    update: store.update,
    drop: vi.fn(),
    replace: vi.fn(),
  }),
}));

import type { EffortEntry, TimeChoices } from "../../_lib/effort-api";
import { LoggedTime } from "./LoggedTime";

const entry = (over: Partial<EffortEntry>): EffortEntry => ({
  id: "t1",
  work_date: "2026-11-01",
  person: "Ana Horvat",
  person_user_id: "u1",
  hours: "6.00",
  role_code: "BE",
  phase_id: "p1",
  task_number: null,
  note: "Login page",
  rate_micros_used: null,
  rate_currency: null,
  hours_per_day_used: null,
  cost_micros: null,
  editable: true,
  version: 1,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  created_by: null,
  updated_by: null,
  ...over,
});
const CHOICES: TimeChoices = {
  roles: [{ code: "BE", name: "Backend" }],
  phases: [{ id: "p1", code: "A1", name: "Discovery" }],
};

function show(
  billing: "unbilled" | "day_rates" = "unbilled",
  choices: TimeChoices | null = CHOICES
) {
  const onWritten = vi.fn();
  render(
    <LoggedTime
      projectId="t1"
      hold={false}
      billing={billing}
      choices={choices}
      onWritten={onWritten}
    />
  );
  return onWritten;
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  may.edit = { effort_entries: true };
  store.items = [
    entry({}),
    entry({ id: "t2", person: "Ivo", note: "Review", editable: false }),
  ];
  store.create.mockImplementation(async () => ({ ok: true, item: entry({}) }));
});

describe("LoggedTime", () => {
  it("gives a team member controls on their own entries only", () => {
    show();
    const row = (text: string) => screen.getByText(text).closest("tr")!;
    expect(
      within(row("Login page")).getByRole("button", { name: "Edit" })
    ).toBeTruthy();
    expect(within(row("Review")).queryByRole("button")).toBeNull();
  });

  it("logs a member's own time without naming anybody", async () => {
    const onWritten = show();
    fireEvent.click(screen.getByRole("button", { name: /^Add a time entry/ }));
    expect(screen.queryByLabelText("Who")).toBeNull();
    fill("Day", "2026-11-02");
    fill("Hours", "2.5");
    fill("Phase", "p1");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onWritten).toHaveBeenCalled());
    const body = store.create.mock.calls[0]![0];
    expect(body).toMatchObject({
      work_date: "2026-11-02",
      hours: "2.5",
      phase_id: "p1",
    });
    for (const key of ["person", "cost_micros", "editable", "rate_currency"])
      expect(body).not.toHaveProperty(key);
  });

  it("lets whoever keeps the costs name somebody else", async () => {
    may.edit = { effort_entries: true, cost_entries: true };
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Add a time entry/ }));
    fill("Day", "2026-11-02");
    fill("Hours", "2");
    fill("Who", "Ivo");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(store.create.mock.calls[0]?.[0]).toMatchObject({ person: "Ivo" })
    );
  });

  it("adds pasted lines, matching phases by their code", async () => {
    show();
    fireEvent.click(
      screen.getByRole("button", { name: "Paste from a spreadsheet" })
    );
    fireEvent.change(screen.getByLabelText("The pasted table"), {
      target: { value: "2026-11-02,2.5,BE,A1,1.2,Login page\n2026-11-03,30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read it" }));
    expect(screen.getByText(/“30” is not a number of hours/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add this one" }));
    await waitFor(() => expect(store.create).toHaveBeenCalledTimes(1));
    expect(store.create.mock.calls[0]![0]).toMatchObject({
      work_date: "2026-11-02",
      hours: "2.5",
      role_code: "BE",
      phase_id: "p1",
      task_number: "1.2",
      note: "Login page",
    });
  });

  it("needs a role where day rates price time, and says so when there is none", () => {
    show("day_rates", { roles: [], phases: [] });
    expect(
      document.querySelector(
        '[data-ui-bridge-id="overview.costs.time.no-roles"]'
      )
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Add a time entry/ }));
    fill("Day", "2026-11-02");
    fill("Hours", "2");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(store.create).not.toHaveBeenCalled();
  });

  it("does not say there are no roles before they are known", () => {
    show("day_rates", null);
    expect(
      document.querySelector(
        '[data-ui-bridge-id="overview.costs.time.no-roles"]'
      )
    ).toBeNull();
  });

  it("lists other days, or the viewer's own time, when asked", () => {
    show();
    expect(store.read).toHaveBeenLastCalledWith({});
    fill("From", "2026-01-01");
    fill("To", "2026-01-31");
    fireEvent.click(screen.getByLabelText("Only my time"));
    expect(store.read).toHaveBeenLastCalledWith({
      from: "2026-01-01",
      to: "2026-01-31",
      mine: "true",
    });
  });

  it("holds the filters while an entry is being typed", () => {
    store.items = [];
    show();
    fireEvent.click(screen.getByLabelText("Only my time"));
    expect(screen.getByText("No time matches.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Add a time entry/ }));
    for (const label of ["From", "To", "Only my time"])
      expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(
        true
      );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("From") as HTMLInputElement).disabled).toBe(
      false
    );
  });

  /** An entry sent once without an answer, its editor open again. */
  async function lostOnce(more: Record<string, string> = {}) {
    store.create.mockResolvedValueOnce({
      ok: false,
      error: "No answer.",
      lostKey: "k1",
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Add a time entry/ }));
    fill("Day", "2026-11-02");
    fill("Hours", "2");
    for (const [label, value] of Object.entries(more)) fill(label, value);
    done();
    await screen.findByText(/No answer/);
    await screen.findByLabelText("Hours");
  }
  const done = () =>
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
  const stored = (version: number, rest: Partial<EffortEntry> = {}) => ({
    ok: true,
    item: entry({ id: "t9", hours: "2.00", note: "", version, ...rest }),
  });

  it("resends a lost entry as the same one, and then what was changed since", async () => {
    store.update.mockResolvedValue({ ok: true, item: entry({ id: "t9" }) });
    await lostOnce();
    store.create.mockResolvedValueOnce(stored(1));
    fill("Hours", "3");
    done();
    await waitFor(() => expect(store.update).toHaveBeenCalled());
    expect(store.create.mock.calls[0]![1]).not.toHaveProperty("key");
    expect(store.create.mock.calls[1]![1]).toMatchObject({ key: "k1" });
    expect(store.update.mock.calls[0]![0]).toMatchObject({ id: "t9" });
    expect(store.update.mock.calls[0]![1]).toEqual({ hours: "3" });
  });

  it("keeps the key through a refused resend", async () => {
    await lostOnce();
    store.create.mockResolvedValueOnce({ ok: false, error: "Sign in again." });
    done();
    await screen.findByText(/Sign in again/);
    await screen.findByLabelText("Hours");
    store.create.mockResolvedValueOnce(stored(1));
    done();
    await waitFor(() => expect(store.create).toHaveBeenCalledTimes(3));
    expect(store.create.mock.calls[2]![1]).toMatchObject({ key: "k1" });
    expect(store.update).not.toHaveBeenCalled();
  });

  it("asks before changing a lost entry somebody has edited since", async () => {
    await lostOnce();
    store.create.mockResolvedValueOnce(stored(2, { note: "theirs" }));
    store.update.mockResolvedValue({ ok: true, item: entry({ id: "t9" }) });
    fill("Hours", "3");
    done();
    const dialog = await screen.findByRole("dialog");
    expect(store.update).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save mine over theirs" })
    );
    await waitFor(() => expect(store.update).toHaveBeenCalled());
    // Only what I changed; the note stays theirs.
    expect(store.update.mock.calls[0]![0]).toMatchObject({ version: 2 });
    expect(store.update.mock.calls[0]![1]).toEqual({ hours: "3" });
  });

  const saveMine = () =>
    screen.queryByRole("button", { name: "Save mine over theirs" });

  it("keeps what was typed before a second lost send", async () => {
    await lostOnce();
    store.create.mockResolvedValueOnce({
      ok: false,
      error: "Still no answer.",
      lostKey: "k1",
    });
    fill("Hours", "3");
    done();
    await screen.findByText(/Still no answer/);
    await screen.findByLabelText("Hours");
    store.create.mockResolvedValueOnce(stored(2, { hours: "5.00" }));
    store.update.mockResolvedValue({ ok: true, item: entry({ id: "t9" }) });
    done();
    await screen.findByRole("dialog");
    fireEvent.click(saveMine()!);
    await waitFor(() => expect(store.update).toHaveBeenCalled());
    expect(store.update.mock.calls[0]![1]).toEqual({ hours: "3" });
  });

  it("does not take task 1.10 for task 1.1", async () => {
    await lostOnce({ Task: "1.1" });
    store.create.mockResolvedValueOnce(stored(2, { task_number: "1.10" }));
    store.update.mockResolvedValue({ ok: true, item: entry({ id: "t9" }) });
    fill("Hours", "3");
    done();
    await screen.findByRole("dialog");
    fireEvent.click(saveMine()!);
    await waitFor(() => expect(store.update).toHaveBeenCalled());
    expect(store.update.mock.calls[0]![1]).toEqual({ hours: "3" });
  });

  it("offers only combining when mine would leave nobody's name", async () => {
    may.edit = { effort_entries: true, cost_entries: true };
    await lostOnce({ Who: "Ivo" });
    store.create.mockResolvedValueOnce(stored(2, { person: "Ivo" }));
    fill("Who", "");
    done();
    const dialog = await screen.findByRole("dialog");
    expect(saveMine()).toBeNull();
    expect(dialog.textContent).toContain("Say whose time this is.");
  });

  it("asks, too, when what was emptied is what they changed", async () => {
    await lostOnce({ "What was done": "mine" });
    store.create.mockResolvedValueOnce(stored(2, { note: "theirs" }));
    fill("What was done", "");
    done();
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("leaves a name emptied since to the server, and reopens when it kept the old one", async () => {
    may.edit = { effort_entries: true, cost_entries: true };
    await lostOnce({ Who: "Ivo" });
    store.create.mockImplementationOnce(async () => {
      const kept = stored(1, { person: "Ivo" });
      store.items = [...store.items, kept.item];
      return kept;
    });
    fill("Who", "");
    fill("Hours", "3");
    done();
    await screen.findByText(/Say whose time this is/);
    expect(
      ((await screen.findByLabelText("Hours")) as HTMLInputElement).value
    ).toBe("3");
    expect(store.update).not.toHaveBeenCalled();
  });

  it("sends nothing more for a name the server filled in", async () => {
    may.edit = { effort_entries: true, cost_entries: true };
    await lostOnce({ Who: "Ivo" });
    store.create.mockResolvedValueOnce(stored(1, { person: "Ann Example" }));
    fill("Who", "");
    done();
    await waitFor(() => expect(store.create).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByLabelText("Hours")).toBeNull());
    expect(screen.queryByText(/Say whose time/)).toBeNull();
    expect(store.update).not.toHaveBeenCalled();
  });

  it("lets go of a key the server calls spent", async () => {
    await lostOnce();
    store.create.mockResolvedValueOnce({
      ok: false,
      error: "Use a new key.",
      code: "idempotency_key_reused",
    });
    done();
    await screen.findByText(/Use a new key/);
    await screen.findByLabelText("Hours");
    store.create.mockResolvedValueOnce(stored(1));
    done();
    await waitFor(() => expect(store.create).toHaveBeenCalledTimes(3));
    expect(store.create.mock.calls[2]![1]).not.toHaveProperty("key");
  });

  it("gives a refused entry back, open, with what was typed", async () => {
    store.create.mockResolvedValueOnce({ ok: false, error: "Over 24 hours." });
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Add a time entry/ }));
    fill("Day", "2026-11-02");
    fill("Hours", "20");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Over 24 hours."
    );
    const hours = (await screen.findByLabelText("Hours")) as HTMLInputElement;
    expect(hours.value).toBe("20");
    fill("Hours", "2");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(store.create).toHaveBeenCalledTimes(2));
    expect(store.create.mock.calls[1]![0]).toMatchObject({ hours: "2" });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("gives a reader the entries and no controls", () => {
    may.edit = {};
    show();
    expect(screen.getByText("Login page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add|Edit|Paste/ })).toBeNull();
  });
});
