/**
 * `useClauses`' write guard. The hook is always under the prompt-documents
 * page's provider, and takes the page's guard and pin from it:
 *
 * - A clause write is sent only when the page's guard allows it. Answering
 *   `false` sends NOTHING and reports failure.
 * - What is sent goes in the page's pin.
 * - Outside the provider the hook throws: there is no unguarded mode.
 *
 * It also refuses two writes that coord would take and that do not do what the
 * person means: the first clause of a policy that is only text, which replaces
 * that text, and taking a clause's tier away, which coord leaves out.
 *
 * Each test mounts it under a test page guard (`__fixtures__/pageWriteGuard`),
 * standing in for the page's provider.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({
  createPromptDocumentClause: vi.fn(),
  updatePromptDocumentClause: vi.fn(),
  deletePromptDocumentClause: vi.fn(),
  reorderPromptDocumentClauses: vi.fn(),
  updatePromptDocumentAttrs: vi.fn(),
  listPromptDocumentClauses: vi.fn(),
  fetchPromptDocument: vi.fn(),
}));
vi.mock("@/lib/api/operations/coordPromptDocuments", () => api);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { toast } from "sonner";
import { useClauses } from "./useClauses";
import { testPageGuard, withPageGuard } from "../__fixtures__/pageWriteGuard";

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.listPromptDocumentClauses.mockResolvedValue({ clauses: [] });
  api.fetchPromptDocument.mockResolvedValue({ body: "" });
  vi.mocked(toast.error).mockClear();
  for (const fn of [
    api.createPromptDocumentClause,
    api.updatePromptDocumentClause,
    api.deletePromptDocumentClause,
    api.reorderPromptDocumentClauses,
    api.updatePromptDocumentAttrs,
  ]) {
    fn.mockResolvedValue({});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const writes = [
  api.createPromptDocumentClause,
  api.updatePromptDocumentClause,
  api.deletePromptDocumentClause,
  api.reorderPromptDocumentClauses,
  api.updatePromptDocumentAttrs,
];

/** The page's side: its guard, and the pin it hands down. */
type Page = { writeAllowed?: () => boolean; pin?: { tenant: string } };

function mount(page: Page) {
  const guard = testPageGuard(page);
  return renderHook(() => useClauses("policy", "testing"), {
    wrapper: withPageGuard(guard),
  });
}

/** Every write the hook makes, each once; what each answered. */
async function writeEveryWay(
  result: ReturnType<typeof mount>["result"]
): Promise<unknown[]> {
  let outcomes: unknown[] = [];
  await act(async () => {
    outcomes = [
      await result.current.createClause({ clause_id: "x" } as never),
      await result.current.updateClause("x", {} as never),
      await result.current.deleteClause("x"),
      await result.current.reorderClauses(["x"]),
      await result.current.importCandidates([{ clause_id: "x" } as never]),
      await result.current.saveDefaultTier(null, null),
    ];
  });
  return outcomes;
}

