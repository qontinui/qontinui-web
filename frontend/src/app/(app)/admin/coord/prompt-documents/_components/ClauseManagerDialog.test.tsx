/**
 * ClauseManagerDialog — the category default-tier editor reads the saved value
 * off the document's `attrs` (get-one shape; list summaries never carry it).
 *
 * Regression for the `attrs` read-path defect (plan
 * `2026-07-24-prompt-document-attrs-read-and-write-both-broken.md`): coord
 * historically never returned `attrs`, so the tier dropdown rendered empty on
 * every open even after a successful save. These tests pin the frontend half:
 * a `document` prop that DOES carry `attrs.default_tier` must render that tier
 * (and count as not-dirty, so Save stays disabled until the operator changes
 * it), and a document without attrs renders the "None"/inherit choice.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import userEvent from "@testing-library/user-event";
import { sectionRenderer, testPageGuard } from "../__fixtures__/pageWriteGuard";

const getMock = vi.fn();
const patchMock = vi.fn();
const postMock = vi.fn();

vi.mock("@/services/service-factory", async () => {
  const { withVerbFetch } = await import("@/test/verbFetch");
  return {
    httpClient: withVerbFetch({
      get: (...args: unknown[]) => getMock(...args),
      patch: (...args: unknown[]) => patchMock(...args),
      post: (...args: unknown[]) => postMock(...args),
      delete: vi.fn(),
    }),
  };
});
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
// jsdom sends no trusted click, and the real button takes no other.
vi.mock("@/components/ui/destructive-button", () => ({
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

import { ClauseManagerDialog } from "./ClauseManagerDialog";
import type { PromptDocument } from "../types";

// A section mounted on its own, under a test page guard: the hooks it uses
// require one. It answers as the page's provider does once the page's
// project is known: a write is allowed, and pinned to that project
// (`__fixtures__`). Not the fixture's default, which has no pin and so
// refuses every write before it is sent: under it, "sends no clause write"
// would hold whatever the dialog did.
const renderSection = sectionRenderer(
  testPageGuard({ pin: { tenant: "t-bravo" } })
);

function doc(attrs: PromptDocument["attrs"]): PromptDocument {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    tenant_id: "22222222-2222-2222-2222-222222222222",
    kind: "policy",
    name: "engineering-priorities",
    description: "Engineering Priorities",
    body: "Prefer the stronger design.",
    format: "markdown",
    default_source: "prompt_doc/policy/engineering-priorities/v1",
    current_version: 3,
    updated_by: "editor@example.com",
    updated_at: "2026-07-24T00:00:00Z",
    attrs,
  };
}

/** Coord's side: the clause list as the test sets it, and the document itself. */
function serve(document: PromptDocument, clauses: unknown[] = []) {
  getMock.mockImplementation(async (url: string) =>
    url.endsWith("/clauses") ? clauses : document
  );
}

const dialogOf = (document: PromptDocument) => (
  <ClauseManagerDialog
    open
    onOpenChange={vi.fn()}
    document={document}
    loadingBody={false}
    onDocsReload={vi.fn()}
  />
);

function renderDialog(document: PromptDocument, clauses?: unknown[]) {
  serve(document, clauses);
  return renderSection(dialogOf(document));
}

