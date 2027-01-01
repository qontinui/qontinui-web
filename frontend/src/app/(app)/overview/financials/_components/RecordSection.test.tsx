import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useMemo, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ENTRY_WRITABLE,
  arrangeEntries,
  entryRowProblem,
  entryTable,
  entryToRow,
  type EntryRow,
} from "../../_lib/costs";
import type { CostEntry } from "../../_lib/costs-api";
import { RecordSection } from "./RecordSection";

vi.mock("@/components/overview/editing/permissions", () => ({
  useResourceDescriptor: () => null,
}));
vi.mock("@/components/overview/editing/ChangeLogPanel", () => ({
  ChangeLogPanel: () => null,
}));

const entry = (id: string, incurred_on: string, description: string) =>
  ({
    id,
    version: 1,
    incurred_on,
    description,
    vendor: "",
    category_id: null,
    amount_micros: 1_000_000,
    currency: "EUR",
    quantity: 1,
    expects_delivery: false,
    received_on: null,
    order_ref: "",
    notes: "",
    recurring_cost_id: null,
    period_start: null,
    created_at: `${incurred_on}T00:00:00Z`,
    updated_at: `${incurred_on}T00:00:00Z`,
    created_by: null,
    updated_by: null,
  }) as CostEntry;

const table = entryTable([{ id: "hardware", name: "Hardware" }]);

function Harness({ initial }: { initial: CostEntry[] }) {
  const [records, setRecords] = useState(initial);
  return (
    <RecordSection<CostEntry, EntryRow>
      resource="cost_entries"
      table={table}
      records={records}
      toRow={entryToRow}
      writable={ENTRY_WRITABLE}
      toBody={(fields) => ({ ...fields })}
      label={(row) => row.description}
      describe={(row) => row.description}
      canEdit
      create={async (body) => {
        const item = entry(
          "new-1",
          String(body.incurred_on),
          String(body.description)
        );
        setRecords((all) => [...all, item]);
        return { ok: true, item };
      }}
      update={vi.fn()}
      remove={vi.fn()}
      drop={vi.fn()}
      replace={vi.fn()}
      onWritten={vi.fn()}
      uiBridgeId="t.entries"
      arrange={arrangeEntries}
      newRowFirst
    />
  );
}

const descriptions = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.textContent ?? "");

describe("RecordSection with newest-first entries", () => {
  const initial = [
    entry("a", "2026-01-10", "January"),
    entry("c", "2026-03-10", "March"),
    entry("b", "2026-02-10", "February"),
  ];

  it("lists the latest entry first by default", () => {
    render(<Harness initial={initial} />);
    const rows = descriptions();
    expect(rows[0]).toContain("March");
    expect(rows[2]).toContain("January");
  });

  it("lets a column sort override the default, and sorting back clears it", () => {
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole("button", { name: /^Date/ }));
    expect(descriptions()[0]).toContain("January");
    fireEvent.click(screen.getByRole("button", { name: /^Date/ }));
    expect(descriptions()[0]).toContain("March");
  });

  it("opens the add row under the buttons and pins the new entry at the top", async () => {
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a cost" }));
    expect(
      screen.getAllByRole("row")[1]?.querySelector("input, select")
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Date"), {
      target: { value: "2020-05-05" },
    });
    fireEvent.change(screen.getByLabelText("What"), {
      target: { value: "Ancient purchase" },
    });
    fireEvent.change(screen.getByLabelText("Amount, amount"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Amount, currency"), {
      target: { value: "EUR" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(descriptions()[0]).toContain("Ancient"));
    expect(descriptions()[1]).toContain("March");
  });
});

/**
 * A stand-in for the server: a write naming an old version is refused with
 * the stored copy. `peer` saves behind the page's back.
 */
