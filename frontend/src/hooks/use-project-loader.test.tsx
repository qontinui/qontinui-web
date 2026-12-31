/** What a load does to a page that stands for it with a fallback. */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LoadingContext } from "@/lib/project";
import { useProjectLoader } from "./use-project-loader";

const h = vi.hoisted(() => ({
  loaded: null as string | null,
  context: { state: "idle", projectId: null } as Record<string, unknown>,
  tell: new Set<(context: never) => void>(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("project=p1"),
}));
vi.mock("@/stores/automation", () => ({
  useAutomationStore: () => "p1",
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/lib/project", () => {
  const loader = {
    load: vi.fn(),
    getContext: () => h.context,
    getLoadedProjectId: () => h.loaded,
    subscribe: (listener: (context: never) => void) => {
      h.tell.add(listener);
      return () => h.tell.delete(listener);
    },
  };
  return { getProjectLoader: () => loader };
});

const become = (
  state: LoadingContext["state"],
  projectId: string,
  loaded: string | null
) =>
  act(() => {
    h.loaded = loaded;
    h.context = { state, projectId };
    h.tell.forEach((listener) => listener(h.context as never));
  });

function Dialog() {
  const [name, setName] = useState("");
  return (
    <input
      aria-label="name"
      value={name}
      onChange={(event) => setName(event.target.value)}
    />
  );
}
function Page() {
  const { isLoading } = useProjectLoader();
  return isLoading ? <p>Loading</p> : <Dialog />;
}

beforeEach(() => {
  h.loaded = null;
  h.context = { state: "idle", projectId: null };
});
afterEach(cleanup);

it("what is typed in a dialog survives a colleague's save", () => {
  render(<Page />);
  become("fetching", "p1", null);
  expect(screen.getByText("Loading")).toBeDefined();
  become("loaded", "p1", "p1");
  fireEvent.change(screen.getByLabelText("name"), {
    target: { value: "half typed" },
  });
  for (const state of ["validating", "fetching", "hydrating", "loaded"]) {
    become(state as LoadingContext["state"], "p1", "p1");
    expect(screen.getByLabelText("name")).toHaveValue("half typed");
  }
});

it("another project's page is not shown until it is there", () => {
  h.loaded = "p1";
  render(<Page />);
  become("fetching", "p2", "p1");
  expect(screen.getByText("Loading")).toBeDefined();
  become("loaded", "p2", "p2");
  expect(screen.getByLabelText("name")).toHaveValue("");
});
