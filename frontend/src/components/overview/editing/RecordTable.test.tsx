import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ParsedRoleRow } from "@/app/(app)/overview/_lib/csv";
import { ROLE_SCHEMA } from "./__fixtures__/estimate-schema";
import { RecordTable } from "./RecordTable";
import { ESTIMATE_ROLES } from "./registry";

/**
 * The record table edits a working copy: every change is handed to the
 * caller, typed changes as `edit` and pastes as `import`, and nothing the API
 * would refuse gets into it. For a reader the controls are absent.
 */

const rows: ParsedRoleRow[] = [
  {
    code: "DL",
    name: "Delivery lead",
    responsibility: "",
    day_rate_micros: 900_000_000,
    currency: "EUR",
    client_side: false,
  },
  {
    code: "BE",
    name: "Backend",
    responsibility: "",
    day_rate_micros: null,
    currency: null,
    client_side: true,
  },
];

function show(canEdit = true) {
  const onChange = vi.fn();
  render(
    <RecordTable
      table={ESTIMATE_ROLES}
      rows={rows}
      onChange={onChange}
      canEdit={canEdit}
      rowSchema={ROLE_SCHEMA}
      uiBridgeId="t.roles"
    />
  );
  return onChange;
}

describe("RecordTable", () => {
  it("shows a reader the rows and no controls at all", () => {
    show(false);
    expect(screen.getByText("Delivery lead")).toBeTruthy();
    expect(screen.getByText("not priced")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Add|Edit|Remove|Paste/ })
    ).toBeNull();
  });

  it("adds a row once it is valid, and says what is wrong until then", () => {
    const onChange = show();
    fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "QA" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("Role can't be empty.")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "Tester" },
    });
    fireEvent.change(screen.getByLabelText("Day rate, amount"), {
      target: { value: "620" },
    });
    fireEvent.change(screen.getByLabelText("Day rate, currency"), {
      target: { value: "eur" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onChange).toHaveBeenCalledWith(
      [
        ...rows,
        {
          code: "QA",
          name: "Tester",
          responsibility: "",
          day_rate_micros: 620_000_000,
          currency: "EUR",
          client_side: false,
        },
      ],
      "edit"
    );
  });

  it("refuses a second row with the same code", () => {
    const onChange = show();
    fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "BE" },
    });
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "Dup" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(
      screen.getByText("There is already a role with this code.")
    ).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("edits a row in place", () => {
    const onChange = show();
    const row = screen.getByText("Backend").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "Backend engineer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onChange).toHaveBeenCalledWith(
      [rows[0], { ...rows[1], name: "Backend engineer" }],
      "edit"
    );
  });

  it("removes a row only once that is confirmed", () => {
    const onChange = show();
    const row = screen.getByText("Delivery lead").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole("button", { name: "Keep" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    expect(onChange).toHaveBeenCalledWith([rows[1]], "edit");
  });

  it("sorts what it shows without reordering the rows", () => {
    const onChange = show();
    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    const codes = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]?.textContent);
    expect(codes).toEqual(["BE", "DL"]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("hands a paste over as an import", () => {
    const onChange = show();
    fireEvent.click(
      screen.getByRole("button", { name: "Paste from a spreadsheet" })
    );
    fireEvent.change(screen.getByLabelText("The pasted table"), {
      target: { value: "code,name\nOP,Platform" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read it" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Replace the roles with this one" })
    );
    expect(onChange).toHaveBeenCalledWith(
      [
        {
          code: "OP",
          name: "Platform",
          responsibility: "",
          day_rate_micros: null,
          currency: null,
          client_side: false,
        },
      ],
      "import"
    );
  });

  it("keeps a row being added when the rows are replaced", () => {
    const table = (shown: ParsedRoleRow[]) => (
      <RecordTable
        table={ESTIMATE_ROLES}
        rows={shown}
        onChange={vi.fn()}
        canEdit
        rowSchema={ROLE_SCHEMA}
        uiBridgeId="t.roles"
      />
    );
    const { rerender } = render(table(rows));
    fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "QA" },
    });
    rerender(table([rows[0]!]));
    expect((screen.getByLabelText("Code") as HTMLInputElement).value).toBe(
      "QA"
    );
  });

  it("drops an open edit when the rows are replaced underneath it", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <RecordTable
        table={ESTIMATE_ROLES}
        rows={rows}
        onChange={onChange}
        canEdit
        rowSchema={ROLE_SCHEMA}
        uiBridgeId="t.roles"
      />
    );
    const row = screen.getByText("Backend").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    rerender(
      <RecordTable
        table={ESTIMATE_ROLES}
        rows={[rows[0]!]}
        onChange={onChange}
        canEdit
        rowSchema={ROLE_SCHEMA}
        uiBridgeId="t.roles"
      />
    );
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reopens a row holding a combined copy, even as the rows change", () => {
    const onChange = vi.fn();
    const props = {
      table: ESTIMATE_ROLES,
      onChange,
      canEdit: true,
      rowSchema: ROLE_SCHEMA,
      uiBridgeId: "t.roles",
    };
    const { rerender } = render(<RecordTable {...props} rows={rows} />);
    const next = [...rows];
    const at = next.findIndex((r) => r.name === "Backend");
    rerender(
      <RecordTable
        {...props}
        rows={next}
        reopen={{ at, row: { ...next[at]!, name: "Combined" } }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const [written, how] = onChange.mock.calls[0]!;
    expect(how).toBe("edit");
    expect(written[at]).toEqual({ ...next[at], name: "Combined" });
  });

  describe("order and where a new row opens", () => {
    const bodyRows = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.textContent ?? "");

    it("shows rows in the order given until a column is sorted", () => {
      show();
      expect(bodyRows()[0]).toContain("Delivery lead");
      fireEvent.click(screen.getByRole("button", { name: /^Code/ }));
      expect(bodyRows()[0]).toContain("Backend");
      fireEvent.click(screen.getByRole("button", { name: /^Code/ }));
      expect(bodyRows()[0]).toContain("Delivery lead");
    });

    it("opens the add row last by default and first with newRowFirst", () => {
      const { unmount } = render(
        <RecordTable
          table={ESTIMATE_ROLES}
          rows={rows}
          onChange={vi.fn()}
          canEdit
          rowSchema={ROLE_SCHEMA}
          uiBridgeId="t.default"
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
      let all = screen.getAllByRole("row");
      expect(
        within(all[all.length - 1] as HTMLElement).getByLabelText("Code")
      ).toBeTruthy();
      unmount();

      render(
        <RecordTable
          table={ESTIMATE_ROLES}
          rows={rows}
          onChange={vi.fn()}
          canEdit
          rowSchema={ROLE_SCHEMA}
          uiBridgeId="t.first"
          newRowFirst
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
      all = screen.getAllByRole("row");
      expect(within(all[1] as HTMLElement).getByLabelText("Code")).toBeTruthy();
    });
  });

  describe("rows and fields a viewer can't change", () => {
    const table = {
      ...ESTIMATE_ROLES,
      identity: [],
      fields: ESTIMATE_ROLES.fields.map((f) =>
        f.field === "name" ? { ...f, readOnly: true, emptyLabel: "You" } : f
      ),
    } as typeof ESTIMATE_ROLES;
    const showOwn = () => {
      const onChange = vi.fn();
      render(
        <RecordTable
          table={table}
          rows={rows}
          onChange={onChange}
          canEdit
          rowEditable={(row) => row.code === "DL"}
          rowSchema={ROLE_SCHEMA}
          uiBridgeId="t.roles"
        />
      );
      return onChange;
    };
    const rowOf = (text: string) => screen.getByText(text).closest("tr")!;

    it("puts controls only on the rows that may change", () => {
      showOwn();
      expect(
        within(rowOf("Delivery lead")).getByRole("button", { name: "Edit" })
      ).toBeTruthy();
      expect(within(rowOf("Backend")).queryByRole("button")).toBeNull();
    });

    it("shows a read-only value in the editor and sends it back as it was", () => {
      const onChange = showOwn();
      fireEvent.click(
        within(rowOf("Delivery lead")).getByRole("button", { name: "Edit" })
      );
      expect(screen.queryByLabelText("Role")).toBeNull();
      expect(screen.getByText("Delivery lead")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Code"), {
        target: { value: "PM" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(onChange.mock.calls[0]![0][0]).toEqual({ ...rows[0], code: "PM" });
    });

    it("takes a second row like the first when rows may repeat", () => {
      const onChange = showOwn();
      fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
      expect(screen.getByText("You")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Code"), {
        target: { value: "DL" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0]![0]).toHaveLength(3);
    });
  });
});
