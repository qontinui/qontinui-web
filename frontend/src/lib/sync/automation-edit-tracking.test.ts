/**
 * From an edit in the store to the server and back: the real store, loader,
 * coordinator and HTTP client, against a server that checks versions as the
 * API does. Only IndexedDB is replaced (jsdom has none).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWebSocket } from "./fake-web-socket";
import type { Configuration, ProjectCopy } from "./local-copy";
// Loaded with the file, so that the first test does not wait for the whole graph
// to be transformed. Each test then gets its own copies (`newPage`).
import "@/lib/project";
import "@/services/service-factory";

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";

const disk = vi.hoisted(() => ({
  copies: new Map<string, unknown>(),
  rows: {} as Record<string, unknown[]>,
  dropped: new Map<string, unknown>(),
  writable: true,
}));

vi.mock("./local-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./local-copy")>()),
  readProjectCopy: async (id: string) =>
    structuredClone(disk.copies.get(id) ?? null),
  writeProjectCopy: async (copy: ProjectCopy) => {
    if (!disk.writable) throw new Error("quota exceeded");
    disk.copies.set(copy.projectId, structuredClone(copy));
  },
}));
vi.mock("./dropped-versions", () => ({
  writeDroppedVersion: async (dropped: { projectId: string }) => {
    const id = `${dropped.projectId}:${disk.dropped.size}`;
    disk.dropped.set(id, structuredClone({ ...dropped, id }));
    return id;
  },
  readDroppedVersion: async (id: string) =>
    structuredClone(disk.dropped.get(id) ?? null),
}));
vi.mock("@/stores/automation/middleware/persistence", () => ({
  hydrateFromIndexedDB: async () => structuredClone(disk.rows),
}));
vi.mock("@/lib/repositories", () => {
  const repository = {
    add: async () => undefined,
    deleteByProject: async () => undefined,
  };
  return {
    workflowRepository: repository,
    stateRepository: repository,
    transitionRepository: repository,
    imageRepository: repository,
  };
});
vi.mock("@/lib/screenshot-db", () => ({
  screenshotDB: {
    getByProject: async () => [],
    delete: async () => undefined,
    add: async () => undefined,
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

interface StoredProject {
  name: string;
  version: number;
  configuration: Configuration;
}

interface Put {
  id: string;
  expected: string | null;
  body: { configuration?: Configuration; name?: string };
}

const server = {
  projects: new Map<string, StoredProject>(),
  puts: [] as Put[],
  /** Answers for the next PUTs, before the server looks at them. */
  nextPuts: [] as (() => Response | Promise<Response | void>)[],
  getStatus: 200,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function answer(url: string, init: RequestInit = {}): Promise<Response> {
  const { pathname, searchParams } = new URL(url, "http://localhost");
  if (pathname.endsWith("/screenshots")) {
    return json(200, {
      screenshots: [
        {
          id: "shot-1",
          name: "Shot",
          presigned_url: "http://localhost/shot.png",
          file_size: 1,
          created_at: "2026-12-30T10:00:00Z",
        },
      ],
      total: 1,
    });
  }
  const id = pathname.split("/projects/")[1]!;
  const project = server.projects.get(id);
  const stored = () => ({
    id,
    ...project,
    updated_at: "2026-12-30T10:00:00+00:00",
  });
  if ((init.method ?? "GET") === "GET") {
    if (server.getStatus !== 200) return json(server.getStatus, {});
    return project ? json(200, stored()) : json(404, {});
  }
  const body = JSON.parse(init.body as string) as Put["body"];
  const expected = searchParams.get("expected_version");
  server.puts.push({ id, expected, body });
  const scripted = await server.nextPuts.shift()?.();
  if (scripted) return scripted;
  if (!project) return json(404, {});
  if (expected !== null && Number(expected) !== project.version) {
    return json(409, {
      error: "version_conflict",
      message: "Version conflict",
      current_version: project.version,
      expected_version: Number(expected),
    });
  }
  Object.assign(project, body);
  project.version++;
  return json(200, stored());
}

