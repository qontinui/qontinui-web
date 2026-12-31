/**
 * From an edit in the store to the server and back: the real store, loader,
 * coordinator and HTTP client, against a server that checks versions as the
 * API does. Only IndexedDB is replaced (jsdom has none).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDisk } from "./fake-browser-store";
import { FakeWebSocket } from "./fake-web-socket";
import type { Configuration, ProjectCopy } from "./local-copy";
// Loaded with the file, so that the first test does not wait for the whole graph
// to be transformed. Each test then gets its own copies (`newPage`).
import "@/lib/project";
import "@/services/service-factory";

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
/** The browse rows, which are found by project name. */
const h = vi.hoisted(() => ({
  disk: null as unknown as ReturnType<typeof createFakeDisk>,
  rows: {} as Record<string, Record<string, unknown>[]>,
  tabs: null as Set<string> | null,
  refused: false,
  page: 0,
}));

vi.mock("./browser-store", async () => {
  const fake = await vi.importActual<typeof import("./fake-browser-store")>(
    "./fake-browser-store"
  );
  return { inStore: fake.fakeInStore(() => h.disk) };
});
vi.mock("./storage-refusal", () => ({
  isStorageRefused: async () => h.refused,
  wasStorageRefused: () => h.refused,
}));
vi.mock("./tabs", () => ({
  get TAB_ID() {
    return `tab-${h.page}`;
  },
  announceTab: () => undefined,
  openTabs: async () => h.tabs,
}));
vi.mock("@/stores/automation/middleware/persistence", () => ({
  hydrateFromIndexedDB: async () => {
    if (!h.disk.readable) throw new Error("storage unavailable");
    return structuredClone(h.rows);
  },
}));
vi.mock("@/lib/repositories", () => {
  const repository = (field: string) => ({
    add: async (row: Row) => {
      (h.rows[field] ??= []).push(structuredClone(row));
    },
    deleteByProject: async (projectName: string) => {
      h.rows[field] = (h.rows[field] ?? []).filter(
        (row) => (row.projectName ?? projectName) !== projectName
      );
    },
  });
  return {
    workflowRepository: repository("workflows"),
    stateRepository: repository("states"),
    transitionRepository: repository("transitions"),
    imageRepository: repository("images"),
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
  listStatus: 200,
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
  const id = pathname.split("/projects/")[1];
  if (!id) {
    if (server.listStatus !== 200) return json(server.listStatus, {});
    return json(
      200,
      [...server.projects].map(([id, project]) => ({ id, ...project }))
    );
  }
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
  h.page++;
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

type Page = Awaited<ReturnType<typeof newPage>>;

const settle = (ms = 3_000) => vi.advanceTimersByTimeAsync(ms);
const configurationSent = (index: number) =>
  server.puts[index]?.body.configuration;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  h.disk = createFakeDisk();
  h.rows = {};
  h.tabs = new Set();
  h.refused = false;
  server.puts = [];
  server.nextPuts = [];
  server.getStatus = 200;
  server.listStatus = 200;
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
    h.rows = { workflows: [workflow("row")] };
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
    expect(h.disk.copies()).toEqual([]);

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
    expect(h.disk.copies()).toMatchObject([{ baseVersion: 4 }]);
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
    expect(h.disk.copies()).toMatchObject([{ projectId: PROJECT_A }]);

    // The page stayed after all: its own save is no conflict.
    await settle();
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
    });
  });
});

