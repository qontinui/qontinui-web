import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastWarning = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
    warning: (...a: unknown[]) => toastWarning(...a),
  },
}));

/**
 * The modal reaches the network only through `httpClient` (the typed
 * `/operations` client), so that is what is mocked, by specifier. Every case
 * below installs one `route(url, init)` answering with a response-shaped
 * object; `get` mirrors `HttpClient.get` over it (the body on a 2xx, the
 * client's own `GET <url> failed: <status> - <body>` rejection otherwise), and
 * `fetch` — the spawn POST — hands the response back as is.
 */
type Route = (url: string, init?: { body?: string }) => Promise<unknown>;
const net = vi.hoisted(() => ({
  route: ((_url: string) =>
    Promise.reject(new Error("net.route not wired"))) as (
    url: string,
    init?: { body?: string }
  ) => Promise<unknown>,
}));
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (url: string, init?: { body?: string }) => net.route(url, init),
  },
}));

import { SpawnModal } from "./SpawnModal";

/**
 * SpawnModal — automatic placement vs a named-device pin (plan
 * `2026-09-20-runner-selector-drives-a-transport-not-a-target` Phase 5; coord
 * half qontinui-coord#2403).
 *
 * The device roster is served EMPTY so the manual input is armed: that makes
 * "no device" and "this device" each one keystroke apart, with no Radix
 * portal in the way. NOTE: `tsconfig.json` excludes `.test.tsx`, so keep the
 * props in sync with `app/(app)/admin/coord/spawn/page.tsx` by hand.
 */

const DEVICE = "eb2155ed-4152-4a91-be82-5d4346f717fc";

let spawnResponses: Array<{ status: number; body: unknown }>;
let spawnBodies: Array<Record<string, unknown>>;

function respond(status: number, body: unknown) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body),
    text: async () => text,
  };
}

beforeEach(() => {
  spawnResponses = [];
  spawnBodies = [];
  toastSuccess.mockReset();
  toastError.mockReset();
  toastWarning.mockReset();
  net.route = ((url, init) => {
    const u = String(url);
    if (u.includes("/claude-accounts")) {
      return Promise.resolve(
        respond(200, { accounts: [], table_provisioned: true })
      );
    }
    if (u.includes("/fleet/health")) {
      return Promise.resolve(respond(200, { devices: [], count: 0 }));
    }
    if (u.includes("/agents/spawn")) {
      spawnBodies.push(JSON.parse(String(init?.body)));
      const next = spawnResponses.shift() ?? { status: 200, body: {} };
      return Promise.resolve(respond(next.status, next.body));
    }
    return Promise.reject(new Error(`unexpected fetch ${u}`));
  }) satisfies Route;
});

afterEach(() => {
  cleanup();
});

async function openReady(
  user: ReturnType<typeof userEvent.setup>,
  onClose: () => void = () => {}
) {
  render(<SpawnModal open onClose={onClose} />);
  await screen.findByTestId("coord-spawn-device-input");
  await user.click(screen.getByTestId("coord-spawn-repo-qontinui-web"));
  await user.type(screen.getByTestId("coord-spawn-initial-prompt"), "go");
}

/** Pasted, not typed: typing renders the whole modal once per character. */
async function pinDevice(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("coord-spawn-device-input"));
  await user.paste(DEVICE);
}

function submit(user: ReturnType<typeof userEvent.setup>) {
  return user.click(screen.getByTestId("coord-spawn-submit"));
}