const workflow = (id: string) => ({
  id,
  name: id,
  actions: [],
  connections: {},
  metadata: {},
});
const ids = (configuration: Configuration | undefined, field = "workflows") =>
  ((configuration?.[field] ?? []) as { id: string }[]).map(({ id }) => id);

/** The modules hold one coordinator per page, so each test is a new page. */
async function newPage() {
  vi.resetModules();
  const { useAutomationStore, resetStore } =
    await import("@/stores/automation");
  const { syncCoordinator } = await import("./sync-coordinator");
  const { getProjectLoader } = await import("@/lib/project");
  const loader = getProjectLoader();
  const load: typeof loader.load = async (...args) => {
    const result = loader.load(...args);
    await vi.advanceTimersByTimeAsync(30_000);
    return result;
  };
  const edit = (id: string) =>
    useAutomationStore.getState().addWorkflow(workflow(id) as never);
  return {
    store: useAutomationStore,
    sync: syncCoordinator,
    loader,
    load,
    edit,
    resetStore,
  };
}

const settle = (ms = 3_000) => vi.advanceTimersByTimeAsync(ms);
const configurationSent = (index: number) =>
  server.puts[index]?.body.configuration;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  disk.copies.clear();
  disk.rows = {};
  disk.dropped.clear();
  disk.writable = true;
  server.puts = [];
  server.nextPuts = [];
  server.getStatus = 200;
  server.projects = new Map([
    [
      PROJECT_A,
      {
        name: "A",
        version: 4,
        configuration: {
          workflows: [workflow("a1")],
          contexts: [{ id: "a-context", name: "A context" }],
          schedules: [{ id: "a-schedule" }],
          screenshots: [{ id: "a-shot", name: "A shot" }],
        },
      },
    ],
    [PROJECT_B, { name: "B", version: 1, configuration: {} }],
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      answer(String(input), init)
    )
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("an edit", () => {
  it("an edit is sent with the expected version", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);

    page.edit("new");
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(true);
    await settle();

    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]).toMatchObject({ id: PROJECT_A, expected: "4" });
    expect(ids(configurationSent(0))).toEqual(["a1", "new"]);
    expect(page.sync.getStatus()).toMatchObject({
      hasUnsavedEdits: false,
      state: "idle",
    });
  });

  it("is sent whichever tracked field it changes", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    const { CONFIGURATION_FIELDS } =
      await import("@/stores/automation/configuration");
    for (const field of CONFIGURATION_FIELDS) {
      const before = server.puts.length;
      const value = page.store.getState()[field];
      page.store.setState({
        [field]: Array.isArray(value) ? [...value] : { ...value },
      });
      await settle();
      expect(server.puts.length, field).toBe(before + 1);
    }
  });

  /** The next PUT waits for the returned function. */
  const holdNextPut = () => {
    let release = () => {};
    server.nextPuts.push(
      () => new Promise<void>((resolve) => (release = () => resolve()))
    );
    return () => release();
  };

  it("made during a save is sent next", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    const release = holdNextPut();

    page.edit("first");
    await settle();
    page.edit("second");
    release();
    await settle(0);
    // The answer to the first does not make the second look saved.
    expect(server.projects.get(PROJECT_A)!.version).toBe(5);
    expect(server.puts).toHaveLength(1);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(true);
    await settle();

    expect(server.puts).toHaveLength(2);
    expect(server.puts[1]!.expected).toBe("5");
    expect(ids(configurationSent(1))).toEqual(["a1", "first", "second"]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
  });

  it("waits while another save runs", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    const release = holdNextPut();

    page.edit("first");
    await settle();
    page.edit("second");
    await settle(60_000);
    expect(server.puts).toHaveLength(1);
    release();
    await settle();
    expect(server.puts.map(({ expected }) => expected)).toEqual(["4", "5"]);
    expect(page.sync.getStatus().state).toBe("idle");
  });

  it("that deletes everything is saved", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);

    page.store.getState().deleteWorkflow("a1");
    page.store.setState({ contexts: [], schedules: [], screenshots: [] });
    await settle();

    expect(server.projects.get(PROJECT_A)!.configuration).toMatchObject({
      workflows: [],
      contexts: [],
      schedules: [],
      screenshots: [],
    });
  });

  it("without an open project is not sent anywhere", async () => {
    const page = await newPage();
    page.edit("lost");
    await settle(120_000);
    expect(server.puts).toEqual([]);
    expect(page.sync.getStatus().projectId).toBeNull();
  });

  it("is sent only while the store holds the loaded project", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.store.getState().setProjectId(PROJECT_B);
    page.edit("whose");
    await settle();
    expect(server.puts).toEqual([]);
  });
});