function shared(initial: CostEntry[]) {
  const store = new Map(initial.map((e) => [e.id, e]));
  const sent: { id: string; version: number; patch: object }[] = [];
  const write = (id: string, patch: object) => {
    const was = store.get(id)!;
    const item = { ...was, ...patch, version: was.version + 1 };
    store.set(id, item);
    return item;
  };
  return { store, sent, write };
}

function SharedHarness({
  server,
  show = () => true,
  failing = false,
}: {
  server: ReturnType<typeof shared>;
  /** Every save is refused. */
  failing?: boolean;
  /** The page's category filter. */
  show?: (e: CostEntry) => boolean;
}) {
  const [records, setRecords] = useState([...server.store.values()]);
  const replace = (item: CostEntry) =>
    setRecords((all) => all.map((r) => (r.id === item.id ? item : r)));
  const shown = useMemo(() => records.filter(show), [records, show]);
  return (
    <RecordSection
      resource="cost_entries"
      table={table}
      records={shown}
      toRow={entryToRow}
      writable={ENTRY_WRITABLE}
      rowProblem={entryRowProblem}
      toBody={(fields) => ({ ...fields })}
      label={(row) => row.description}
      describe={(row) => JSON.stringify(row)}
      canEdit
      create={vi.fn()}
      update={async (current, patch) => {
        server.sent.push({ id: current.id, version: current.version, patch });
        if (failing) return { ok: false, error: "The server is down" };
        const stored = server.store.get(current.id)!;
        if (stored.version !== current.version) {
          replace(stored);
          return { ok: false, conflict: stored };
        }
        const item = server.write(current.id, patch);
        replace(item);
        return { ok: true, item };
      }}
      remove={vi.fn()}
      drop={vi.fn()}
      replace={replace}
      onWritten={vi.fn()}
      uiBridgeId="t.entries"
    />
  );
}

/** Opens the row reading `text`, changes the given fields, saves the row. */
function edit(text: string, changes: Record<string, string>) {
  const row = screen.getByText(text).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
  type(changes);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
}