describe("leaving right after an edit", () => {
  const lastCopies = () =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith("qontinui-last-copy:")
    );
  /** Edit, and go away in the same moment. The database is too slow for it. */
  async function leaveAtOnce({ fits = true } = {}) {
    const listen = vi.spyOn(window, "addEventListener");
    const page = await newPage();
    await page.load(PROJECT_A);
    const leave = listen.mock.calls.find(([type]) => type === "pagehide")![1];
    listen.mockRestore();
    h.disk.writable = !fits;
    const set = Storage.prototype.setItem;
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (!fits && key.startsWith("qontinui-last-copy:")) {
          throw new DOMException("full", "QuotaExceededError");
        }
        set.call(this, key, value);
      });
    page.edit("last");
    // Neither does the server get it.
    server.nextPuts = [() => new Promise<never>(() => {})];
    (leave as () => void)();
    // The page is gone: nothing of it runs any more.
    page.loader.forget(PROJECT_A);
    await settle(0);
    setItem.mockRestore();
    h.disk.writable = true;
  }

  it("the next page has the edit, and saves it", async () => {
    await leaveAtOnce();
    expect(lastCopies()).toHaveLength(1);
    const next = await newPage();
    await next.load(PROJECT_A);
    expect(ids(next.store.getState() as never)).toEqual(["a1", "last"]);
    await settle();
    expect(ids(server.projects.get(PROJECT_A)!.configuration)).toEqual([
      "a1",
      "last",
    ]);
    expect(lastCopies()).toEqual([]);
    expect(h.disk.copies()).toEqual([]);
  });

  it("the user chooses when the project changed elsewhere", async () => {
    await leaveAtOnce();
    server.projects.get(PROJECT_A)!.version = 5;
    const next = await newPage();
    await next.load(PROJECT_A);
    expect(next.sync.getStatus()).toMatchObject({
      state: "conflict",
      keptLocally: true,
    });
    expect(next.sync.getBaseVersion()).toBe(4);
  });

  it("another project does not get it", async () => {
    await leaveAtOnce();
    const next = await newPage();
    await next.load(PROJECT_B);
    expect(ids(next.store.getState() as never)).toEqual([]);
    await next.load(PROJECT_A);
    expect(ids(next.store.getState() as never)).toEqual(["a1", "last"]);
  });

  it("the later one counts of two that one tab left", async () => {
    await leaveAtOnce();
    const last = JSON.parse(localStorage.getItem(lastCopies()[0]!)!);
    leaveCopy({ tabId: last.tabId, writtenAt: last.writtenAt - 1 });
    const next = await newPage();
    await next.load(PROJECT_A);
    expect(ids(next.store.getState() as never)).toEqual(["a1", "last"]);
    expect(next.sync.getStatus().leftoverWork).toBe(false);
  });

  it("one that does not fit is in the database, without a wait", async () => {
    await leaveAtOnce({ fits: false });
    expect(localStorage.getItem("qontinui-room-for-others")).toBeNull();
    expect(lastCopies()).toEqual([]);
    const next = await newPage();
    await next.load(PROJECT_A);
    expect(ids(next.store.getState() as never)).toEqual(["a1", "last"]);
  });
});

it("an edit is copied at once, and those that follow it together", async () => {
  const page = await newPage();
  await page.load(PROJECT_A);
  const copied = () => ids(h.disk.copies()[0]?.configuration as never);
  page.edit("one");
  await settle(0);
  expect(copied()).toEqual(["a1", "one"]);
  page.edit("two");
  page.edit("three");
  await settle(0);
  expect(copied()).toEqual(["a1", "one"]);
  await settle(500);
  expect(copied()).toEqual(["a1", "one", "two", "three"]);
});

/** What a tab left on the disk. */
const leaveCopy = (copy: Partial<ProjectCopy> = {}) => {
  const written: ProjectCopy = {
    projectId: PROJECT_A,
    tabId: "gone",
    baseVersion: 4,
    unowned: false,
    configuration: { workflows: [workflow("copy")] },
    writtenAt: 1,
    ...copy,
  };
  const id = `${written.projectId}:${written.tabId}`;
  h.disk.stores["unsaved-copies"]!.set(id, { ...written, id });
};

describe("the local copy", () => {
  it("is written after an edit, and is gone once the server has it", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("new");
    expect(page.sync.getStatus().keptLocally).toBe(false);
    await settle(600);
    expect(page.sync.getStatus().keptLocally).toBe(true);
    expect(h.disk.copies()).toMatchObject([{ baseVersion: 4 }]);
    await settle();
    expect(h.disk.copies()).toEqual([]);
  });

  it("is not claimed when it cannot be written", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    h.disk.writable = false;
    server.nextPuts = [() => json(500, {})];
    page.edit("new");
    await settle();
    expect(page.sync.getStatus()).toMatchObject({
      hasUnsavedEdits: true,
      keptLocally: false,
    });
  });

  it("same base: opened, and saved", async () => {
    leaveCopy();
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.expected).toBe("4");
    expect(ids(configurationSent(0))).toEqual(["copy"]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
  });

  it("older: the user chooses", async () => {
    leaveCopy({ baseVersion: 3 });
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().state).toBe("conflict");
    expect(ids(page.store.getState() as never)).toEqual(["copy"]);
    expect(server.puts).toEqual([]);
    expect(await page.sync.keepLocalEdits()).toBe("done");
    expect(server.puts[0]!.expected).toBe("4");
  });

  it("that cannot be read ends the load, and nothing is written over it", async () => {
    leaveCopy();
    h.rows = { workflows: [workflow("row")] };
    const before = structuredClone([h.rows, h.disk.copies()]);
    h.disk.readable = false;
    const page = await newPage();
    expect(await page.load(PROJECT_A)).toBe(false);
    expect(page.loader.getContext()).toMatchObject({
      state: "error",
      localUnreadable: true,
    });
    page.edit("into the void");
    await settle(120_000);
    expect(server.puts).toEqual([]);
    expect([h.rows, h.disk.copies()]).toEqual(before);

    // "Load again"
    h.disk.readable = true;
    expect(await page.load(PROJECT_A)).toBe(true);
    expect(ids(page.store.getState() as never)).toEqual(["copy"]);
  });
});