describe("SpawnModal placement — the request", () => {
  it("defaults to AUTOMATIC: submittable with no device, and omits target_device_id", async () => {
    const user = userEvent.setup();
    await openReady(user);

    const mode = screen.getByTestId("coord-spawn-placement-mode");
    expect(mode.getAttribute("data-placement")).toBe("automatic");
    expect(mode.textContent).toMatch(/picked for you/i);

    const btn = screen.getByTestId("coord-spawn-submit") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    spawnResponses.push({
      status: 200,
      body: { agent_id: "a1", target_device_id: DEVICE, placed_by: "coord" },
    });
    await submit(user);

    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0]).not.toHaveProperty("target_device_id");
    expect(spawnBodies[0]).not.toHaveProperty("override_drain");
  });

  it("sends a named device as the pin, and says it is a checked pin", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await pinDevice(user);

    const mode = screen.getByTestId("coord-spawn-placement-mode");
    expect(mode.getAttribute("data-placement")).toBe("pin");
    expect(mode.textContent).toMatch(/nothing starts and you are told why/);

    await submit(user);
    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0].target_device_id).toBe(DEVICE);
  });

  it("'Use automatic placement' drops the pin", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await pinDevice(user);
    await user.click(screen.getByTestId("coord-spawn-device-automatic"));
    expect(
      screen
        .getByTestId("coord-spawn-placement-mode")
        .getAttribute("data-placement")
    ).toBe("automatic");
    await submit(user);
    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0]).not.toHaveProperty("target_device_id");
  });

  it("sends required_capabilities when typed", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await user.type(
      screen.getByTestId("coord-spawn-capabilities"),
      "os:linux, docker"
    );
    await submit(user);
    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0].required_capabilities).toEqual([
      "os:linux",
      "docker",
    ]);
  });
});

describe("SpawnModal placement — the outcome", () => {
  it("shows where a coord-placed session went, and that coord chose it", async () => {
    const user = userEvent.setup();
    await openReady(user);
    spawnResponses.push({
      status: 200,
      body: { agent_id: "a1", target_device_id: DEVICE, placed_by: "coord" },
    });
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    const msg = String(toastSuccess.mock.calls[0][0]);
    expect(msg).toContain(DEVICE);
    expect(msg).toMatch(/picked automatically/);
  });

  it("says a pinned session went to the device you named", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await pinDevice(user);
    spawnResponses.push({
      status: 200,
      body: { agent_id: "a1", target_device_id: DEVICE, placed_by: "pin" },
    });
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(String(toastSuccess.mock.calls[0][0])).toMatch(
      /the computer you chose/
    );
  });
});

describe("SpawnModal placement — refusals", () => {
  async function refusedWith(
    body: Record<string, unknown>,
    opts: { pin: boolean }
  ) {
    const user = userEvent.setup();
    await openReady(user);
    if (opts.pin) await pinDevice(user);
    // The web envelope: coord's keys spliced into the top level.
    spawnResponses.push({
      status: 409,
      body: { message: "x", timestamp: 1, path: "p", ...body },
    });
    await submit(user);
    const panel = await screen.findByTestId("coord-spawn-refusal");
    return { user, panel };
  }

  it("pin_ineligible offline names the device and the way out", async () => {
    const { panel } = await refusedWith(
      { error: "pin_ineligible", reason: "offline", missing_capabilities: [] },
      { pin: true }
    );
    expect(panel.getAttribute("data-refusal")).toBe("pin_ineligible");
    // Not in the roster, so the headline names it plainly — the raw id is
    // on the detail line, never the headline (R8).
    expect(screen.getByTestId("coord-spawn-error").textContent).toBe(
      "The device you named is offline"
    );
    expect(
      screen.getByTestId("coord-spawn-refusal-detail").textContent
    ).toContain(DEVICE);
    expect(
      screen.getByTestId("coord-spawn-refusal-remedy").textContent
    ).toMatch(/“Automatic”/);
    expect(screen.queryByTestId("coord-spawn-override-drain")).toBeNull();
  });

  it("pin_ineligible missing_capabilities lists them", async () => {
    await refusedWith(
      {
        error: "pin_ineligible",
        reason: "missing_capabilities",
        missing_capabilities: ["docker"],
      },
      { pin: true }
    );
    expect(screen.getByTestId("coord-spawn-error").textContent).toMatch(
      /does not have docker/
    );
  });

  it("no_eligible_device renders its outcome", async () => {
    const { panel } = await refusedWith(
      { error: "no_eligible_device", outcome: "all_capable_at_capacity" },
      { pin: false }
    );
    expect(panel.getAttribute("data-refusal")).toBe("no_eligible_device");
    expect(screen.getByTestId("coord-spawn-error").textContent).toMatch(
      /is full/
    );
  });

  it("drain_unreadable says spawns fail closed and offers no override", async () => {
    await refusedWith({ error: "drain_unreadable", hint: "h" }, { pin: true });
    expect(screen.getByTestId("coord-spawn-error").textContent).toMatch(
      /could not be read, so nothing is started/
    );
    expect(screen.queryByTestId("coord-spawn-override-drain")).toBeNull();
  });

  it("a drained NAMED device offers the override, which re-sends with override_drain", async () => {
    const { user } = await refusedWith(
      { error: "device_drained", reason: "rebuild", device_id: DEVICE },
      { pin: true }
    );
    const override = screen.getByTestId("coord-spawn-override-drain");
    spawnResponses.push({
      status: 200,
      body: { agent_id: "a2", target_device_id: DEVICE, placed_by: "pin" },
    });
    await user.click(override);
    await waitFor(() => expect(spawnBodies).toHaveLength(2));
    expect(spawnBodies[0]).not.toHaveProperty("override_drain");
    expect(spawnBodies[1].override_drain).toBe(true);
    expect(spawnBodies[1].target_device_id).toBe(DEVICE);
  });

  it("a drained COORD-PLACED device offers no override", async () => {
    await refusedWith(
      { error: "device_drained", reason: "rebuild", device_id: DEVICE },
      { pin: false }
    );
    expect(
      screen.getByTestId("coord-spawn-refusal-remedy").textContent
    ).toMatch(/Try again/);
    expect(screen.queryByTestId("coord-spawn-override-drain")).toBeNull();
  });

  it("changing the device clears a refusal and its override offer", async () => {
    const { user } = await refusedWith(
      { error: "device_drained", device_id: DEVICE },
      { pin: true }
    );
    expect(screen.getByTestId("coord-spawn-override-drain")).toBeTruthy();
    await user.click(screen.getByTestId("coord-spawn-device-automatic"));
    expect(screen.queryByTestId("coord-spawn-refusal")).toBeNull();
    expect(screen.queryByTestId("coord-spawn-override-drain")).toBeNull();
  });
});