describe("ClauseManagerDialog category default tier", () => {
  beforeEach(() => {
    getMock.mockReset();
    patchMock.mockReset();
  });

  it("renders a previously saved default_tier from document.attrs", async () => {
    renderDialog(doc({ default_tier: "ask-first" }));

    // Let the clause fetch settle so no state update lands outside act.
    await screen.findByText(/No clauses yet/i);

    expect(screen.getByTestId("category-default-tier")).toHaveTextContent(
      "ask-first"
    );
    // The rendered value equals the saved value — nothing dirty to save yet.
    expect(screen.getByTestId("category-default-tier-save")).toBeDisabled();
  });

  it("renders the inherit choice (None) when the document has no attrs", async () => {
    renderDialog(doc(null));

    await screen.findByText(/No clauses yet/i);

    expect(screen.getByTestId("category-default-tier")).toHaveTextContent(
      "None"
    );
    expect(screen.getByTestId("category-default-tier-save")).toBeDisabled();
  });

  it("explains the saved tier in plain language for non-technical operators", async () => {
    renderDialog(doc({ default_tier: "ask-first" }));

    await screen.findByText(/No clauses yet/i);

    // The bare `ask-first` token is never shown without its meaning.
    expect(screen.getByText(/act only once you approve/i)).toBeInTheDocument();
  });

  it("says no default is set when the document has no tier", async () => {
    renderDialog(doc(null));

    await screen.findByText(/No clauses yet/i);

    expect(
      screen.getByText(/each rule uses only its own setting/i)
    ).toBeInTheDocument();
  });

  it("keeps a preamble that somebody changed while the dialog was open", async () => {
    patchMock.mockResolvedValue({});
    renderDialog(doc({ default_tier: "ask-first", preamble: "Old." }));
    await screen.findByText(/No clauses yet/i);
    getMock.mockResolvedValue(
      doc({ default_tier: "ask-first", preamble: "New." })
    );
    const user = userEvent.setup();
    await user.click(screen.getByTestId("category-default-tier"));
    await user.click(screen.getByRole("option", { name: "never" }));
    await user.click(screen.getByTestId("category-default-tier-save"));
    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith(expect.any(String), {
        attrs: { default_tier: "never", preamble: "New." },
      })
    );
  });

  it("saves nothing over a tier that somebody else set meanwhile", async () => {
    renderDialog(doc({ default_tier: "ask-first" }));
    await screen.findByText(/No clauses yet/i);
    getMock.mockResolvedValue(doc({ default_tier: "never" }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("category-default-tier"));
    await user.click(screen.getByRole("option", { name: "proceed" }));
    await user.click(screen.getByTestId("category-default-tier-save"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("somebody set the default tier to never")
      )
    );
    expect(patchMock).not.toHaveBeenCalled();
  });

  it("can set the tier back after it was saved", async () => {
    patchMock.mockResolvedValue({});
    renderDialog(doc({ default_tier: "ask-first", preamble: "Read this." }));
    await screen.findByText(/No clauses yet/i);
    const user = userEvent.setup();
    for (const tier of ["never", "ask-first"]) {
      await user.click(screen.getByTestId("category-default-tier"));
      await user.click(screen.getByRole("option", { name: tier }));
      await user.click(screen.getByTestId("category-default-tier-save"));
      expect(patchMock).toHaveBeenLastCalledWith(expect.any(String), {
        attrs: { default_tier: tier, preamble: "Read this." },
      });
    }
  });
});

const LABELLED = {
  clause_id: "labelled-rule",
  category: "planning-and-scope",
  status: "active",
  tier: "ask-first",
  trigger: "when asked",
  action: "do the thing",
  bounds: "",
  escalate_if: "",
  anti_triggers: [],
  depends_on: [],
  links: [],
  position: 0,
  source: null,
};

describe("ClauseManagerDialog and what coord would do with a write", () => {
  beforeEach(() => {
    getMock.mockReset();
    patchMock.mockReset();
  });

  it("offers no first clause for a policy that is only text, and says why", async () => {
    renderDialog(doc(null));

    const why = await screen.findByText(
      /text that its first clause would erase/
    );
    expect(why).toHaveTextContent("Change the text instead");
    expect(screen.getByTestId("clause-new")).toBeDisabled();
    expect(screen.getByTestId("clause-import-open")).toBeDisabled();
    expect(screen.getByTestId("clause-new")).toHaveAccessibleDescription(
      /text that its first clause would erase/
    );
  });

  it("says why, and lists no clause, when the clauses went while you wrote one", async () => {
    renderDialog(doc(null), [LABELLED]);
    fireEvent.click(await screen.findByTestId("clause-new"));
    for (const [field, value] of [
      ["clause-id", "new-rule"],
      ["clause-trigger", "when asked"],
      ["clause-action", "do it"],
    ] as const) {
      fireEvent.change(screen.getByTestId(field), { target: { value } });
    }
    serve(doc(null), []);
    await userEvent.click(screen.getByTestId("clause-save"));

    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("clause-new")).toBeDisabled();
    expect(screen.getByTestId("clause-new")).toHaveAccessibleDescription(
      /text that its first clause would erase/
    );
    expect(screen.queryByTestId("clause-row-labelled-rule")).toBeNull();
    // What you wrote is still there.
    expect(screen.getByTestId("clause-action")).toHaveValue("do it");
  });

  it("offers one for a policy without a text, and for one that has clauses", async () => {
    renderDialog({ ...doc(null), body: "" });
    await screen.findByText(/Add one, or import/);
    expect(screen.getByTestId("clause-new")).toBeEnabled();
    cleanup();

    renderDialog(doc(null), [LABELLED]);
    await screen.findByTestId("clause-row-labelled-rule");
    expect(screen.getByTestId("clause-new")).toBeEnabled();
  });

  it("says before a delete that an earlier version keeps the clause", async () => {
    renderDialog(doc(null), [LABELLED]);
    await screen.findByTestId("clause-row-labelled-rule");
    fireEvent.click(screen.getByTitle("Delete clause"));

    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent(
      "labelled-rule goes out of the policy, and agents no longer follow it."
    );
    expect(question).toHaveTextContent(
      "An earlier version of this document keeps its text"
    );
  });
});

