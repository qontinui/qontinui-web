/**
 * What the Clauses button of a document opens. The overlord's two documents
 * have a page for their clauses: it writes what their entries need beside the
 * text (who changed them, when and why), and the clause dialog does not.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const row = (name: string) => ({
  id: name,
  kind: "policy",
  name,
  description: null,
  format: "markdown",
  default_source: null,
  current_version: 1,
  updated_by: null,
  updated_at: "2027-01-01T10:00:00Z",
});
const names = ["overlord-rules", "overlord-examples", "testing", "security"];
/** The documents whose text coord has not sent yet, each with its answer. */
const pending = new Map<string, () => void>();
vi.mock("@/services/service-factory", async () => {
  const { withVerbFetch } = await import("@/test/verbFetch");
  return {
    httpClient: withVerbFetch({
      get: async (url: unknown) => {
        const name = names.find((n) => String(url).endsWith(`/policy/${n}`));
        if (name === undefined) {
          return String(url).endsWith("/clauses")
            ? { clauses: [] }
            : { documents: names.map(row) };
        }
        await new Promise<void>((resolve) => pending.set(name, resolve));
        return { ...row(name), body: "", attrs: null };
      },
    }),
  };
});
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { PromptDocumentList } from "./PromptDocumentList";

const clauses = (name: string) =>
  screen.findByTestId(`doc-clauses-policy-${name}`);

describe("the Clauses button", () => {
  it("opens the page of the overlord's documents, and the dialog of any other", async () => {
    render(<PromptDocumentList />);

    expect(await clauses("overlord-rules")).toHaveAttribute(
      "href",
      "/admin/coord/overlord/rules"
    );
    expect(await clauses("overlord-examples")).toHaveAttribute(
      "href",
      "/admin/coord/overlord/training"
    );
    const other = await clauses("testing");
    expect(other.tagName).toBe("BUTTON");
    expect(other).toHaveAttribute("title", "Structured clauses");
  });

  it("shows the document you opened last, also when an earlier one comes late", async () => {
    render(<PromptDocumentList />);
    fireEvent.click(await clauses("testing"));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    fireEvent.click(await clauses("security"));

    for (const name of ["security", "testing"]) {
      await act(async () => pending.get(name)?.());
      expect(screen.getByRole("dialog")).toHaveAccessibleName(
        "Clauses — security"
      );
    }
  });
});