describe("what is not an edit sends nothing", () => {
  it("a load, a reload, a screenshot sync, a hydration and a reset", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    await page.load(PROJECT_A, { force: true });
    await page.store.getState().syncScreenshotsFromBackend(PROJECT_A);
    expect(ids(page.store.getState() as never, "screenshots")).toContain(
      "shot-1"
    );
    const { hydrateStore } = await import("@/stores/automation");
    disk.rows = { workflows: [workflow("row")] };
    await hydrateStore("A");
    await settle(120_000);
    page.resetStore();
    await settle(120_000);

    expect(server.puts).toEqual([]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
  });
});

describe("the right project", () => {
  it("A (full) to B ({}) sends none of A", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    await page.load(PROJECT_B);

    page.edit("b1");
    await settle();

    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.id).toBe(PROJECT_B);
    const sent = configurationSent(0);
    expect(ids(sent)).toEqual(["b1"]);
    for (const field of ["contexts", "schedules", "screenshots"]) {
      expect(sent?.[field], field).toEqual([]);
    }
  });

  it("saves the edits of A before B is opened", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("late");
    await page.load(PROJECT_B);
    expect(server.puts.map(({ id }) => id)).toEqual([PROJECT_A]);
    expect(page.loader.getLoadedProjectId()).toBe(PROJECT_B);
  });

  it("a switch stays, with the reason, when the save fails", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("late");
    server.nextPuts = [() => json(500, {})];
    const result = await page.loader.switchTo(PROJECT_B);

    expect(result).toEqual({
      ok: false,
      reason: "Not saved: the server had a problem.",
    });
    expect(page.loader.getLoadedProjectId()).toBe(PROJECT_A);
    expect(page.loader.getContext().state).toBe("loaded");
    expect(page.store.getState().projectId).toBe(PROJECT_A);
  });

  it("a switch stays when the other project cannot be loaded", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.projects.delete(PROJECT_B);
    const switching = page.loader.switchTo(PROJECT_B);
    await settle(30_000);
    expect(await switching).toMatchObject({ ok: false });
    page.edit("still-a");
    await settle();
    expect(server.puts[0]).toMatchObject({ id: PROJECT_A, expected: "4" });
  });

  it("a failed load sends nothing", async () => {
    const page = await newPage();
    server.getStatus = 500;
    expect(await page.load(PROJECT_A)).toBe(false);
    expect(page.loader.getContext().state).toBe("error");

    page.edit("into the void");
    await settle(120_000);
    expect(server.puts).toEqual([]);
    expect(disk.copies.size).toBe(0);

    server.getStatus = 200;
    expect(await page.load(PROJECT_A)).toBe(true);
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);
  });

  it("a failed load after another project leaves none of it to save", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.projects.delete(PROJECT_B);
    expect(await page.load(PROJECT_B)).toBe(false);
    page.edit("orphan");
    await settle(120_000);
    expect(server.puts).toEqual([]);
    expect(ids(page.store.getState() as never)).toEqual(["orphan"]);
  });

  it("a load of another project waits for the one that runs", async () => {
    const page = await newPage();
    const first = page.loader.load(PROJECT_A);
    const second = page.loader.load(PROJECT_B);
    await settle(30_000);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(page.store.getState().projectId).toBe(PROJECT_B);
  });
});