function type(changes: Record<string, string>) {
  for (const [label, value] of Object.entries(changes))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const field = (label: string) =>
  (screen.getByLabelText(label) as HTMLInputElement).value;

const choose = async (name: string) =>
  fireEvent.click(await screen.findByRole("button", { name }));

describe("RecordSection when somebody else saved first", () => {
  const start = () => shared([entry("a", "2026-01-10", "Server")]);

  it("keeps a field only they changed when I save mine over theirs", async () => {
    const server = start();
    render(<SharedHarness server={server} />);
    server.write("a", { vendor: "Theirs Ltd" });
    edit("Server", { Notes: "my note" });
    await choose("Save mine over theirs");
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(server.sent[1]).toEqual({
      id: "a",
      version: 2,
      patch: { notes: "my note" },
    });
    expect(server.store.get("a")).toMatchObject({
      vendor: "Theirs Ltd",
      notes: "my note",
      version: 3,
    });
  });

  it("asks again, still keeping theirs, when overtaken a second time", async () => {
    const server = start();
    render(<SharedHarness server={server} />);
    server.write("a", { vendor: "Theirs Ltd" });
    edit("Server", { Notes: "my note" });
    await screen.findByRole("button", { name: "Save mine over theirs" });
    server.write("a", { order_ref: "PO-2" });
    await choose("Save mine over theirs");
    await waitFor(() => expect(server.sent).toHaveLength(2));
    await choose("Save mine over theirs");
    await waitFor(() => expect(server.store.get("a")!.version).toBe(4));
    expect(server.store.get("a")).toMatchObject({
      vendor: "Theirs Ltd",
      order_ref: "PO-2",
      notes: "my note",
    });
  });

  it("never puts my amount in their currency", async () => {
    const server = start();
    render(<SharedHarness server={server} />);
    server.write("a", { currency: "USD" });
    edit("Server", { "Amount, amount": "5" });
    await choose("Save mine over theirs");
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(server.sent[1]!.patch).toEqual({
      amount_micros: 5_000_000,
      currency: "EUR",
    });
  });

  it("offers only combining when mine over theirs would be refused", async () => {
    const server = shared([
      { ...entry("a", "2026-01-10", "Server"), expects_delivery: true },
    ]);
    render(<SharedHarness server={server} />);
    server.write("a", { expects_delivery: false });
    edit("Server", { Received: "2026-01-12" });
    await screen.findByRole("button", { name: "Combine them myself" });
    expect(
      screen.queryByRole("button", { name: "Save mine over theirs" })
    ).toBeNull();
  });

  it("reopens the row with my change on their version to combine", async () => {
    const server = start();
    render(<SharedHarness server={server} />);
    server.write("a", { vendor: "Theirs Ltd", notes: "their note" });
    edit("Server", { Notes: "my note" });
    await choose("Combine them myself");
    expect(field("Notes")).toBe("my note");
    expect(field("Paid to")).toBe("Theirs Ltd");
    expect(screen.getByRole("note").textContent).toContain(
      "Notes: yours my note · theirs their note"
    );
    type({ Notes: "both notes" });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(server.sent[1]).toEqual({
      id: "a",
      version: 2,
      patch: { notes: "both notes" },
    });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("keeps the combined row open, as typed, when it breaks a rule", async () => {
    const server = shared([
      { ...entry("a", "2026-01-10", "Server"), expects_delivery: true },
    ]);
    render(<SharedHarness server={server} />);
    server.write("a", { expects_delivery: false });
    edit("Server", { Received: "2026-01-12" });
    await choose("Combine them myself");
    type({ Notes: "typed while combining" });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "Only a delivered item has a “received” date"
    );
    expect(server.sent).toHaveLength(1);
    expect(screen.getByRole("note")).toBeTruthy();
    expect(field("Received")).toBe("2026-01-12");
    expect(field("Notes")).toBe("typed while combining");

    fireEvent.click(screen.getByLabelText("To be delivered"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(server.store.get("a")).toMatchObject({
        expects_delivery: true,
        received_on: "2026-01-12",
        notes: "typed while combining",
      })
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("forgets the broken rule when the combined row is cancelled", async () => {
    const server = shared([
      { ...entry("a", "2026-01-10", "Server"), expects_delivery: true },
    ]);
    render(<SharedHarness server={server} />);
    server.write("a", { expects_delivery: false });
    edit("Server", { Received: "2026-01-12" });
    await choose("Combine them myself");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("alert").textContent).toContain("received");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
    expect(server.sent).toHaveLength(1);
  });

  it("gives a refused change back, open, with what was typed", async () => {
    const server = start();
    render(<SharedHarness server={server} failing />);
    edit("Server", { Notes: "my note" });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The server is down"
    );
    const notes = (await screen.findByLabelText("Notes")) as HTMLInputElement;
    expect(notes.value).toBe("my note");
    // Sent again, it carries the same change.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(server.sent[1]!.patch).toEqual(server.sent[0]!.patch);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("moves focus to the note above the reopened row", async () => {
    const server = start();
    render(<SharedHarness server={server} />);
    server.write("a", { vendor: "Theirs Ltd" });
    edit("Server", { Notes: "my note" });
    await choose("Combine them myself");
    // The closing dialog settles focus in a timer of its own.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const note = screen.getByRole("note", {
      name: /is open with your changes/,
    });
    expect(document.activeElement).toBe(note);
  });

  it("still combines a row their change filtered out of the table", async () => {
    const server = start();
    const show = (e: CostEntry) => e.category_id === null;
    render(<SharedHarness server={server} show={show} />);
    server.write("a", { category_id: "hardware" });
    edit("Server", { Notes: "my note" });
    await choose("Combine them myself");
    expect(field("Notes")).toBe("my note");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(server.store.get("a")).toMatchObject({
        category_id: "hardware",
        notes: "my note",
      })
    );
  });
});
