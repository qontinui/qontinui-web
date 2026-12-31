/**
 * What the coordinator does with the news of the sync socket: every case of
 * lock, release, newer version and echo, with and without unsaved edits.
 *
 * The server, the socket and the editor are played by the test;
 * `automation-edit-tracking.test.ts` runs the real store and loader.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWebSocket } from "./fake-web-socket";
import type { DroppedRecord } from "./dropped-versions";
import type { Configuration } from "./local-copy";
import { createSyncCoordinator } from "./sync-coordinator";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  getProject: vi.fn(),
  dropped: new Map<string, unknown>(),
  storable: true,
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: h.fetch },
  projectService: { getProject: h.getProject },
  tokenManager: {
    getAccessToken: () => "token",
    getRefreshToken: () => "refresh",
  },
  tokenRefreshService: { refreshWithOutcome: async () => "refreshed" },
}));
vi.mock("./local-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./local-copy")>()),
  writeProjectCopy: async () => undefined,
  deleteProjectCopy: async () => undefined,
}));
vi.mock("./dropped-versions", () => ({
  writeDroppedVersion: async (dropped: Omit<DroppedRecord, "id">) => {
    if (!h.storable) throw new Error("quota exceeded");
    const id = `${dropped.projectId}:${h.dropped.size}`;
    h.dropped.set(id, { ...dropped, id });
    return id;
  },
  readDroppedVersion: async (id: string) => h.dropped.get(id) ?? null,
  findNewestDropped: async () => null,
  deleteDroppedVersion: async (id: string) => void h.dropped.delete(id),
}));

const content = (...names: string[]): Configuration => ({
  workflows: names.map((id) => ({ id })),
});
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

type Coordinator = ReturnType<typeof createSyncCoordinator>;

/** What the server holds, and what it was asked. */
const server = {
  version: 4,
  configuration: content("start"),
  lock: null as object | null,
  lockStatus: 200,
  lockReads: 0,
  readable: true,
  puts: [] as { project: string; expected: string; body: Configuration }[],
  /** What each next PUT waits for, or is answered with. */
  nextPuts: [] as (() => Promise<Response | void>)[],
};
let sync: Coordinator;
let editor: { projectId: string; configuration: Configuration };
let reloads: number;

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const status = () => sync.getStatus();
const send = async (message: object) => {
  FakeWebSocket.last.receive(message);
  await wait();
};
const edit = (name: string) => {
  editor.configuration = content(name);
  sync.trackChange({
    entityType: "workflow",
    entityId: name,
    changeType: "update",
    timestamp: Date.now(),
  });
};
/** Somebody else saves. */
const changeElsewhere = (name = "theirs") => {
  server.version++;
  server.configuration = content(name);
};

const LOCK_S = 300;
const lock = (lockId = "lock-1", seconds = LOCK_S) => ({
  lockId,
  operation: "import_states",
  expiresAt: new Date(Date.now() + seconds * 1_000).toISOString(),
});
const acquire = (lockId?: string) =>
  send({ type: "LOCK_ACQUIRED", userId: "u2", ...lock(lockId) });
const release = (lockId = "lock-1") =>
  send({ type: "LOCK_RELEASED", lockId, newVersion: server.version });
const announce = () =>
  send({ type: "VERSION_UPDATED", version: server.version, source: "save" });
const connect = (activeLock: object | null = null) =>
  send({
    type: "CONNECTED",
    projectId: PROJECT,
    version: server.version,
    activeLock,
  });

const open = (projectId = PROJECT) => {
  editor = { projectId, configuration: server.configuration };
  sync.openProject({
    projectId,
    baseVersion: server.version,
    serverVersion: server.version,
    dirty: false,
    conflict: false,
    savedAt: null,
  });
};

/** The loader's part of a reload, as `project-loader.ts` does it. */
async function reload({ discardEditsUpTo }: { discardEditsUpTo?: number }) {
  reloads++;
  const { hadConflict } = await sync.beginReload();
  const { version, configuration, readable } = server;
  await new Promise((resolve) => setTimeout(resolve, 100));
  if (!readable) {
    sync.endReload({ conflict: hadConflict });
    return false;
  }
  if (sync.hasUnsavedEdits() && discardEditsUpTo !== sync.getEditRevision()) {
    if (version === sync.getBaseVersion()) sync.endReload({ conflict: false });
    else sync.reportConflict(version);
    return true;
  }
  editor.configuration = configuration;
  sync.openProject({
    projectId: editor.projectId,
    baseVersion: version,
    serverVersion: version,
    dirty: false,
    conflict: false,
    savedAt: null,
  });
  return true;
}