describe("ClauseManagerDialog when another document is opened", () => {
  const first = doc(null);
  const other = { ...doc(null), id: "other", description: "Testing" };

  beforeEach(() => {
    getMock.mockReset();
  });

  it("lists no clause of the first when those of the other cannot be read", async () => {
    const { rerender } = renderDialog(first, [LABELLED]);
    await screen.findByTestId("clause-row-labelled-rule");

    getMock.mockResolvedValue({ clauses: [], degraded: "no table yet" });
    rerender(dialogOf(other));

    expect(
      await screen.findByText("Couldn't load clauses: no table yet")
    ).toBeVisible();
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Clauses — Testing"
    );
    expect(screen.queryByTestId("clause-row-labelled-rule")).toBeNull();
    expect(screen.queryByText("0 clauses")).toBeNull();
  });

  it("drops an answer about the first that comes late", async () => {
    let answerLate: (clauses: unknown[]) => void = () => {};
    getMock.mockReturnValue(
      new Promise((resolve) => {
        answerLate = resolve;
      })
    );
    const { rerender } = renderSection(dialogOf(first));

    serve(other, [{ ...LABELLED, clause_id: "rule-of-the-other" }]);
    rerender(dialogOf(other));
    await screen.findByTestId("clause-row-rule-of-the-other");
    await act(async () => answerLate([LABELLED]));

    expect(screen.getByText("1 clause")).toBeVisible();
    expect(screen.queryByTestId("clause-row-labelled-rule")).toBeNull();
  });
});

describe("ClauseManagerDialog raw (verbatim-body) clauses", () => {
  const rawBody =
    "## clause: finish-to-zero\n\nYour assignment includes its follow-ups.";

  const rawClause = {
    clause_id: "finish-to-zero",
    category: "planning-and-scope",
    // coord's import seed default — a raw body never sets status.
    status: "proposed",
    tier: null,
    trigger: "",
    action: "",
    bounds: "",
    escalate_if: "",
    anti_triggers: [],
    depends_on: [],
    links: [],
    position: 0,
    source: null,
    body: rawBody,
  };

  beforeEach(() => {
    getMock.mockReset();
    patchMock.mockReset();
  });

  it("marks the row verbatim and summarises it from the body", async () => {
    renderDialog(doc(null), [rawClause]);

    const row = await screen.findByTestId("clause-row-finish-to-zero");
    expect(row).toHaveTextContent("verbatim");
    expect(row).toHaveTextContent("Your assignment includes its follow-ups.");
  });

  it("does not show the placeholder lifecycle status on a raw row", async () => {
    renderDialog(doc(null), [rawClause]);

    const row = await screen.findByTestId("clause-row-finish-to-zero");
    expect(row).not.toHaveTextContent("proposed");
  });

  it("opens a read-only view instead of the labelled editor", async () => {
    renderDialog(doc(null), [rawClause]);

    await screen.findByTestId("clause-row-finish-to-zero");
    fireEvent.click(screen.getByRole("button", { name: "View clause" }));

    expect(await screen.findByTestId("clause-raw-body")).toHaveTextContent(
      "Your assignment includes its follow-ups."
    );
    expect(screen.queryByTestId("clause-editor")).not.toBeInTheDocument();
    expect(screen.queryByTestId("clause-save")).not.toBeInTheDocument();
    expect(patchMock).not.toHaveBeenCalled();
  });

  it("keeps the labelled editor for a clause from a coord that sends no body", async () => {
    renderDialog(doc(null), [LABELLED]);

    const row = await screen.findByTestId("clause-row-labelled-rule");
    expect(row).toHaveTextContent("ask-first");
    expect(row).toHaveTextContent("active");
    expect(row).not.toHaveTextContent("verbatim");
    fireEvent.click(screen.getByRole("button", { name: "Edit clause" }));
    expect(await screen.findByTestId("clause-editor")).toBeInTheDocument();
    expect(screen.queryByTestId("clause-raw-view")).not.toBeInTheDocument();
  });
});
