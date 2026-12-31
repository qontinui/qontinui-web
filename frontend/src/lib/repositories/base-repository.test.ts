import { expect, it, vi } from "vitest";
import { screenshotDB } from "@/lib/screenshot-db";
import { workflowRepository } from "./workflow-repository";

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getProjectDBConnection: () => Promise.reject(new Error("blocked")),
  withRetry: (operation: () => unknown) => operation(),
}));

it("rows that cannot be read are not reported as none", async () => {
  await expect(workflowRepository.getByProject("P")).rejects.toThrow("blocked");
  // jsdom has no IndexedDB.
  await expect(screenshotDB.getByProject("P")).rejects.toThrow();
});