describe("SpawnModal placement — a refusal describes the form that was sent", () => {
  it("the device and capability inputs are disabled while a spawn is in flight", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await pinDevice(user);

    // Hold the spawn response open.
    let release: (v: unknown) => void = () => {};
    const held = new Promise((r) => {
      release = r;
    });
    net.route = ((url, init) => {
      const u = String(url);
      if (u.includes("/agents/spawn")) {
        spawnBodies.push(JSON.parse(String(init?.body)));
        return held.then(() =>
          respond(409, { error: "device_drained", device_id: DEVICE })
        );
      }
      return Promise.resolve(respond(200, { devices: [], accounts: [] }));
    }) satisfies Route;

    await submit(user);
    // A late refusal can never describe a form the operator has since
    // changed, because the form cannot change until it lands.
    const input = screen.getByTestId(
      "coord-spawn-device-input"
    ) as HTMLInputElement;
    const caps = screen.getByTestId(
      "coord-spawn-capabilities"
    ) as HTMLInputElement;
    const back = screen.getByTestId(
      "coord-spawn-device-automatic"
    ) as HTMLButtonElement;
    expect(input.disabled).toBe(true);
    expect(caps.disabled).toBe(true);
    expect(back.disabled).toBe(true);

    release(undefined);
    await screen.findByTestId("coord-spawn-refusal");
    expect(input.disabled).toBe(false);
    expect(caps.disabled).toBe(false);
    // The refusal is for the device still on screen, so the override stands.
    expect(screen.getByTestId("coord-spawn-override-drain")).toBeTruthy();
  });

  it("editing the capabilities clears a refusal they caused", async () => {
    const user = userEvent.setup();
    await openReady(user);
    spawnResponses.push({
      status: 409,
      body: {
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["gpu"],
      },
    });
    await user.type(screen.getByTestId("coord-spawn-capabilities"), "gpu");
    await submit(user);
    await screen.findByTestId("coord-spawn-refusal");
    await user.clear(screen.getByTestId("coord-spawn-capabilities"));
    expect(screen.queryByTestId("coord-spawn-refusal")).toBeNull();
  });

  it("a no_capable_device refusal that only owes probes says to wait, not to start a machine", async () => {
    const user = userEvent.setup();
    await openReady(user);
    spawnResponses.push({
      status: 409,
      body: {
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["cred:gh"],
        online_devices: 1,
        unprobed_online_devices: 1,
        stale_capable: 0,
      },
    });
    await user.type(screen.getByTestId("coord-spawn-capabilities"), "cred:gh");
    await submit(user);
    await screen.findByTestId("coord-spawn-refusal");
    expect(
      screen.getByTestId("coord-spawn-refusal-detail").textContent
    ).toMatch(/1 computer online has not yet run the credential probes/);
    const remedy = screen.getByTestId("coord-spawn-refusal-remedy").textContent;
    expect(remedy).toMatch(/Try again once those computers have checked/);
    expect(remedy).not.toMatch(/Start a computer/i);
  });
});