describe("a reload", () => {
  it("keeps an edit made while it runs", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    const reloading = page.loader.load(PROJECT_A, { force: true });
    await Promise.resolve();
    page.edit("during");
    await settle();
    await reloading;
    await settle();
    expect(ids(server.projects.get(PROJECT_A)!.configuration)).toEqual([
      "a1",
      "during",
    ]);
  });

  it("asks when the server has a newer version than the edits", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("mine");
    Object.assign(server.projects.get(PROJECT_A)!, {
      version: 9,
      configuration: { workflows: [workflow("theirs")] },
    });
    await page.load(PROJECT_A, { force: true });
    expect(page.sync.getStatus().state).toBe("conflict");
    expect(ids(page.store.getState() as never)).toEqual(["a1", "mine"]);
    expect(ids(server.projects.get(PROJECT_A)!.configuration)).toEqual([
      "theirs",
    ]);
  });

  it("that fails keeps the project open", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.getStatus = 500;
    expect(await page.load(PROJECT_A, { force: true })).toBe(false);
    page.edit("after");
    await settle();
    expect(server.puts).toHaveLength(1);
  });
});

describe("a failed save", () => {
  it("500, then a retry", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.nextPuts = [() => json(500, {}), () => json(503, {})];

    page.edit("kept");
    await settle(2_100);
    expect(server.puts).toHaveLength(1);
    expect(page.sync.getStatus()).toMatchObject({
      state: "error",
      hasUnsavedEdits: true,
      failure: { kind: "server" },
    });

    await settle(5_100);
    expect(server.puts).toHaveLength(2);
    // The wait grows.
    await settle(5_100);
    expect(server.puts).toHaveLength(2);
    await settle(5_100);
    expect(server.puts).toHaveLength(3);
    expect(page.sync.getStatus()).toMatchObject({
      hasUnsavedEdits: false,
      failure: null,
    });
  });

  it("is tried again on the next edit, and when asked", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.nextPuts = [() => json(500, {}), () => json(500, {})];
    page.edit("one");
    await settle(2_100);
    page.edit("two");
    await settle(2_100);
    expect(server.puts).toHaveLength(2);
    expect(await page.sync.saveNow()).toBe(true);
    expect(ids(configurationSent(2))).toEqual(["a1", "one", "two"]);
  });

  it("is no conflict when it had landed after all", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.nextPuts = [
      () => {
        const project = server.projects.get(PROJECT_A)!;
        Object.assign(project, server.puts[0]!.body);
        project.version++;
        return json(502, {});
      },
    ];
    page.edit("landed");
    await settle(2_100);
    page.edit("more");
    await settle();
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
    });
    expect(ids(server.projects.get(PROJECT_A)!.configuration)).toEqual([
      "a1",
      "landed",
      "more",
    ]);
  });

  it("says why, in words", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    const cases: [number, string][] = [
      [401, "signed_out"],
      [423, "locked"],
      [500, "server"],
      [422, "refused"],
    ];
    for (const [status, kind] of cases) {
      server.nextPuts = [() => json(status, { detail: "No." })];
      page.edit(`edit-${status}`);
      await settle(2_100);
      expect(page.sync.getStatus().failure?.kind, String(status)).toBe(kind);
      server.nextPuts = [];
      await page.sync.saveNow();
    }
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    server.nextPuts = [() => Promise.reject(new TypeError("Failed to fetch"))];
    page.edit("offline");
    await settle(2_100);
    expect(page.sync.getStatus().failure?.kind).toBe("offline");
    vi.restoreAllMocks();
    window.dispatchEvent(new Event("online"));
    await settle(100);
    expect(page.sync.getStatus().failure).toBeNull();
  });
});