/** The next PUT stays in flight until the returned function is called. */
const holdNextPut = () => {
  let go = () => {};
  server.nextPuts.push(() => new Promise<void>((resolve) => (go = resolve)));
  return () => go();
};

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-31T14:00:00Z") });
  FakeWebSocket.all = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  h.dropped.clear();
  h.storable = true;
  reloads = 0;
  Object.assign(server, {
    version: 4,
    configuration: content("start"),
    lock: null,
    lockStatus: 200,
    lockReads: 0,
    readable: true,
    puts: [],
    nextPuts: [],
  });
  h.getProject.mockImplementation(async () => {
    if (!server.readable) throw new Error("unreachable");
    const { version, configuration } = server;
    return { version, configuration };
  });
  h.fetch.mockImplementation(async (address: string, init: RequestInit) => {
    const url = new URL(address, "https://api.example.test");
    if (url.pathname.endsWith("/sync-lock")) {
      server.lockReads++;
      return json(server.lockStatus, server.lock);
    }
    const body = JSON.parse(init.body as string).configuration;
    const expected = url.searchParams.get("expected_version")!;
    const project = url.pathname.split("/projects/")[1]!;
    server.puts.push({ project, expected, body });
    const scripted = await server.nextPuts.shift()?.();
    if (scripted) return scripted;
    if (Number(expected) !== server.version) {
      return json(409, { current_version: server.version });
    }
    server.version++;
    server.configuration = body;
    return json(200, { version: server.version });
  });

  sync = createSyncCoordinator();
  sync.setEditor({
    getProjectId: () => editor.projectId,
    getConfiguration: () => editor.configuration,
    takeOtherFields: () => undefined,
    setAsideUnownedWork: async () => undefined,
    claimUnownedWork: async () => undefined,
    replaceConfiguration: async (configuration) => {
      editor.configuration = configuration;
    },
    reload,
  });
  sync.initialize({ userId: "u1" });
  open();
  await connect();
});

afterEach(() => {
  sync.closeProject();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a lock", () => {
  it("keeps unsaved edits when a lock is acquired", async () => {
    edit("mine");
    await acquire();
    expect(status()).toMatchObject({ state: "locked", hasUnsavedEdits: true });
    edit("mine, still");
    await wait(120_000);
    expect(server.puts).toEqual([]);
    expect(status().lock).toEqual({
      operation: "import_states",
      expiresAt: new Date("2026-12-31T14:05:00Z"),
    });

    await release();
    await wait();
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]!.body).toEqual(content("mine, still"));
    expect(status()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
      lock: null,
    });
  });

  it("pauses saving of an edit made while it is held", async () => {
    await acquire();
    edit("mine");
    await wait(60_000);
    expect(server.puts).toEqual([]);
    expect(status()).toMatchObject({ state: "locked", hasUnsavedEdits: true });
  });

  it("lets a save in flight finish, and builds on its version", async () => {
    const answer = holdNextPut();
    edit("mine");
    await wait(2_000);
    expect(server.puts).toHaveLength(1);
    await acquire();
    expect(status().state).toBe("locked");
    answer();
    await wait();
    expect(status()).toMatchObject({ state: "locked", hasUnsavedEdits: false });
    expect(sync.getBaseVersion()).toBe(5);

    await release();
    await wait(1_000);
    expect(reloads).toBe(0);
    expect(status().state).toBe("idle");
  });

  it("released while a save is in flight: the save goes on", async () => {
    const answer = holdNextPut();
    edit("mine");
    await wait(2_000);
    await acquire();
    await release();
    expect(status().state).toBe("saving");
    answer();
    await wait();
    expect(status()).toMatchObject({ state: "idle", hasUnsavedEdits: false });
    expect(reloads).toBe(0);
  });

  it("released with the same version: nothing is reloaded", async () => {
    await acquire();
    await release();
    await wait(1_000);
    expect(reloads).toBe(0);
    expect(status().state).toBe("idle");
  });

  it("released with a newer version and nothing unsaved: reloads", async () => {
    await acquire();
    changeElsewhere();
    await announce();
    // Only noted while the lock is held.
    await wait(1_000);
    expect(reloads).toBe(0);

    await release();
    await wait(1_000);
    expect(reloads).toBe(1);
    expect(editor.configuration).toEqual(content("theirs"));
    expect(status().state).toBe("idle");
  });

  it("released with a newer version and unsaved edits: asks", async () => {
    edit("mine");
    await acquire();
    changeElsewhere();
    await release();
    await wait(60_000);
    expect(status()).toMatchObject({
      state: "conflict",
      hasUnsavedEdits: true,
    });
    expect(editor.configuration).toEqual(content("mine"));
    expect(server.puts).toEqual([]);
    expect(reloads).toBe(0);
  });

  it("in a conflict, it leaves the question for later", async () => {
    edit("mine");
    changeElsewhere();
    await announce();
    expect(status().state).toBe("conflict");
    await acquire();
    expect(status().state).toBe("locked");
    expect(await sync.keepLocalEdits()).toBe("failed");
    await release();
    expect(status().state).toBe("conflict");
    expect(server.puts).toEqual([]);
  });

  it("during a reload, it is not forgotten when that ends", async () => {
    changeElsewhere();
    await announce();
    await acquire();
    await wait(1_000);
    expect(editor.configuration).toEqual(content("theirs"));
    expect(status().state).toBe("locked");
    edit("mine");
    await wait(5_000);
    expect(server.puts).toEqual([]);
    await release();
    expect(server.puts).toHaveLength(1);
  });

  it("the release of an older one does not end it", async () => {
    await acquire("lock-1");
    await acquire("lock-2");
    await release("lock-1");
    expect(status().state).toBe("locked");
    await release("lock-2");
    expect(status().state).toBe("idle");
  });
});