describe("useClauses write guard", () => {
  it("sends nothing while the page's guard answers false", async () => {
    const { result } = mount({ writeAllowed: () => false });

    const outcomes = await writeEveryWay(result);

    expect(outcomes).toEqual([false, false, false, false, 0, false]);
    for (const fn of writes) expect(fn).not.toHaveBeenCalled();
  });

  it("writes when the page's guard allows, in the page's pin", async () => {
    const { result } = mount({
      writeAllowed: () => true,
      pin: { tenant: "t-b" },
    });

    await act(async () => {
      await result.current.deleteClause("x");
    });

    expect(api.deletePromptDocumentClause).toHaveBeenCalledWith(
      "policy",
      "testing",
      "x",
      { tenant: "t-b" }
    );
  });

  it("stops an import part-way when the guard turns false between creates", async () => {
    // Another tab switches project while the first create is in flight.
    let allowed = true;
    api.createPromptDocumentClause.mockImplementation(async () => {
      allowed = false;
      return {};
    });
    const { result } = mount({ writeAllowed: () => allowed });
    await waitFor(() =>
      expect(api.listPromptDocumentClauses).toHaveBeenCalledTimes(1)
    );
    let created = -1;
    await act(async () => {
      created = await result.current.importCandidates([
        { clause_id: "a" } as never,
        { clause_id: "b" } as never,
        { clause_id: "c" } as never,
      ]);
    });
    expect(created).toBe(1);
    expect(api.createPromptDocumentClause).toHaveBeenCalledTimes(1);
    // The page has no pin, so the refused run does not re-read the list after
    // its one look before the first create: the read would be served by the
    // other project.
    expect(api.listPromptDocumentClauses).toHaveBeenCalledTimes(2);
  });

  it("re-reads, in the page's pin, after an import stopped part-way", async () => {
    let allowed = true;
    api.createPromptDocumentClause.mockImplementation(async () => {
      allowed = false;
      return {};
    });
    const { result } = mount({
      writeAllowed: () => allowed,
      pin: { tenant: "t-b" },
    });
    await waitFor(() =>
      expect(api.listPromptDocumentClauses).toHaveBeenCalledTimes(1)
    );
    await act(async () => {
      await result.current.importCandidates([
        { clause_id: "a" } as never,
        { clause_id: "b" } as never,
      ]);
    });
    expect(api.createPromptDocumentClause).toHaveBeenCalledTimes(1);
    // Pinned, the re-read cannot be served by the other project, so it is
    // taken after the look before the first create: the list shows what the
    // run created before it stopped.
    expect(api.listPromptDocumentClauses).toHaveBeenCalledTimes(3);
    expect(api.listPromptDocumentClauses).toHaveBeenLastCalledWith(
      "policy",
      "testing",
      { tenant: "t-b" }
    );
  });

  it("asks the page's guard once more after it looked at the policy", async () => {
    // Another tab switches project while the policy is being read.
    let allowed = true;
    const { result } = mount({
      writeAllowed: () => allowed,
      pin: { tenant: "t-b" },
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    api.fetchPromptDocument.mockImplementation(async () => {
      allowed = false;
      return { body: "" };
    });
    let created: unknown;
    await act(async () => {
      created = await result.current.createClause({ clause_id: "x" } as never);
    });
    expect(created).toBe(false);
    expect(allowed).toBe(false);
    expect(api.createPromptDocumentClause).not.toHaveBeenCalled();
  });

  it("throws outside the page's provider rather than writing unguarded", () => {
    // React reports the render error it rethrows; that report is not under test.
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => renderHook(() => useClauses("policy", "testing"))).toThrow(
      /PageWriteGuardProvider/
    );
  });
});

const PAGE: Page = { writeAllowed: () => true, pin: { tenant: "t-b" } };
const NEW_CLAUSE = { clause_id: "x" } as never;

describe("useClauses on a policy that is only text", () => {
  beforeEach(() => {
    api.fetchPromptDocument.mockResolvedValue({
      body: "Prefer the stronger design.",
    });
  });

  it("adds no first clause, neither one nor imported ones, and says why", async () => {
    const { result } = mount(PAGE);
    await waitFor(() => expect(result.current.textOnly).toBe(true));

    let outcomes: unknown[] = [];
    await act(async () => {
      outcomes = [
        await result.current.createClause(NEW_CLAUSE),
        await result.current.importCandidates([NEW_CLAUSE]),
      ];
    });

    expect(outcomes).toEqual([false, 0]);
    expect(api.createPromptDocumentClause).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith(
      "Nothing was added. This policy has text that its first clause would erase."
    );
  });

  it("looks anew before it adds: the clauses may have gone since the list was read", async () => {
    api.listPromptDocumentClauses.mockResolvedValueOnce({
      clauses: [{ clause_id: "first", position: 0 }],
    });
    const { result } = mount(PAGE);
    await waitFor(() => expect(result.current.clauses).toHaveLength(1));
    expect(result.current.textOnly).toBe(false);

    await act(async () => {
      await result.current.createClause(NEW_CLAUSE);
    });

    expect(api.createPromptDocumentClause).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ clauses: [], textOnly: true });
    // It looks where it would add, whatever project another tab has chosen.
    for (const read of [
      api.listPromptDocumentClauses,
      api.fetchPromptDocument,
    ]) {
      expect(read).toHaveBeenLastCalledWith("policy", "testing", PAGE.pin);
    }
  });

  it("adds nothing when the text cannot be read", async () => {
    api.fetchPromptDocument.mockRejectedValue(new Error("no answer"));
    const { result } = mount(PAGE);

    await act(async () => {
      await result.current.createClause(NEW_CLAUSE);
    });

    expect(api.createPromptDocumentClause).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Nothing was added: the policy could not be read first. no answer"
    );
  });

  it("adds one to a policy that has clauses, without reading its text", async () => {
    api.listPromptDocumentClauses.mockResolvedValue({
      clauses: [{ clause_id: "first", position: 0 }],
    });
    const { result } = mount(PAGE);

    await act(async () => {
      await result.current.createClause(NEW_CLAUSE);
    });

    expect(api.createPromptDocumentClause).toHaveBeenCalledTimes(1);
    expect(api.fetchPromptDocument).not.toHaveBeenCalled();
  });
});

describe("useClauses and the tier of a clause", () => {
  async function save(stored: string | null, tier: string | null) {
    api.listPromptDocumentClauses.mockResolvedValue({
      clauses: [{ clause_id: "first", position: 0, tier: stored }],
    });
    const { result } = mount(PAGE);
    await waitFor(() => expect(result.current.clauses).toHaveLength(1));
    let saved: unknown;
    await act(async () => {
      saved = await result.current.updateClause("first", { tier } as never);
    });
    return saved;
  }

  it("does not report a tier as taken away, because coord would keep it", async () => {
    expect(await save("ask-first", null)).toBe(false);
    expect(api.updatePromptDocumentClause).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Nothing was saved. A clause that has a tier cannot go back to “Inherit”. Choose another tier."
    );
  });

  it("saves another tier, and a clause that never had one", async () => {
    expect(await save("ask-first", "proceed")).toBe(true);
    expect(await save(null, null)).toBe(true);
    expect(api.updatePromptDocumentClause).toHaveBeenCalledTimes(2);
  });
});