describe("unsaved work that cannot be read", () => {
  const onDisk = () => structuredClone([h.rows, h.disk.copies()]);
  const openServers = (page: Awaited<ReturnType<typeof newPage>>) =>
    page.load(PROJECT_A, { force: true, withoutLocalWork: true });

  it("the server's version opens when asked for, and the storage is left alone", async () => {
    const page = await newPage();
    // Its rows are this page's to write, until the damage.
    await page.load(PROJECT_A);
    server.projects.delete(PROJECT_B);
    expect(await page.load(PROJECT_B)).toBe(false);
    leaveCopy({ baseVersion: 3 });
    const before = onDisk();
    h.disk.readable = false;
    expect(await page.load(PROJECT_A)).toBe(false);

    expect(await openServers(page)).toBe(true);
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);
    page.edit("new");
    await settle(1_000);
    expect(page.sync.getStatus()).toMatchObject({
      keptLocally: false,
      storageRefused: true,
    });
    await settle();
    expect(ids(server.projects.get(PROJECT_A)!.configuration)).toEqual([
      "a1",
      "new",
    ]);
    // Readable again, it is still not touched before the page is reloaded.
    h.disk.readable = true;
    await page.load(PROJECT_A, { force: true });
    page.edit("newer");
    await settle(10_000);
    expect(onDisk()).toEqual(before);

    const next = await newPage();
    await next.load(PROJECT_A);
    expect(next.sync.getStatus().state).toBe("conflict");
    expect(ids(next.store.getState() as never)).toEqual(["copy"]);
  });

  it("does not keep an open project from a newer version", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    leaveCopy();
    h.disk.readable = false;
    Object.assign(server.projects.get(PROJECT_A)!, {
      version: 5,
      configuration: { workflows: [workflow("theirs")] },
    });
    expect(await page.load(PROJECT_A, { force: true })).toBe(true);
    expect(ids(page.store.getState() as never)).toEqual(["theirs"]);
    expect(h.disk.copies()).toHaveLength(1);
  });

  it("a switch stays, and says where to choose", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    h.disk.readable = false;
    expect(await page.loader.switchTo(PROJECT_B)).toEqual({
      ok: false,
      reason: "Unsaved work of it on this computer could not be read.",
      chooseAt: `/automation-builder?project=${PROJECT_B}`,
    });
    expect(page.loader.getLoadedProjectId()).toBe(PROJECT_A);
  });
});

describe("a browser that stores nothing", () => {
  it("opens the server's content, saves edits, and writes nothing here", async () => {
    h.refused = true;
    h.disk.readable = h.disk.writable = false;
    const page = await newPage();
    expect(await page.load(PROJECT_A)).toBe(true);
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);

    page.edit("new");
    await settle(1_000);
    expect(page.sync.getStatus()).toMatchObject({
      hasUnsavedEdits: true,
      keptLocally: false,
      storageRefused: true,
    });
    await settle();
    expect(ids(configurationSent(0))).toEqual(["a1", "new"]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
    expect(await page.load(PROJECT_B)).toBe(true);
    await settle(10_000);
    // The browse rows too, whose fake does not refuse by itself.
    expect(h.rows).toEqual({});
  });
});

