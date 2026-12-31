/** What a user is told about damaged storage: never to erase their work. */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  handleQuotaExceeded,
  handleStorageCorruption,
} from "@/lib/db/error-handler";
import { DBErrorHandler } from "./db-error-handler";

const said = vi.hoisted(() => [] as string[]);
vi.mock("sonner", () => {
  /** Takes every way on that a message offers, too. */
  const say = (
    title: string,
    options: {
      description?: string;
      action?: { label: string; onClick: () => void };
    }
  ) => {
    said.push([title, options.description, options.action?.label].join(" "));
    if (options.action?.label !== "Refresh") options.action?.onClick();
  };
  return { toast: { error: say, info: say, warning: say, success: say } };
});

beforeEach(() => {
  said.length = 0;
  vi.stubGlobal("indexedDB", {
    deleteDatabase: () => {
      const request = { error: new Error("no") } as {
        error: Error;
        onerror?: () => void;
      };
      queueMicrotask(() => request.onerror?.());
      return request;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const unreadable = async () => {
  const event = new Event("unhandledrejection", { cancelable: true });
  window.dispatchEvent(
    Object.assign(event, {
      reason: new Error("Internal error opening backing store"),
    })
  );
};

it.each([
  [
    "a recovery that failed",
    () => handleStorageCorruption("qontinui-page-state-db", "open"),
  ],
  ["a full disk", () => handleQuotaExceeded("qontinui-project-db", "write")],
  ["an error nobody caught", unreadable],
])("%s: warns against clearing the site's data", async (_name, happens) => {
  const { container } = render(<DBErrorHandler />);
  await act(async () => void (await happens()));
  const all = [...said, container.textContent].join("\n");
  expect(all).toContain("Do not clear this site's data");
  expect(all.replaceAll("Do not clear this site's data", "")).not.toMatch(
    /clear/i
  );
});