describe("a 409", () => {
  async function conflict() {
    const page = await newPage();
    await page.load(PROJECT_A);
    Object.assign(server.projects.get(PROJECT_A)!, {
      version: 7,
      configuration: { workflows: [workflow("theirs")] },
    });
    page.edit("mine");
    await settle();
    expect(page.sync.getStatus()).toMatchObject({
      state: "conflict",
      hasUnsavedEdits: true,
    });
    return page;
  }

  it("stops saving, and keeps later edits", async () => {
    const page = await conflict();
    page.edit("later");
    await settle(120_000);
    expect(server.puts).toHaveLength(1);
    expect(disk.copies.get(PROJECT_A)).toMatchObject({
      baseVersion: 4,
      dirty: true,
    });
  });

  it("keep mine: saves over the server's version", async () => {
    const page = await conflict();
    expect(await page.sync.keepLocalEdits()).toBe("done");
    expect(server.puts[1]!.expected).toBe("7");
    expect(ids(server.projects.get(PROJECT_A)!.configuration)).toEqual([
      "a1",
      "mine",
    ]);
  });

  it("load the other version: drops the edits and sends nothing", async () => {
    const page = await conflict();
    expect(await page.sync.loadServerVersion()).toBe("done");
    await settle();
    expect(ids(page.store.getState() as never)).toEqual(["theirs"]);
    expect(server.puts).toHaveLength(1);
    page.edit("next");
    await settle();
    expect(server.puts[1]!.expected).toBe("7");
  });

  it("load the other version: a failure loses nothing", async () => {
    const page = await conflict();
    server.getStatus = 500;
    const loading = page.sync.loadServerVersion();
    await settle(30_000);
    expect(await loading).toBe("failed");
    expect(page.sync.getStatus().state).toBe("conflict");
    expect(ids(page.store.getState() as never)).toEqual(["a1", "mine"]);
  });
});

describe("news of a version made elsewhere", () => {
  /** With a socket, unlike the pages of the other tests. */
  async function listeningPage() {
    FakeWebSocket.all = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const page = await newPage();
    page.sync.initialize({ userId: "u1" });
    await page.load(PROJECT_A);
    return page;
  }
  const changeElsewhere = () => {
    Object.assign(server.projects.get(PROJECT_A)!, {
      version: 5,
      configuration: { workflows: [workflow("theirs")] },
    });
    FakeWebSocket.last.receive({
      type: "VERSION_UPDATED",
      version: 5,
      source: "save",
    });
  };

  it("loads it into the store, and sends nothing", async () => {
    const page = await listeningPage();
    changeElsewhere();
    await settle();
    expect(ids(page.store.getState() as never)).toEqual(["theirs"]);
    expect(page.sync.getStatus().updatedElsewhereAt).not.toBeNull();
    await settle(120_000);
    expect(server.puts).toEqual([]);
  });

  it("restores the version that was dropped, and saves it", async () => {
    const page = await listeningPage();
    page.edit("mine");
    changeElsewhere();
    await settle(0);
    expect(page.sync.getStatus().state).toBe("conflict");
    const loading = page.sync.loadServerVersion();
    await settle();
    expect(await loading).toBe("done");
    expect(ids(page.store.getState() as never)).toEqual(["theirs"]);

    expect(await page.sync.restoreDropped()).toBe("done");
    expect(ids(page.store.getState() as never)).toEqual(["a1", "mine"]);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.expected).toBe("5");
    expect(ids(configurationSent(0))).toEqual(["a1", "mine"]);
  });

  it("does not bring back a project that is being left", async () => {
    const page = await listeningPage();
    const switching = page.loader.switchTo(PROJECT_B);
    changeElsewhere();
    await settle(30_000);
    expect(await switching).toEqual({ ok: true });
    expect(page.store.getState().projectId).toBe(PROJECT_B);
    expect(page.loader.getLoadedProjectId()).toBe(PROJECT_B);
  });
});