describe("two tabs on one project", () => {
  it("do not replace each other's copy", async () => {
    const refuse = () => json(422, {});
    server.nextPuts = [refuse, refuse];
    for (const name of ["first", "second"]) {
      const page = await newPage();
      h.tabs = new Set(h.disk.copies().map(({ tabId }) => tabId as string));
      await page.load(PROJECT_A);
      page.edit(name);
      await settle(1_000);
    }
    expect(
      h.disk
        .copies()
        .map(({ configuration }) => ids(configuration as Configuration))
    ).toEqual([
      ["a1", "first"],
      ["a1", "second"],
    ]);
  });

  it("the copy of an open tab is left alone", async () => {
    leaveCopy({ tabId: "open" });
    h.tabs = new Set(["open"]);
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);
    expect(h.disk.copies()).toHaveLength(1);
    expect(server.puts).toEqual([]);
  });

  const shown = (page: Page) => ids(page.store.getState() as never);
  /** The newer copy is saved; the older one waits for an answer. */
  const openWithTwo = async () => {
    leaveCopy({ tabId: "older", writtenAt: 1 });
    leaveCopy({
      tabId: "newer",
      writtenAt: 2,
      configuration: { workflows: [workflow("newer")] },
    });
    const page = await newPage();
    await page.load(PROJECT_A);
    await settle();
    expect(ids(configurationSent(0))).toEqual(["newer"]);
    return page;
  };

  it("a second copy does not replace the content by itself", async () => {
    const page = await openWithTwo();
    page.edit("more");
    await settle(60_000);
    expect(shown(page)).toEqual(["newer", "more"]);
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      leftoverWork: true,
    });
    expect(server.puts).toHaveLength(2);
    expect(h.disk.copies()).toMatchObject([{ tabId: "older" }]);
  });

  it("Use it: the other tab's work is saved, and the content can be restored", async () => {
    const page = await openWithTwo();
    expect(await page.sync.useLeftover()).toBe("done");
    await settle();
    expect(shown(page)).toEqual(["copy"]);
    expect(ids(configurationSent(1))).toEqual(["copy"]);
    expect(h.disk.copies()).toEqual([]);
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      leftoverWork: false,
      dropped: { whose: "mine" },
    });
    expect(await page.sync.restoreDropped()).toBe("done");
    expect(shown(page)).toEqual(["newer"]);
  });

  it("Keep the current version: the other tab's work can be restored", async () => {
    const page = await openWithTwo();
    expect(await page.sync.declineLeftover()).toBe("done");
    await settle();
    expect(shown(page)).toEqual(["newer"]);
    expect(h.disk.copies()).toEqual([]);
    expect(page.sync.getStatus()).toMatchObject({
      leftoverWork: false,
      dropped: { whose: "theirs" },
    });
    expect(await page.sync.restoreDropped()).toBe("done");
    expect(shown(page)).toEqual(["copy"]);
  });

  it("neither answer loses anything when no version can be kept", async () => {
    const page = await openWithTwo();
    h.disk.writable = false;
    expect(await page.sync.useLeftover()).toBe("not-kept");
    expect(await page.sync.declineLeftover()).toBe("not-kept");
    expect(shown(page)).toEqual(["newer"]);
    expect(h.disk.copies()).toHaveLength(1);
    expect(page.sync.getStatus().leftoverWork).toBe(true);
  });

  it("a tab that closed meanwhile: a reload asks, and replaces nothing", async () => {
    leaveCopy({ tabId: "other" });
    h.tabs = new Set(["other"]);
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().leftoverWork).toBe(false);
    h.tabs = new Set();
    await page.load(PROJECT_A, { force: true });
    expect(shown(page)).toEqual(["a1"]);
    expect(page.sync.getStatus().leftoverWork).toBe(true);
    expect(server.puts).toEqual([]);
  });

  it.each([
    ["gone", 0],
    ["perhaps open", 1],
  ])(
    "a copy the server has already, of a tab that is %s",
    async (tab, left) => {
      if (tab !== "gone") h.tabs = null;
      leaveCopy({
        configuration: server.projects.get(PROJECT_A)!.configuration,
      });
      const page = await newPage();
      await page.load(PROJECT_A);
      expect(h.disk.copies()).toHaveLength(left);
      expect(page.sync.getStatus().leftoverWork).toBe(false);
    }
  );

  it.each(["adopted", "declined"])(
    "where nobody knows which tabs are open, an %s copy stays, and is not asked about again",
    async (how) => {
      h.tabs = null;
      const declined = how === "declined";
      if (declined) leaveCopy({ tabId: "newer", writtenAt: 2 });
      leaveCopy({
        tabId: "older",
        configuration: { workflows: [workflow("older")] },
      });
      const page = await newPage();
      await page.load(PROJECT_A);
      await settle();
      if (declined) {
        expect(await page.sync.declineLeftover()).toBe("done");
      }
      await settle();
      const before = h.disk.copies().length;
      expect(before).toBe(declined ? 2 : 1);

      const next = await newPage();
      await next.load(PROJECT_A);
      await settle();
      expect(shown(next)).toEqual([declined ? "copy" : "older"]);
      expect(next.sync.getStatus().leftoverWork).toBe(false);
      expect(server.puts).toHaveLength(1);

      // Its tab is alive, and writes it again: that is news.
      leaveCopy({
        tabId: "older",
        writtenAt: 9,
        baseVersion: 5,
        configuration: { workflows: [workflow("again")] },
      });
      const last = await newPage();
      await last.load(PROJECT_A);
      expect(shown(last)).toEqual(["again"]);
    }
  );

  it("a copy stays until its edits are kept again", async () => {
    leaveCopy();
    h.disk.writable = false;
    server.nextPuts = [() => json(500, {})];
    const page = await newPage();
    const loading = page.loader.load(PROJECT_A);
    await settle(1_000);
    await loading;
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(true);
    expect(h.disk.copies()).toHaveLength(1);
  });
});