describe("a missed event", () => {
  const reconnect = async (activeLock: object | null) => {
    FakeWebSocket.last.drop(1006);
    await wait(2_000);
    await connect(activeLock);
  };

  it("a missed LOCK_RELEASED: no lock on connect ends it", async () => {
    edit("mine");
    await acquire();
    await reconnect(null);
    expect(status()).toMatchObject({ state: "idle", hasUnsavedEdits: false });
    expect(server.puts).toHaveLength(1);
  });

  it("a missed LOCK_ACQUIRED: a lock on connect holds", async () => {
    await reconnect(lock());
    edit("mine");
    await wait(5_000);
    expect(status()).toMatchObject({ state: "locked", hasUnsavedEdits: true });
    expect(server.puts).toEqual([]);
  });

  it("a missed VERSION_UPDATED: the version on connect counts", async () => {
    changeElsewhere();
    await reconnect(null);
    await wait(1_000);
    expect(editor.configuration).toEqual(content("theirs"));
  });

  it("an older version that comes late changes nothing", async () => {
    server.version = 9;
    await announce();
    await wait(1_000);
    expect(reloads).toBe(1);
    await send({ type: "VERSION_UPDATED", version: 8, source: "save" });
    await wait(1_000);
    expect(reloads).toBe(1);
    expect(sync.getBaseVersion()).toBe(9);
  });
});