describe("SpawnModal placement — no readable answer", () => {
  it("a 2xx whose body cannot be parsed says the spawn may have landed", async () => {
    const user = userEvent.setup();
    await openReady(user);
    spawnResponses.push({ status: 200, body: "not json" });
    await submit(user);
    const panel = await screen.findByTestId("coord-spawn-refusal");
    expect(panel.getAttribute("data-refusal")).toBe("outcome_unknown");
    expect(screen.getByTestId("coord-spawn-error").textContent).toMatch(
      /may or may not have started/
    );
    expect(
      screen.getByTestId("coord-spawn-refusal-remedy").textContent
    ).toMatch(/Look under Sessions/);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a transport failure on send says the spawn may have landed, never 'did not complete'", async () => {
    const user = userEvent.setup();
    await openReady(user);
    net.route = ((url) =>
      String(url).includes("/agents/spawn")
        ? Promise.reject(new TypeError("Failed to fetch"))
        : Promise.resolve(
            respond(200, { devices: [], accounts: [] })
          )) satisfies Route;
    await submit(user);
    const panel = await screen.findByTestId("coord-spawn-refusal");
    expect(panel.getAttribute("data-refusal")).toBe("outcome_unknown");
    expect(panel.textContent).not.toMatch(/did not complete/);
    expect(panel.textContent).toMatch(/Failed to fetch/);
  });
});

describe("SpawnModal placement — capabilities an older coord ignored", () => {
  it("warns, not succeeds, when capabilities were sent and placed_by is absent", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await pinDevice(user);
    await user.type(screen.getByTestId("coord-spawn-capabilities"), "docker");
    spawnResponses.push({
      status: 200,
      body: { agent_id: "a1", target_device_id: DEVICE },
    });
    await submit(user);
    await waitFor(() => expect(toastWarning).toHaveBeenCalled());
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(String(toastWarning.mock.calls[0][0])).toMatch(
      /must have was NOT checked/
    );
  });
});

describe("SpawnModal: the request of a caller that passes no instructions", () => {
  // The whole body, key by key: a new default here would change what every
  // opening page starts.
  it("New session sends the prompt and the repository, nothing else", async () => {
    const user = userEvent.setup();
    await openReady(user);
    await submit(user);
    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0]).toEqual({
      repos: [{ repo: "qontinui-web" }],
      initial_prompt: "go",
    });
  });

  it("a plan row sends its plan and phase too, and every option that was set", async () => {
    const user = userEvent.setup();
    render(
      <SpawnModal
        open
        onClose={() => {}}
        planSlug="2026-08-25-example-plan"
        workUnit={{ title: "Example", status: "in_progress", has_body: true }}
        initialPhase="Phase 4"
      />
    );
    await screen.findByTestId("coord-spawn-device-input");
    expect(screen.getByTestId("coord-spawn-initial-prompt")).toHaveValue("");
    // Folded, and still said: it is sent.
    expect(screen.getByTestId("coord-spawn-set-options")).toHaveTextContent(
      "Set: phase 4"
    );
    await user.click(screen.getByTestId("coord-spawn-more"));
    await user.type(screen.getByTestId("coord-spawn-intent"), "fix it");
    await user.type(screen.getByTestId("coord-spawn-overlap-paths"), "a.ts");
    await user.click(screen.getByTestId("coord-spawn-repo-qontinui-web"));
    await user.type(screen.getByTestId("coord-spawn-other-repos"), "acme/x");
    await user.type(screen.getByTestId("coord-spawn-initial-prompt"), "go");
    await submit(user);
    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0]).toEqual({
      work_unit_slug: "2026-08-25-example-plan",
      plan_phase: 4,
      repos: [{ repo: "qontinui-web" }, { repo: "acme/x" }],
      intent: "fix it",
      declared_overlap_paths: ["a.ts"],
      initial_prompt: "go",
    });
  });
});