describe("a rename", () => {
  const rename = async (page: Awaited<ReturnType<typeof newPage>>) => {
    const { projectService } = await import("@/services/service-factory");
    await page.sync.writeAlongside(PROJECT_A, () =>
      projectService.updateProject(PROJECT_A, { name: "New" })
    );
  };

  it("then an edit, gives no 409", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    await rename(page);
    page.edit("after");
    await settle();
    expect(server.puts[1]!.expected).toBe("5");
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
    });
  });

  it("does not make an unsaved edit look saved", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("before");
    await rename(page);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(true);
    await settle();
    expect(server.puts[1]!.expected).toBe("5");
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
  });

  it("does not hide a version somebody else wrote before it", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.projects.get(PROJECT_A)!.version = 6;
    await rename(page);
    page.edit("after");
    await settle();
    expect(page.sync.getStatus().state).toBe("conflict");
  });
});

describe("closing the page", () => {
  it("listens once, and sends unsaved edits with the expected version", async () => {
    const listen = vi.spyOn(window, "addEventListener");
    const page = await newPage();
    page.sync.initialize({ userId: null });
    await page.load(PROJECT_A);
    page.sync.initialize({ userId: null });
    const handlers = listen.mock.calls
      .filter(([type]) => type === "pagehide")
      .map(([, handler]) => handler as () => void);
    listen.mockRestore();
    expect(handlers).toHaveLength(1);

    handlers[0]!();
    await settle(0);
    expect(server.puts).toEqual([]);

    page.edit("last");
    handlers[0]!();
    await settle(0);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.expected).toBe("4");
    expect(disk.copies.get(PROJECT_A)).toMatchObject({ dirty: true });

    // The page stayed after all: its own save is no conflict.
    await settle();
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
    });
  });
});

describe("the local copy", () => {
  const copyOfA = (copy: Partial<ProjectCopy>) =>
    disk.copies.set(PROJECT_A, {
      projectId: PROJECT_A,
      baseVersion: 4,
      dirty: false,
      configuration: { workflows: [workflow("copy")] },
      writtenAt: 0,
      ...copy,
    });

  it("is written after an edit, and is clean once the server has it", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("new");
    expect(page.sync.getStatus().keptLocally).toBe(false);
    await settle(600);
    expect(page.sync.getStatus().keptLocally).toBe(true);
    expect(disk.copies.get(PROJECT_A)).toMatchObject({
      baseVersion: 4,
      dirty: true,
    });
    await settle();
    expect(disk.copies.get(PROJECT_A)).toMatchObject({
      baseVersion: 5,
      dirty: false,
    });
  });

  it("is not claimed when it cannot be written", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    disk.writable = false;
    server.nextPuts = [() => json(500, {})];
    page.edit("new");
    await settle();
    expect(page.sync.getStatus()).toMatchObject({
      hasUnsavedEdits: true,
      keptLocally: false,
    });
  });

  it("same base and dirty: opened, and saved", async () => {
    copyOfA({ dirty: true });
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.expected).toBe("4");
    expect(ids(configurationSent(0))).toEqual(["copy"]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
  });

  it("older and clean: the server's is opened", async () => {
    copyOfA({ baseVersion: 3 });
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);
    expect(server.puts).toEqual([]);
  });

  it("older and dirty: the user chooses", async () => {
    copyOfA({ baseVersion: 3, dirty: true });
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().state).toBe("conflict");
    expect(ids(page.store.getState() as never)).toEqual(["copy"]);
    expect(server.puts).toEqual([]);
    expect(await page.sync.keepLocalEdits()).toBe("done");
    expect(server.puts[0]!.expected).toBe("4");
  });

  it("rows of unknown base, and the server's differs: the user chooses", async () => {
    disk.rows = { workflows: [workflow("row")] };
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().state).toBe("conflict");
    expect(server.puts).toEqual([]);
  });

  it("rows of unknown base, and the server's is empty: kept and saved", async () => {
    disk.rows = { workflows: [workflow("row")] };
    const page = await newPage();
    await page.load(PROJECT_B);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.expected).toBe("1");
    expect(ids(configurationSent(0))).toEqual(["row"]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
  });

  it("rows of another project with the same name are not this one's", async () => {
    disk.rows = { workflows: [{ ...workflow("row"), projectId: PROJECT_B }] };
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().state).toBe("idle");
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);
  });
});