describe("a lock whose time runs out", () => {
  it("is asked about 5 s later, and ends when the server has none", async () => {
    edit("mine");
    await acquire();
    await wait(LOCK_S * 1_000 + 4_900);
    expect(server.lockReads).toBe(0);
    await wait(200);
    expect(server.lockReads).toBe(1);
    expect(status()).toMatchObject({ state: "idle", hasUnsavedEdits: false });
    expect(server.puts).toHaveLength(1);
  });

  it("an expired lock with a failing read still counts", async () => {
    edit("mine");
    await acquire();
    server.lockStatus = 503;
    await wait(LOCK_S * 1_000 + 60_000);
    expect(server.lockReads).toBeGreaterThan(2);
    expect(status()).toMatchObject({ state: "locked", hasUnsavedEdits: true });
    expect(server.puts).toEqual([]);

    // The lock can be read, the version it left cannot.
    server.lockStatus = 200;
    server.readable = false;
    await wait(20_000);
    expect(status().state).toBe("locked");

    server.readable = true;
    await wait(10_000);
    expect(status().state).toBe("idle");
    expect(server.puts).toHaveLength(1);
  });

  it.each([403, 404])(
    "of a project that is gone (%i): ends, and the save says why",
    async (gone) => {
      edit("mine");
      await acquire();
      server.lockStatus = gone;
      server.nextPuts.push(async () => json(gone));
      await wait(LOCK_S * 1_000 + 6_000);
      expect(server.puts).toHaveLength(1);
      expect(status()).toMatchObject({
        lock: null,
        hasUnsavedEdits: true,
        failure: { kind: "refused" },
      });
    }
  );

  it("that is still held is waited for again", async () => {
    await acquire();
    server.lock = {
      lock_id: "lock-1",
      operation: "import_states",
      expires_at: new Date(Date.now() + 2 * LOCK_S * 1_000).toISOString(),
    };
    await wait(LOCK_S * 1_000 + 60_000);
    expect(server.lockReads).toBe(1);
    expect(status().lock?.expiresAt).toEqual(new Date("2026-12-31T14:10:00Z"));
  });
});

describe("a newer version from elsewhere", () => {
  it("with nothing unsaved: reloads, and says when", async () => {
    changeElsewhere();
    await announce();
    await wait(1_000);
    expect(editor.configuration).toEqual(content("theirs"));
    expect(status()).toMatchObject({ state: "idle", hasUnsavedEdits: false });
    expect(status().updatedElsewhereAt).toEqual(
      new Date("2026-12-31T14:00:00.100Z")
    );
    edit("mine");
    await wait(3_000);
    expect(server.puts[0]!.expected).toBe("5");
    expect(status().updatedElsewhereAt).toBeNull();
  });

  it("with unsaved edits: asks, at once", async () => {
    edit("mine");
    changeElsewhere();
    await announce();
    expect(status().state).toBe("conflict");
    expect(editor.configuration).toEqual(content("mine"));
    await wait(120_000);
    expect(server.puts).toEqual([]);
  });

  it("an edit made while it is loaded is kept, and the user is asked", async () => {
    changeElsewhere();
    await announce();
    await wait(50);
    edit("mine");
    await wait(1_000);
    expect(editor.configuration).toEqual(content("mine"));
    expect(status().state).toBe("conflict");
    expect(status().updatedElsewhereAt).toBeNull();
  });

  it("one that comes during the reload is loaded too", async () => {
    changeElsewhere("second");
    await announce();
    await wait(50);
    changeElsewhere("third");
    await announce();
    await wait(1_000);
    expect(editor.configuration).toEqual(content("third"));
    expect(reloads).toBe(2);
  });

  it("a failed reload is a failure, and the next save overwrites nothing", async () => {
    changeElsewhere();
    server.readable = false;
    await announce();
    await wait(120_000);
    expect(reloads).toBe(1);
    expect(status()).toMatchObject({ reloadFailed: true, state: "idle" });
    expect(status().updatedElsewhereAt).toBeNull();

    edit("mine");
    await wait(3_000);
    expect(server.puts).toEqual([]);
    expect(status().state).toBe("conflict");
  });

  it("a failed reload can be tried again", async () => {
    changeElsewhere();
    server.readable = false;
    await announce();
    await wait(1_000);
    server.readable = true;
    const again = sync.checkVersion();
    await wait(1_000);
    await again;
    expect(status().reloadFailed).toBe(false);
    expect(editor.configuration).toEqual(content("theirs"));
  });

  it("a server that answers with an older one is not asked for ever", async () => {
    await send({ type: "VERSION_UPDATED", version: 9, source: "save" });
    await wait(120_000);
    expect(reloads).toBe(1);
    expect(status().reloadFailed).toBe(true);
  });
});

