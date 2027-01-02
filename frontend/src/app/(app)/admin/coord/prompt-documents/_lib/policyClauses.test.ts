import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listPromptDocumentClauses: vi.fn(),
  fetchPromptDocument: vi.fn(),
}));
vi.mock("@/lib/api/operations/coordPromptDocuments", () => api);

import { readClauses } from "./policyClauses";

const PIN = { tenant: "t-page" };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.listPromptDocumentClauses.mockResolvedValue({ clauses: [] });
});

describe("readClauses", () => {
  it("knows a policy that is only text, and reads both parts in one project", async () => {
    api.fetchPromptDocument.mockResolvedValue({ body: "Ask first." });
    expect(await readClauses("policy", "testing", PIN)).toEqual({
      clauses: [],
      textOnly: true,
    });
    for (const fn of Object.values(api)) {
      expect(fn).toHaveBeenCalledWith("policy", "testing", PIN);
    }
  });

  it("lets a policy begin with a clause where no text is lost", async () => {
    api.fetchPromptDocument.mockResolvedValue({
      body: "Read this first.",
      attrs: { preamble: "Read this first." },
    });
    expect(await readClauses("policy", "testing", PIN)).toMatchObject({
      textOnly: false,
    });
  });

  it("does not guess when the text cannot be read", async () => {
    api.fetchPromptDocument.mockRejectedValue(new Error("no answer"));
    await expect(readClauses("policy", "testing", PIN)).rejects.toThrow(
      "no answer"
    );
  });

  it("needs no text where there are clauses", async () => {
    api.listPromptDocumentClauses.mockResolvedValue({
      clauses: [{ clause_id: "first", position: 0 }],
    });
    expect(await readClauses("policy", "testing", PIN)).toMatchObject({
      clauses: [{ clause_id: "first" }],
      textOnly: false,
    });
    expect(api.fetchPromptDocument).not.toHaveBeenCalled();
  });
});