describe("the version that was not chosen", () => {
  /** The project is opened with a conflict, and the server's is chosen. */
  const chooseTheServers = async () => {
    leaveCopy({ baseVersion: 3 });
    const page = await newPage();
    await page.load(PROJECT_A);
    const loading = page.sync.loadServerVersion();
    await settle();
    expect(await loading).toBe("done");
    return page;
  };

  it("can still be restored when the project is opened later", async () => {
    await chooseTheServers();
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().dropped).toMatchObject({ whose: "mine" });
    expect(await page.sync.restoreDropped()).toBe("done");
    expect(ids(page.store.getState() as never)).toEqual(["copy"]);

    const later = await newPage();
    await later.load(PROJECT_A);
    expect(later.sync.getStatus().dropped).toMatchObject({ whose: "theirs" });
    await later.load(PROJECT_B);
    expect(later.sync.getStatus().dropped).toBeNull();
  });

  it("is gone for good once it is deleted, with those before it", async () => {
    const page = await chooseTheServers();
    expect(await page.sync.restoreDropped()).toBe("done");
    const { upTo, count } = (await page.sync.countDropped())!;
    expect(count).toBe(2);
    h.disk.writable = false;
    expect(await page.sync.deleteDropped(upTo)).toBe(false);
    expect(page.sync.getStatus().dropped).not.toBeNull();
    h.disk.writable = true;
    expect(await page.sync.deleteDropped(upTo)).toBe(true);
    expect(page.sync.getStatus().dropped).toBeNull();
    expect(await page.sync.countDropped()).toBeNull();
    const later = await newPage();
    await later.load(PROJECT_A);
    expect(later.sync.getStatus().dropped).toBeNull();
  });
});

describe("a tab that ended during a save", () => {
  it("goes on from that save, and asks nothing", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("first");
    server.nextPuts = [
      () => {
        const project = server.projects.get(PROJECT_A)!;
        project.configuration = configurationSent(0)!;
        project.version++;
        return new Promise(() => {});
      },
    ];
    await settle(2_000);
    page.edit("second");
    await settle(600);

    const next = await newPage();
    await next.load(PROJECT_A);
    expect(next.sync.getStatus()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
    });
    expect(server.puts[1]!.expected).toBe("5");
    expect(ids(configurationSent(1))).toEqual(["a1", "first", "second"]);
  });
});