describe("the echo of an own save", () => {
  it("after the answer: is ignored", async () => {
    edit("mine");
    await wait(2_000);
    await announce();
    await wait(1_000);
    expect(reloads).toBe(0);
    expect(status().state).toBe("idle");
  });

  it("before the answer: is ignored, with a later edit too", async () => {
    const answer = holdNextPut();
    edit("mine");
    await wait(2_000);
    await send({ type: "VERSION_UPDATED", version: 5, source: "save" });
    expect(status().state).toBe("saving");
    edit("mine, later");
    answer();
    await wait();
    expect(status().state).toBe("editing");
    await wait(3_000);
    expect(reloads).toBe(0);
    expect(server.puts.map(({ expected }) => expected)).toEqual(["4", "5"]);
    expect(status()).toMatchObject({ state: "idle", hasUnsavedEdits: false });
  });

  it("a foreign version during a save counts once it has answered", async () => {
    let answer = () => {};
    server.nextPuts.push(async () => {
      server.version = 5;
      changeElsewhere();
      await new Promise<void>((resolve) => (answer = resolve));
      return json(200, { version: 5 });
    });
    edit("mine");
    await wait(2_000);
    await announce();
    expect(reloads).toBe(0);
    answer();
    await wait(1_000);
    expect(reloads).toBe(1);
    expect(editor.configuration).toEqual(content("theirs"));
  });

  it("of a save whose answer was lost: is no conflict", async () => {
    server.nextPuts.push(async () => {
      server.version++;
      server.configuration = content("mine");
      return json(502);
    });
    edit("mine");
    await wait(2_000);
    await announce();
    expect(status().state).toBe("error");
    await wait(6_000);
    expect(status()).toMatchObject({ state: "idle", hasUnsavedEdits: false });
    expect(server.puts).toHaveLength(2);
  });

  it.each([
    ["theirs", "conflict"],
    ["mine", "error"],
  ])(
    "after a lost answer and a refusal: %s is recognised",
    async (name, state) => {
      server.nextPuts.push(async () => json(502));
      server.nextPuts.push(async () => json(422));
      edit("mine");
      await wait(2_000);
      edit("mine, refused");
      await wait(6_000);
      expect(status().failure?.kind).toBe("refused");
      changeElsewhere(name);
      await announce();
      await wait(1_000);
      expect(status().state).toBe(state);
      expect(server.puts).toHaveLength(2);
      if (name === "theirs") return;
      await sync.saveNow();
      expect(server.puts[2]).toMatchObject({
        expected: "5",
        body: content("mine, refused"),
      });
    }
  );

  it("of a rename: is ignored", async () => {
    let renamed = (_: { version: number }) => {};
    const writing = sync.writeAlongside(
      PROJECT,
      () => new Promise<{ version: number }>((done) => (renamed = done))
    );
    await wait();
    server.version++;
    await announce();
    renamed({ version: server.version });
    await writing;
    await wait(1_000);
    expect(reloads).toBe(0);
    expect(sync.getBaseVersion()).toBe(5);
  });
});

describe("a 423", () => {
  it("is tried again every 30 s, and ends", async () => {
    server.nextPuts = Array(3).fill(async () => json(423));
    edit("mine");
    await wait(2_000);
    expect(status()).toMatchObject({
      state: "error",
      failure: { kind: "locked" },
    });
    for (const tries of [2, 3, 4]) {
      await wait(29_000);
      expect(server.puts).toHaveLength(tries - 1);
      await wait(1_000);
      expect(server.puts).toHaveLength(tries);
    }
    expect(status()).toMatchObject({ state: "idle", failure: null });
  });
});