describe("SpawnModal: instructions from the opening page", () => {
  const TEXT = "Do this.\n<img src=x onerror=alert(1)> **now**";
  const field = () =>
    screen.getByTestId("coord-spawn-initial-prompt") as HTMLTextAreaElement;

  it("puts them in the editable field as plain text and sends nothing by itself", async () => {
    const user = userEvent.setup();
    render(<SpawnModal open onClose={() => {}} instructions={TEXT} />);
    await screen.findByTestId("coord-spawn-device-input");
    expect(field().value).toBe(TEXT);
    expect(document.querySelector("img")).toBeNull();
    expect(
      screen.getByTestId("coord-spawn-prompt-seed-notice")
    ).toHaveTextContent(/agents may have written parts of it/);
    // No repository, computer or account came with them.
    expect(screen.getByTestId("coord-spawn-needed")).toHaveTextContent(
      "Still needed: a repository."
    );
    expect(screen.getByTestId("coord-spawn-submit")).toBeDisabled();
    expect(spawnBodies).toHaveLength(0);

    await user.click(screen.getByTestId("coord-spawn-repo-qontinui-web"));
    await user.type(field(), " And test it.");
    expect(spawnBodies).toHaveLength(0);
    await submit(user);
    await waitFor(() => expect(spawnBodies).toHaveLength(1));
    expect(spawnBodies[0]).toEqual({
      repos: [{ repo: "qontinui-web" }],
      initial_prompt: `${TEXT} And test it.`,
    });
  });

  it("keeps the operator's changes when the page behind renders newer text, and on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(
      <SpawnModal open onClose={onClose} instructions="first" />
    );
    await screen.findByTestId("coord-spawn-device-input");
    await user.type(field(), " changed");
    rerender(<SpawnModal open onClose={onClose} instructions="second" />);
    expect(field().value).toBe("first changed");
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByTestId("coord-spawn-cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lets 'write the plan first' win when the plan has no document", async () => {
    render(
      <SpawnModal
        open
        onClose={() => {}}
        planSlug="2026-09-01-x"
        workUnit={{ title: "T", status: "vetted", has_body: false }}
        instructions="Implement this plan."
      />
    );
    await screen.findByTestId("coord-spawn-device-input");
    expect(field().value).toContain("AUTHOR the plan");
    expect(field().value).not.toContain("Implement this plan.");
    expect(screen.getByTestId("coord-spawn-needed")).toHaveTextContent(
      "your tick at the plan document notice, a repository"
    );
  });

  it("selects the repositories the plan names only when asked", async () => {
    const user = userEvent.setup();
    render(
      <SpawnModal
        open
        onClose={() => {}}
        instructions="go"
        namedRepos={["qontinui-web", "gears"]}
      />
    );
    await screen.findByTestId("coord-spawn-device-input");
    expect(
      screen.getByTestId("coord-spawn-repo-qontinui-web")
    ).not.toBeChecked();
    await user.click(screen.getByTestId("coord-spawn-select-named"));
    expect(screen.getByTestId("coord-spawn-repo-qontinui-web")).toBeChecked();
    expect(screen.getByTestId("coord-spawn-other-repos")).toHaveValue("gears");
    expect(screen.queryByTestId("coord-spawn-named-repos")).toBeNull();
  });

  it.each(["verifying", "4.2", "Phase 4-5", "2026"])(
    "says that the phase “%s” is not sent",
    async (phase) => {
      render(
        <SpawnModal
          open
          onClose={() => {}}
          planSlug="2026-08-25-example-plan"
          initialPhase={phase}
        />
      );
      await screen.findByTestId("coord-spawn-device-input");
      expect(screen.getByTestId("coord-spawn-set-options")).toHaveTextContent(
        `phase “${phase}” names no single phase, so it is not sent`
      );
    }
  );

  it("cannot be closed while the request runs", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let answer: () => void = () => {};
    const route = net.route;
    net.route = (url, init) =>
      url.includes("/agents/spawn")
        ? new Promise((resolve) => {
            answer = () => resolve(respond(200, { agent_id: "a" }));
          })
        : route(url, init);
    await openReady(user, onClose);
    await submit(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    answer();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