describe("rows that name no project", () => {
  const rows = () => ids(h.rows as Configuration);
  beforeEach(() => {
    h.rows = { workflows: [workflow("row")] };
  });
  /** Another project of this user is called B too. */
  const shareTheName = () =>
    server.projects.set("33333333-3333-4333-8333-333333333333", {
      name: "B",
      version: 1,
      configuration: {},
    });

  it("are saved without asking when only this project can own them", async () => {
    const page = await newPage();
    await page.load(PROJECT_B);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.expected).toBe("1");
    expect(ids(configurationSent(0))).toEqual(["row"]);
    expect(page.sync.getStatus().hasUnsavedEdits).toBe(false);
    expect(h.rows.workflows).toMatchObject([
      { id: "row", projectId: PROJECT_B },
    ]);
  });

  it("stay when neither the copy nor the save of them lands", async () => {
    h.disk.writable = false;
    server.nextPuts = [() => json(500, {})];
    const page = await newPage();
    const loading = page.loader.load(PROJECT_B);
    await settle(1_000);
    await loading;
    expect(h.rows.workflows).toEqual([workflow("row")]);
  });

  it.each([
    ["the server has other content", PROJECT_A, () => undefined],
    ["another project has the name", PROJECT_B, shareTheName],
    [
      "the projects cannot be listed",
      PROJECT_B,
      () => void (server.listStatus = 500),
    ],
  ])("are asked about when %s", async (_case, project, arrange) => {
    arrange();
    const page = await newPage();
    await page.load(project);
    expect(page.sync.getStatus()).toMatchObject({
      state: "conflict",
      unownedWork: true,
    });
    expect(ids(page.store.getState() as never)).toEqual(["row"]);
    page.edit("later");
    await settle(120_000);
    expect(server.puts).toEqual([]);
    expect(h.rows.workflows).toEqual([workflow("row")]);
  });

  it("use it: saves them, and the rows are this project's", async () => {
    shareTheName();
    const page = await newPage();
    await page.load(PROJECT_B);
    expect(await page.sync.keepLocalEdits()).toBe("done");
    await settle();
    expect(ids(server.projects.get(PROJECT_B)!.configuration)).toEqual(["row"]);
    expect(h.rows.workflows).toMatchObject([
      { id: "row", projectId: PROJECT_B },
    ]);
    expect(page.sync.getStatus().unownedWork).toBe(false);
  });

  it("keep the server's: they wait for the other project of that name", async () => {
    shareTheName();
    server.projects.get(PROJECT_B)!.configuration = {
      workflows: [workflow("b1")],
    };
    const page = await newPage();
    await page.load(PROJECT_B);
    const loading = page.sync.loadServerVersion();
    await settle();
    expect(await loading).toBe("done");
    await settle();
    expect(rows()).toEqual(["b1"]);
    expect(page.sync.getStatus()).toMatchObject({
      state: "idle",
      unownedWork: false,
      dropped: { whose: "mine" },
    });

    // It is not asked again here, and it is in the other project.
    const again = await newPage();
    await again.load(PROJECT_B);
    expect(again.sync.getStatus().state).toBe("idle");
    const other = await newPage();
    await other.load("33333333-3333-4333-8333-333333333333");
    expect(ids(other.store.getState() as never)).toEqual(["row"]);
    expect(other.sync.getStatus().unownedWork).toBe(true);
  });

  it("with the id of a project they are only its mirror", async () => {
    h.rows = { workflows: [{ ...workflow("row"), projectId: PROJECT_B }] };
    const page = await newPage();
    await page.load(PROJECT_A);
    expect(page.sync.getStatus().state).toBe("idle");
    expect(ids(page.store.getState() as never)).toEqual(["a1"]);
  });
});

describe("fields the editor does not know", () => {
  const rag = { indexed: 3 };
  beforeEach(() => {
    server.projects.get(PROJECT_A)!.configuration.rag_config = rag;
  });

  it("are sent back with a save, and not to another project", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("new");
    await settle();
    expect(configurationSent(0)!.rag_config).toEqual(rag);
    await page.load(PROJECT_B);
    page.edit("b1");
    await settle();
    expect(configurationSent(1)).not.toHaveProperty("rag_config");
  });

  it("keep mine: the server's latest are kept", async () => {
    const page = await newPage();
    await page.load(PROJECT_A);
    page.edit("mine");
    Object.assign(server.projects.get(PROJECT_A)!, {
      version: 7,
      configuration: { workflows: [], rag_config: { indexed: 4 } },
    });
    await settle();
    expect(await page.sync.keepLocalEdits()).toBe("done");
    expect(server.projects.get(PROJECT_A)!.configuration).toMatchObject({
      rag_config: { indexed: 4 },
    });
  });
});

describe("a save the server refuses", () => {
  it.each([404, 422])("%s is not sent again by itself", async (status) => {
    const page = await newPage();
    await page.load(PROJECT_A);
    server.nextPuts = [() => json(status, { detail: "No." })];
    page.edit("refused");
    await settle(600_000);
    expect(server.puts).toHaveLength(1);
    expect(page.sync.getStatus()).toMatchObject({
      state: "error",
      hasUnsavedEdits: true,
      failure: { kind: "refused" },
    });
    // "Try again"
    expect(await page.sync.saveNow()).toBe(true);
    expect(server.puts).toHaveLength(2);
  });
});