describe("the choice in a conflict", () => {
  const conflict = async () => {
    edit("mine");
    changeElsewhere();
    await announce();
  };
  const kept = () =>
    [...h.dropped.values()].map(
      (record) => (record as DroppedRecord).configuration
    );

  it("keep mine: keeps theirs on this computer, and restores it", async () => {
    await conflict();
    expect(await sync.keepLocalEdits()).toBe("done");
    expect(server.puts[0]).toMatchObject({
      expected: "5",
      body: content("mine"),
    });
    expect(kept()).toEqual([content("theirs")]);
    expect(status().dropped).toMatchObject({ whose: "theirs" });

    expect(await sync.restoreDropped()).toBe("done");
    expect(server.configuration).toEqual(content("theirs"));
    expect(editor.configuration).toEqual(content("theirs"));
    // And back again.
    expect(kept()).toEqual([content("theirs"), content("mine")]);
    expect(await sync.restoreDropped()).toBe("done");
    expect(server.configuration).toEqual(content("mine"));
  });

  it("load theirs: keeps mine on this computer, and restores it", async () => {
    await conflict();
    const loading = sync.loadServerVersion();
    await wait(1_000);
    expect(await loading).toBe("done");
    expect(editor.configuration).toEqual(content("theirs"));
    expect(kept()).toEqual([content("mine")]);
    expect(status()).toMatchObject({
      state: "idle",
      hasUnsavedEdits: false,
      dropped: { whose: "mine" },
    });
    expect(server.puts).toEqual([]);

    expect(await sync.restoreDropped()).toBe("done");
    expect(server.puts[0]).toMatchObject({
      expected: "5",
      body: content("mine"),
    });
  });

  it("does nothing when the other version cannot be kept, unless told to", async () => {
    await conflict();
    h.storable = false;
    expect(await sync.keepLocalEdits()).toBe("not-kept");
    expect(await sync.loadServerVersion()).toBe("not-kept");
    expect(status().state).toBe("conflict");
    expect(server.puts).toEqual([]);

    expect(await sync.keepLocalEdits({ withoutCopy: true })).toBe("done");
    expect(server.configuration).toEqual(content("mine"));
    expect(status().dropped).toBeNull();
  });

  it("an edit made while theirs is loaded is not dropped", async () => {
    await conflict();
    const loading = sync.loadServerVersion();
    await wait(50);
    edit("mine, later");
    await wait(1_000);
    expect(await loading).toBe("failed");
    expect(editor.configuration).toEqual(content("mine, later"));
    expect(status()).toMatchObject({ state: "conflict", dropped: null });
    expect(kept()).toEqual([]);
  });

  it("an edit and a lock while theirs is loaded: not said to be done", async () => {
    await conflict();
    const loading = sync.loadServerVersion();
    await wait(50);
    edit("mine, later");
    await acquire();
    await wait(1_000);
    expect(await loading).toBe("failed");
    expect(editor.configuration).toEqual(content("mine, later"));
    expect(status().dropped).toBeNull();
  });

  it("a lock while theirs is loaded: done all the same", async () => {
    await conflict();
    const loading = sync.loadServerVersion();
    await wait(50);
    await acquire();
    await wait(1_000);
    expect(await loading).toBe("done");
    expect(editor.configuration).toEqual(content("theirs"));
    expect(status().dropped).toMatchObject({ whose: "mine" });
  });

  it("keep mine, and theirs changes again: asks again", async () => {
    await conflict();
    server.nextPuts.push(async () => {
      changeElsewhere("theirs again");
    });
    expect(await sync.keepLocalEdits()).toBe("failed");
    expect(status().state).toBe("conflict");
    expect(server.configuration).toEqual(content("theirs again"));
  });
});

describe("another project, or another user", () => {
  it("a save pending in the project before stays its own", async () => {
    let answer = () => {};
    server.nextPuts.push(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return json(200, { version: 5 });
    });
    edit("of the first");
    await wait(2_000);
    await acquire();
    sync.closeProject();
    server.version = 1;
    server.configuration = content("of the other");
    open(OTHER);
    expect(status()).toMatchObject({
      projectId: OTHER,
      state: "idle",
      lock: null,
      hasUnsavedEdits: false,
    });
    answer();
    await wait(60_000);
    expect(server.puts.map(({ project }) => project)).toEqual([PROJECT]);
    expect(sync.getBaseVersion()).toBe(1);
    expect(status().state).toBe("idle");
  });

  it("listens to the open project only", async () => {
    const first = FakeWebSocket.last;
    await acquire();
    open(OTHER);
    expect(status()).toMatchObject({ state: "idle", lock: null });
    expect(first.closed).toBe(true);
    expect(FakeWebSocket.last.url).toContain(OTHER);
    sync.closeProject();
    expect(FakeWebSocket.last.closed).toBe(true);
    expect(FakeWebSocket.all).toHaveLength(2);
  });

  it("starts again for another user, and stops without one", async () => {
    FakeWebSocket.last.drop(1008, "project_unavailable: Not accessible");
    await wait(600_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    sync.initialize({ userId: "u2" });
    expect(FakeWebSocket.all).toHaveLength(2);
    sync.initialize({ userId: null });
    expect(FakeWebSocket.last.closed).toBe(true);
    await wait(600_000);
    expect(FakeWebSocket.all).toHaveLength(2);
  });
});
