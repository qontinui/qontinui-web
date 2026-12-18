import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: vi.fn(),
    fetch: (...args: unknown[]) => fetchMock(...args),
  },
}));

// `vi.hoisted` because the sonner factory dereferences the object EAGERLY
// (`toast: toastMock`), unlike the httpClient factory above whose arrow
// function defers until call time.
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toastMock }));

import {
  CiNodeConfigPanel,
  canResendUnchanged,
  configsEqual,
  consentRelayHeadline,
  dispatchRefusalCopy,
  parseConcurrencyInput,
  reachabilityCopy,
  validateRepoEntry,
} from "./CiNodeConfigPanel";
import type { CiNodeConfigState, Machine } from "@/services/devenv-api";

/**
 * Tests for the per-machine CI-node consent surface (plan
 * `2026-08-07-runner-local-ci-parity-and-web-configuration`, Phase 4).
 *
 * The assertions here are the plan's UX GATES expressed executably, not
 * decoration. An option that fails one of them is rejected even if it wins on
 * power, so each gate gets a test that would fail if the gate were softened:
 * the consequence must precede the toggle; there must be no bulk allow-all;
 * allowlisting must be per-repo and reversible; and a device that cannot
 * receive the settings must be rendered as such rather than as applied.
 */

const MACHINE: Machine = {
  id: "m-1",
  name: "workshop",
  hostname: "workshop.local",
  description: null,
  key_prefix: "mk_abc",
  enrolled: true,
  last_seen_at: "2026-08-07T10:00:00Z",
  revoked: false,
  environment_id: null,
  coord_device_id: "d-1",
  created_at: "2026-08-01T10:00:00Z",
  updated_at: "2026-08-01T10:00:00Z",
};

function state(overrides: Partial<CiNodeConfigState> = {}): CiNodeConfigState {
  return {
    machine_id: "m-1",
    coord_device_id: "d-1",
    requested: {
      enabled: false,
      max_concurrent_builds: null,
      repo_allowlist: [],
      min_free_disk_gb: 20,
    },
    configured: false,
    requested_at: null,
    dispatched_at: null,
    reachability: "online",
    dispatched: null,
    dispatch_status: null,
    dispatch_error: null,
    dispatch_detail: null,
    ...overrides,
  };
}

/**
 * The two refusals coord actually produces on this route, as the backend
 * forwards them: status + machine code + coord's own sentence.
 *
 * `repo_allowlist_wildcard` is a 400 the user typed and can fix here;
 * `device_not_found_in_tenant` is a 404 about which account owns the machine
 * and is not fixable in this form. Both used to arrive as
 * `"coord rejected the dispatch (HTTP 4xx)"` — the same bare number.
 */
const WILDCARD_REFUSAL = {
  dispatched: false as const,
  dispatch_status: 400,
  dispatch_error: "repo_allowlist_wildcard",
  dispatch_detail:
    'repo_allowlist entry "qontinui/*" contains a wildcard: there is no ' +
    "allow-everything value — every repo this device may build is listed " +
    "explicitly, one entry at a time",
};

const OWNERSHIP_REFUSAL = {
  dispatched: false as const,
  dispatch_status: 404,
  dispatch_error: "device_not_found_in_tenant",
  dispatch_detail: "device d-1 is not registered to your tenant",
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  fetchMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  toastMock.warning.mockReset();
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("validateRepoEntry", () => {
  it("rejects a wildcard with its own message, not a generic format error", () => {
    // The point of the dedicated message: someone reaching for "allow
    // everything" is told the affordance does not exist, rather than guessing
    // at a pattern until something is accepted.
    expect(validateRepoEntry("*", [])).toMatch(/no wildcard/i);
    expect(validateRepoEntry("qontinui/*", [])).toMatch(/no wildcard/i);
    expect(validateRepoEntry("all", [])).toMatch(/no wildcard/i);
  });

  it("accepts `owner/name` and a bare repo name — the runner's two forms", () => {
    expect(validateRepoEntry("qontinui/qontinui-web", [])).toBeNull();
    expect(validateRepoEntry("qontinui-web", [])).toBeNull();
  });

  it("rejects empties, junk and duplicates", () => {
    expect(validateRepoEntry("   ", [])).toBeTruthy();
    expect(validateRepoEntry("owner/name/extra", [])).toBeTruthy();
    expect(validateRepoEntry("owner name", [])).toBeTruthy();
    expect(validateRepoEntry("a/b", ["a/b"])).toMatch(/already/i);
  });
});

describe("reachabilityCopy", () => {
  it("keeps `unknown` distinct from `offline`", () => {
    // "we could not ask coord" is a statement about qontinui.io; "the device is
    // not connected" is a statement about the machine. Collapsing them would
    // assert something about the machine on no evidence.
    expect(reachabilityCopy("unknown").message).toMatch(/could not check/i);
    expect(reachabilityCopy("offline").message).toMatch(/not connected/i);
    expect(reachabilityCopy("unknown").badge).not.toEqual(
      reachabilityCopy("offline").badge
    );
  });
});

describe("dispatchRefusalCopy", () => {
  it("returns nothing when nothing was refused", () => {
    expect(dispatchRefusalCopy(state())).toBeNull(); // a read: dispatched === null
    expect(dispatchRefusalCopy(state({ dispatched: true }))).toBeNull();
  });

  it("separates a refusal the user can fix from one they cannot", () => {
    const wildcard = dispatchRefusalCopy(state(WILDCARD_REFUSAL));
    const ownership = dispatchRefusalCopy(state(OWNERSHIP_REFUSAL));

    expect(wildcard?.fixableHere).toBe(true);
    expect(ownership?.fixableHere).toBe(false);
    // Different headlines, so the two never read as the same event.
    expect(wildcard?.headline).not.toBe(ownership?.headline);
    // Coord's own sentence is carried through both, verbatim.
    expect(wildcard?.detail).toBe(WILDCARD_REFUSAL.dispatch_detail);
    expect(ownership?.detail).toBe(OWNERSHIP_REFUSAL.dispatch_detail);
  });

  it("branches on status, not on prose", () => {
    // Same status, unrecognisable message: still classed as fixable-here. The
    // class must survive coord re-wording its explanation.
    const reworded = dispatchRefusalCopy(
      state({ ...WILDCARD_REFUSAL, dispatch_detail: "nope" })
    );
    expect(reworded?.fixableHere).toBe(true);
    expect(reworded?.headline).toBe(
      dispatchRefusalCopy(state(WILDCARD_REFUSAL))?.headline
    );
  });

  it("keeps 'never answered' distinct from 'answered no'", () => {
    const unreachable = dispatchRefusalCopy(
      state({ dispatched: false, dispatch_detail: "coord is not reachable" })
    );
    const unpaired = dispatchRefusalCopy(
      state({
        dispatched: false,
        reachability: "unlinked",
        dispatch_detail: "This machine is not paired with a runner.",
      })
    );
    const refused = dispatchRefusalCopy(state(OWNERSHIP_REFUSAL));

    expect(unreachable?.headline).not.toBe(refused?.headline);
    expect(unpaired?.headline).not.toBe(unreachable?.headline);
    // None of the no-answer states may read as a rejection of the settings.
    for (const copy of [unreachable, unpaired]) {
      expect(copy?.fixableHere).toBe(false);
      expect(copy?.headline).not.toMatch(/not accepted|not allowed/i);
    }
  });

  it("still says something honest for a status it has no copy for", () => {
    const weird = dispatchRefusalCopy(
      state({ dispatched: false, dispatch_status: 503, dispatch_error: null })
    );
    expect(weird).not.toBeNull();
    expect(weird?.fixableHere).toBe(false);
    expect(weird?.headline).toMatch(/saved here/i);
  });
});

describe("configsEqual", () => {
  const base = {
    enabled: false,
    max_concurrent_builds: 1,
    repo_allowlist: ["a/b"],
    min_free_disk_gb: 20,
  };

  it("is true for an identical config and false for any single change", () => {
    expect(configsEqual(base, { ...base })).toBe(true);
    expect(configsEqual(base, { ...base, enabled: true })).toBe(false);
    expect(configsEqual(base, { ...base, repo_allowlist: [] })).toBe(false);
    expect(configsEqual(base, { ...base, min_free_disk_gb: 21 })).toBe(false);
  });

  it("treats 'use the host's suggestion' (null) as its own value", () => {
    const suggested = { ...base, max_concurrent_builds: null };
    expect(configsEqual(suggested, { ...suggested })).toBe(true);
    // null is not 1, and 1 is not null — either direction is a real change.
    expect(configsEqual(suggested, base)).toBe(false);
    expect(configsEqual(base, suggested)).toBe(false);
  });
});

describe("parseConcurrencyInput", () => {
  it("commits a typed number, clamped into the server's 1-64 band", () => {
    expect(parseConcurrencyInput("3", null)).toBe(3);
    expect(parseConcurrencyInput("0", null)).toBe(1);
    expect(parseConcurrencyInput("500", 2)).toBe(64);
  });

  it("never turns an empty or junk box into a number or into null", () => {
    // Clearing the box is not an instruction: the previous value stands,
    // whether that was an explicit number or the host's suggestion.
    expect(parseConcurrencyInput("", null)).toBeNull();
    expect(parseConcurrencyInput("", 4)).toBe(4);
    expect(parseConcurrencyInput("abc", 4)).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

describe("CiNodeConfigPanel", () => {
  it("states the consequence BEFORE the toggle, in the DOM order a reader follows", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    const { container } = render(<CiNodeConfigPanel machine={MACHINE} />);

    const consent = await screen.findByTestId("ci-node-consent");
    const toggle = screen.getByTestId("ci-node-enabled");

    // Naming what the consent copy must actually say — that the repo, not
    // qontinui.io, supplies the commands, and that they run on this machine.
    expect(consent.textContent).toMatch(/run on/i);
    expect(consent.textContent).toMatch(/\.qontinui\/ci\.toml/);
    expect(consent.textContent).toMatch(/your hardware/i);

    // DOCUMENT_POSITION_FOLLOWING: the toggle comes after the consent block.
    // A consequence placed after the control is a justification, not a warning.
    expect(
      consent.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(container).toBeTruthy();
  });

  it("ships off with an empty allowlist and says an empty list runs nothing", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);

    const toggle = await screen.findByTestId("ci-node-enabled");
    expect(toggle).toHaveAttribute("data-state", "unchecked");
    expect(screen.getByTestId("ci-node-allowlist-empty").textContent).toMatch(
      /nothing can build/i
    );
    // Never configured from here => the runner's own file is untouched, and
    // the panel says so rather than implying it enforced "off".
    expect(screen.getByTestId("ci-node-never-configured")).toBeTruthy();
  });

  it("offers no bulk allow-all affordance anywhere in the panel", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: {
            enabled: true,
            max_concurrent_builds: 2,
            repo_allowlist: ["qontinui/qontinui-web"],
            min_free_disk_gb: 20,
          },
          configured: true,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const panel = await screen.findByTestId("ci-node-panel");

    // No control whose accessible name promises everything at once.
    for (const control of within(panel).queryAllByRole("button")) {
      expect(control.textContent ?? "").not.toMatch(
        /allow all|all repos|everything|select all/i
      );
    }
    // And the input path refuses a wildcard rather than quietly storing one.
    fireEvent.change(screen.getByTestId("ci-node-repo-input"), {
      target: { value: "*" },
    });
    fireEvent.click(screen.getByTestId("ci-node-repo-add"));
    expect(screen.getByTestId("ci-node-repo-error").textContent).toMatch(
      /no wildcard/i
    );
    expect(
      within(screen.getByTestId("ci-node-allowlist-items")).getAllByRole(
        "listitem"
      )
    ).toHaveLength(1);
  });

  it("adds a repo one at a time and removes it again", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    fireEvent.change(screen.getByTestId("ci-node-repo-input"), {
      target: { value: " qontinui/qontinui-web " },
    });
    fireEvent.click(screen.getByTestId("ci-node-repo-add"));

    const items = screen.getByTestId("ci-node-allowlist-items");
    expect(within(items).getAllByRole("listitem")).toHaveLength(1);
    expect(items.textContent).toContain("qontinui/qontinui-web");

    // Reversible without a surprise: one entry out, no confirmation theatre,
    // and nothing is sent to the machine until Apply.
    fireEvent.click(
      screen.getByTestId("ci-node-repo-remove-qontinui/qontinui-web")
    );
    expect(screen.getByTestId("ci-node-allowlist-empty")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renders an offline device as undelivered, never as applied", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          reachability: "offline",
          configured: true,
          requested_at: "2026-08-07T11:00:00Z",
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);

    const banner = await screen.findByTestId("ci-node-reachability");
    expect(banner).toHaveAttribute("data-reachability", "offline");
    expect(banner.textContent).toMatch(/not connected/i);

    const delivery = screen.getByTestId("ci-node-delivery");
    expect(delivery.textContent).toMatch(/never successfully sent/i);
    expect(delivery.textContent).toMatch(/cannot read/i);
    // The strong word is never used about an undelivered config.
    expect(delivery.textContent).not.toMatch(/\bactive\b|\bin effect\b/i);
  });

  /** Drive a save whose PUT resolves to `next`, and return once it settled. */
  async function applyAndAwaitRefusal(
    next: Partial<CiNodeConfigState>
  ): Promise<HTMLElement> {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    fireEvent.click(screen.getByTestId("ci-node-enabled"));
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: {
            enabled: true,
            max_concurrent_builds: 1,
            repo_allowlist: [],
            min_free_disk_gb: 20,
          },
          configured: true,
          requested_at: "2026-08-07T11:00:00Z",
          ...next,
        })
      )
    );
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    return await screen.findByTestId("ci-node-dispatch-refusal");
  }

  it("reports a rejected dispatch as saved-but-not-delivered", async () => {
    const refusal = await applyAndAwaitRefusal(OWNERSHIP_REFUSAL);
    expect(refusal.textContent).toContain(OWNERSHIP_REFUSAL.dispatch_detail);

    // A warning, not a success: the save happened, the delivery did not.
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalled());
    expect(toastMock.success).not.toHaveBeenCalled();

    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toMatchObject({ enabled: true });
  });

  it("renders a wildcard refusal's own explanation, not a bare status", async () => {
    const refusal = await applyAndAwaitRefusal(WILDCARD_REFUSAL);

    // coord's sentence reaches the person who typed the value.
    expect(screen.getByTestId("ci-node-dispatch-detail").textContent).toContain(
      "one entry at a time"
    );
    expect(refusal.textContent).toMatch(/not accepted/i);
    // ...and it says this is theirs to fix, because it is.
    expect(refusal).toHaveAttribute("data-fixable-here", "true");
    expect(screen.getByTestId("ci-node-dispatch-fixable")).toBeTruthy();

    // The regression this replaces: the reason collapsed to "(HTTP 400)".
    expect(refusal.textContent).not.toMatch(/HTTP \d{3}/);
    // Never a success.
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalled());
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("renders an ownership refusal as not-found, never as a format error", async () => {
    const refusal = await applyAndAwaitRefusal(OWNERSHIP_REFUSAL);

    expect(refusal).toHaveAttribute("data-dispatch-status", "404");
    expect(refusal).toHaveAttribute(
      "data-dispatch-error",
      "device_not_found_in_tenant"
    );
    expect(refusal.textContent).toMatch(
      /not one your account can send settings to/i
    );
    expect(screen.getByTestId("ci-node-dispatch-detail").textContent).toContain(
      "not registered to your tenant"
    );

    // The two refusal classes must not be confusable. Nothing here may suggest
    // the values in this form are wrong, and nothing may invite a retry-as-is.
    expect(refusal).toHaveAttribute("data-fixable-here", "false");
    expect(screen.queryByTestId("ci-node-dispatch-fixable")).toBeNull();
    expect(refusal.textContent).not.toMatch(
      /wildcard|owner\/name|adjust the values/i
    );

    await waitFor(() => expect(toastMock.warning).toHaveBeenCalled());
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("keeps a coordinator that never answered distinct from one that refused", async () => {
    // No `dispatch_status`: coord was never reached, so there is no refusal to
    // report. "We could not ask" must not be drawn as "the answer was no".
    const refusal = await applyAndAwaitRefusal({
      dispatched: false,
      dispatch_detail:
        "Coord is temporarily unavailable (likely a rolling deploy); retry shortly.",
    });
    expect(refusal).toHaveAttribute("data-dispatch-status", "");
    expect(refusal.textContent).toMatch(/could not reach the coordinator/i);
    expect(refusal.textContent).toContain("retry shortly");
    expect(refusal).toHaveAttribute("data-fixable-here", "false");

    await waitFor(() => expect(toastMock.warning).toHaveBeenCalled());
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  /** The body of the Nth fetch (the PUT), parsed. */
  function putBody(call = 1): Record<string, unknown> {
    const [, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    expect(init.method).toBe("PUT");
    return JSON.parse(String(init.body));
  }

  it("shows an unconfigured capacity as the host's suggestion and saves null", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    // Empty box, suggestion mode, and help text that says who computes it.
    expect(screen.getByTestId("ci-node-max-builds")).toHaveValue(null);
    const mode = screen.getByTestId("ci-node-max-builds-mode");
    expect(mode).toHaveAttribute("data-mode", "suggested");
    expect(mode.textContent).toMatch(/cores and memory/i);
    expect(
      screen.getByTestId("ci-node-max-builds-use-suggested")
    ).toBeDisabled();

    // Change something else and save: capacity travels as null, not as 1.
    fireEvent.click(screen.getByTestId("ci-node-enabled"));
    fetchMock.mockResolvedValueOnce(jsonResponse(state({ dispatched: true })));
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(putBody()).toMatchObject({
      enabled: true,
      max_concurrent_builds: null,
    });
  });

  it("saves a typed number even when Save is clicked without a blur", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    // A synthetic click (UI Bridge) never moves focus, so no blur fires.
    fireEvent.change(screen.getByTestId("ci-node-max-builds"), {
      target: { value: "6" },
    });
    expect(screen.getByTestId("ci-node-max-builds-mode")).toHaveAttribute(
      "data-mode",
      "explicit"
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, max_concurrent_builds: 6 },
          configured: true,
          dispatched: true,
        })
      )
    );
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(putBody().max_concurrent_builds).toBe(6);
  });

  it("returns an explicit number to the host's suggestion only via the control", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, max_concurrent_builds: 3 },
          configured: true,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    const input = screen.getByTestId("ci-node-max-builds");
    expect(input).toHaveValue(3);
    expect(screen.getByTestId("ci-node-max-builds-mode")).toHaveAttribute(
      "data-mode",
      "explicit"
    );

    // Clearing the box is NOT "use suggested": after blur the explicit value
    // stands and there is nothing to save.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(input).toHaveValue(3);
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();

    // The explicit control is.
    fireEvent.click(screen.getByTestId("ci-node-max-builds-use-suggested"));
    expect(input).toHaveValue(null);
    expect(screen.getByTestId("ci-node-max-builds-mode")).toHaveAttribute(
      "data-mode",
      "suggested"
    );
    fetchMock.mockResolvedValueOnce(jsonResponse(state({ dispatched: true })));
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(putBody().max_concurrent_builds).toBeNull();
  });

  it("does not present a failed load as 'CI is off here'", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { detail: { code: "boom", message: "coord is not reachable" } },
        502
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);

    const err = await screen.findByTestId("ci-node-load-error");
    expect(err.textContent).toMatch(/couldn't load/i);
    expect(err.textContent).toContain("coord is not reachable");
    // No toggle at all — an unreadable state must not be drawn as a readable one.
    expect(screen.queryByTestId("ci-node-enabled")).toBeNull();
  });
});

/**
 * "Let CI steps use this machine's Claude accounts" — the device-scope
 * off-switch of plan `2026-10-13-ci-node-runs-model-dependent-eval-steps`
 * (D6, Phase 4). "Not set here" is a choice of its own, never drawn as on, and
 * a toggle can always return to it.
 */
describe("CiNodeConfigPanel — model access", () => {
  function putBody(call = 1): Record<string, unknown> {
    const [, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    expect(init.method).toBe("PUT");
    return JSON.parse(String(init.body));
  }

  function pressed(choice: string): string | null {
    return screen
      .getByTestId(`ci-node-model-access-${choice}`)
      .getAttribute("aria-pressed");
  }

  async function saveAndReadBody(): Promise<Record<string, unknown>> {
    fetchMock.mockResolvedValueOnce(jsonResponse(state({ dispatched: true })));
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    return putBody();
  }

  it("names what off does not stop, before the control", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const field = await screen.findByTestId("ci-node-model-access");
    const residual = within(field).getByTestId("ci-node-model-access-residual");
    expect(residual.textContent).toMatch(/deliberately points claude/i);
    expect(residual.textContent).toMatch(/account files/i);
    const control = within(field).getByTestId("ci-node-model-access-off");
    expect(
      residual.compareDocumentPosition(control) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(field.textContent).toMatch(/still run/i);
    expect(field.textContent).toMatch(/UNKNOWN/);
  });

  it("an unset value is its own choice — never drawn as on — and saves nothing for it", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    expect(pressed("machine")).toBe("true");
    expect(pressed("on")).toBe("false");
    expect(pressed("off")).toBe("false");
    const label = screen.getByTestId("ci-node-model-access-state");
    expect(label).toHaveAttribute("data-state", "machine");
    expect(label.textContent).toMatch(/sends nothing/);
    // After an earlier explicit save the runner holds THAT value, so the copy
    // must not promise "on unless changed on the machine".
    expect(label.textContent).toMatch(
      /keeps the last value it received, from here or set on the machine/
    );
    // Nothing is sent for "leave as set", so there is no re-send to warn of.
    expect(label.textContent).not.toMatch(/sends this choice again/);

    fireEvent.click(screen.getByTestId("ci-node-enabled"));
    expect((await saveAndReadBody()).model_access ?? null).toBeNull();
  });

  it("toggling off and back on, then returning to the machine's setting, saves nothing for it", async () => {
    // The re-enable bug: off → on left `true` in the draft, so an unrelated
    // save sent an explicit true over the owner's machine-side off.
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    fireEvent.click(screen.getByTestId("ci-node-model-access-off"));
    fireEvent.click(screen.getByTestId("ci-node-model-access-on"));
    expect(pressed("on")).toBe("true");
    fireEvent.click(screen.getByTestId("ci-node-model-access-machine"));
    expect(pressed("machine")).toBe("true");
    // Back where it started: nothing to save.
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();

    fireEvent.click(screen.getByTestId("ci-node-enabled"));
    expect((await saveAndReadBody()).model_access ?? null).toBeNull();
  });

  it("choosing Off saves an explicit false", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();

    fireEvent.click(screen.getByTestId("ci-node-model-access-off"));
    expect(screen.getByTestId("ci-node-model-access-state")).toHaveAttribute(
      "data-state",
      "off"
    );
    expect(screen.getByTestId("ci-node-apply")).toBeEnabled();
    expect((await saveAndReadBody()).model_access).toBe(false);
  });

  it.each([
    ["on", true],
    ["off", false],
  ] as const)(
    "an explicit model-access %s says every later save re-sends it, and that Leave as set stops that",
    async (choice, stored) => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          state({
            requested: { ...state().requested, model_access: stored },
            configured: true,
          })
        )
      );
      render(<CiNodeConfigPanel machine={MACHINE} />);
      await screen.findByTestId("ci-node-panel");
      expect(pressed(choice)).toBe("true");
      const label = screen.getByTestId("ci-node-model-access-state");
      expect(label.textContent).toMatch(
        /Every save from this panel sends this choice again, overriding a change made on the machine since; choose Leave as set on the machine to stop sending it\./
      );
      // And it is true: an unrelated edit re-sends the stored choice.
      fireEvent.click(screen.getByTestId("ci-node-enabled"));
      expect((await saveAndReadBody()).model_access).toBe(stored);
    }
  );

  it("a stored false reads back as Off; choosing On saves an explicit true", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, model_access: false },
          configured: true,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(pressed("off")).toBe("true");

    fireEvent.click(screen.getByTestId("ci-node-model-access-on"));
    expect((await saveAndReadBody()).model_access).toBe(true);
  });

  it("a coordinator that predates the field is reported as not delivered, in its own words", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, model_access: false },
          configured: true,
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "coord_predates_model_access",
          dispatch_detail: "the model-access choice did not reach the machine",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(refusal.textContent).toMatch(
      /does not carry the model-access choice/
    );
    expect(refusal).toHaveAttribute("data-fixable-here", "false");
    // Its detail says to apply again once the coordinator is updated.
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("an answer that could not confirm the value is UNKNOWN, not 'older coordinator'", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, model_access: false },
          configured: true,
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "model_access_unconfirmed",
          dispatch_detail:
            "whether the model-access choice reached the machine is unknown",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(refusal.textContent).toMatch(
      /did not confirm the model-access choice/
    );
    expect(refusal.textContent).not.toMatch(/does not carry/);
  });

  it("settings the coordinator stored for the next connect read as deferred, not refused", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "offline",
          dispatched: false,
          dispatch_status: 502,
          dispatch_error: "stored_for_next_connect",
          // What a real PUT answers: saved now, never accepted for sending.
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
          dispatch_detail:
            "A runner that fetches saved settings on connect receives them the next time it connects; otherwise apply them again once it is connected.",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box.textContent).toMatch(/Not sent yet: the coordinator saved/);
    expect(box.textContent).toMatch(/fetches saved settings on connect/);
    expect(box.textContent).not.toMatch(/did not send them/);
    expect(box).toHaveAttribute("data-deferred", "true");
    expect(box.className).not.toMatch(/text-destructive/);
    expect(box).toHaveAttribute("data-fixable-here", "false");
    // The detail says to apply again, so Apply stays usable on a clean draft.
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("a save the coordinator superseded with a newer change reads as not sent, not refused, and is not re-sendable", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "online",
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "superseded_by_newer",
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: "2026-11-22T11:00:00Z",
          dispatch_detail:
            "The coordinator already holds a newer settings change for this machine and will use it instead of this one, so the settings saved here may not be what the machine is using.",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box.textContent).toMatch(
      /holds a newer settings change for this machine and will use that instead/
    );
    expect(box.textContent).not.toMatch(/did not send them/);
    expect(box).toHaveAttribute("data-superseded", "true");
    expect(box).toHaveAttribute("data-deferred", "false");
    expect(box.className).not.toMatch(/text-destructive/);
    expect(box).toHaveAttribute("data-fixable-here", "false");
    // Re-sending this save unchanged would undo the newer change.
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
  });

  it("settings the coordinator accepted but did not send, for no named reason, read as not sent rather than refused", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "online",
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "coord_not_dispatched",
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
          dispatch_detail:
            "The coordinator accepted these settings but did not send them to the machine.",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box.textContent).toMatch(/Not sent: the coordinator accepted/);
    expect(box).toHaveAttribute("data-superseded", "false");
    expect(box.className).not.toMatch(/text-destructive/);
    expect(box).toHaveAttribute("data-fixable-here", "false");
    // No newer change is known, so re-sending unchanged is offered.
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("a plain coordinator refusal keeps the destructive tone", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          dispatched: false,
          dispatch_status: 404,
          dispatch_error: "device_not_found_in_tenant",
          dispatch_detail: "device d-1 is not registered to your tenant",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box).toHaveAttribute("data-deferred", "false");
    expect(box.className).toMatch(/text-destructive/);
  });

  it("a value refusal the owner can fix keeps Apply disabled until an edit", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          ...WILDCARD_REFUSAL,
          configured: true,
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-dispatch-refusal");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
  });

  it("settings saved after the last send stay re-sendable after a reload, and say so", async () => {
    // GET-shaped: a read carries no dispatched verdict.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          dispatched: null,
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: "2026-11-21T12:00:00Z",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const panel = await screen.findByTestId("ci-node-panel");
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
    expect(panel.textContent).toMatch(
      /Saved again since then, and not sent from qontinui\.io since\./
    );
  });

  it("after coord could not be reached, Apply retries the unchanged settings", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          dispatched: false,
          dispatch_status: null,
          dispatch_error: null,
          dispatch_detail:
            "Coord is temporarily unavailable (likely a rolling deploy); retry shortly.",
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-dispatch-refusal");
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("a machine with no runner cannot re-send unchanged settings", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "unlinked",
          dispatched: null,
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
  });

  it("settings already sent since they were saved cannot be re-sent unchanged", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          dispatched: null,
          requested_at: "2026-11-21T12:00:00Z",
          dispatched_at: "2026-11-22T12:00:00Z",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const panel = await screen.findByTestId("ci-node-panel");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
    expect(panel.textContent).not.toMatch(/Saved again since then/);
  });

  it("configsEqual treats a config predating the field as unset, not as a change", () => {
    const base = state().requested;
    const legacy = { ...base };
    delete legacy.model_access;
    expect(configsEqual({ ...base, model_access: null }, legacy)).toBe(true);
    expect(configsEqual({ ...base, model_access: false }, legacy)).toBe(false);
  });
});

describe("CiNodeConfigPanel — role-controlled switch", () => {
  it("shows the switch off and disabled, with a link to the Roles panel, when the role closes ci", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          role_closes_ci_lane: true,
          configured: true,
          // The stored row may still say on; the role decides.
          requested: {
            enabled: true,
            max_concurrent_builds: null,
            repo_allowlist: ["qontinui/a"],
            min_free_disk_gb: 20,
          },
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);

    const toggle = await screen.findByTestId("ci-node-enabled");
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    expect(screen.getByTestId("ci-node-role-controlled").textContent).toMatch(
      /controlled by the role/i
    );
    expect(screen.getByTestId("ci-node-role-link")).toHaveAttribute(
      "href",
      "/admin/coord/devops"
    );
    // Reading the panel is not an unsaved change.
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
  });

  it("keeps the stored enabled flag when saving while the role is closed", async () => {
    const stored = {
      enabled: true,
      max_concurrent_builds: null,
      repo_allowlist: ["qontinui/a"],
      min_free_disk_gb: 20,
    };
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          role_closes_ci_lane: true,
          configured: true,
          requested: stored,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-enabled");
    fireEvent.change(screen.getByTestId("ci-node-repo-input"), {
      target: { value: "qontinui/b" },
    });
    fireEvent.click(screen.getByTestId("ci-node-repo-add"));
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          requested: {
            ...stored,
            repo_allowlist: ["qontinui/a", "qontinui/b"],
          },
          dispatched: true,
        })
      )
    );
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const sent = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(sent.enabled).toBe(true);
    expect(sent.repo_allowlist).toEqual(["qontinui/a", "qontinui/b"]);
  });

  it("leaves the switch usable when the role opens ci", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(state({ role_closes_ci_lane: false }))
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const toggle = await screen.findByTestId("ci-node-enabled");
    expect(toggle).not.toBeDisabled();
    expect(screen.queryByTestId("ci-node-role-controlled")).toBeNull();
  });

  it("says the role is unknown, and does not claim it is open, when it could not be read", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(state({ role_closes_ci_lane: null }))
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    expect(await screen.findByTestId("ci-node-role-unknown")).toBeTruthy();
    expect(screen.queryByTestId("ci-node-role-controlled")).toBeNull();
  });
});

/**
 * A read carries the verdict recorded for the last save (plan
 * `2026-11-25-ci-node-dispatch-verdict-survives-reload`, Phase 3): GET keeps
 * `dispatched: null` — it attempted nothing — and returns the save's outcome in
 * `dispatch_status` / `dispatch_error` / `dispatch_detail`. Every response
 * below is GET-shaped, i.e. what the panel mounts from after a page reload.
 */
describe("CiNodeConfigPanel — recorded verdict after a reload", () => {
  const SUPERSEDED_READ = {
    configured: true,
    reachability: "online" as const,
    dispatched: null,
    dispatch_status: 200,
    dispatch_error: "superseded_by_newer",
    dispatch_detail:
      "The coordinator already holds a newer settings change for this machine and will use it instead of this one, so the settings saved here may not be what the machine is using.",
    // A superseded save never moves dispatched_at, so the save reads as
    // "saved after the last send" — the fallback alone would offer a re-send.
    requested_at: "2026-11-22T12:00:00Z",
    dispatched_at: "2026-11-22T11:00:00Z",
  };

  it("a superseded save keeps its card and a disabled Apply after a reload", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state(SUPERSEDED_READ)));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box).toHaveAttribute("data-dispatch-error", "superseded_by_newer");
    expect(box).toHaveAttribute("data-superseded", "true");
    expect(box).toHaveAttribute("data-recorded-verdict", "true");
    expect(box.textContent).toMatch(
      /holds a newer settings change for this machine and will use that instead/
    );
    // Re-sending this save unchanged would undo the newer change.
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
  });

  it("editing the draft after a superseded reload enables Apply", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state(SUPERSEDED_READ)));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-dispatch-refusal");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
    fireEvent.change(screen.getByTestId("ci-node-repo-input"), {
      target: { value: "qontinui/qontinui-web" },
    });
    fireEvent.click(screen.getByTestId("ci-node-repo-add"));
    // A changed draft is a new save, not a re-send of the superseded one.
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("a fixable value refusal keeps its card, its hint and a disabled Apply after a reload, until the draft changes", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          ...WILDCARD_REFUSAL,
          dispatched: null,
          configured: true,
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box).toHaveAttribute("data-dispatch-status", "400");
    expect(box).toHaveAttribute("data-fixable-here", "true");
    expect(box.className).toMatch(/text-destructive/);
    expect(screen.getByTestId("ci-node-dispatch-fixable")).toBeInTheDocument();
    expect(screen.getByTestId("ci-node-dispatch-detail").textContent).toMatch(
      /contains a wildcard/
    );
    // An unchanged re-send would be refused again.
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
    fireEvent.change(screen.getByTestId("ci-node-repo-input"), {
      target: { value: "qontinui/qontinui-web" },
    });
    fireEvent.click(screen.getByTestId("ci-node-repo-add"));
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("a refusal recorded with no machine code keeps its card and a disabled Apply after a reload", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "online",
          dispatched: null,
          dispatch_status: 400,
          dispatch_error: null,
          dispatch_detail: "The coordinator refused these settings.",
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: "2026-11-22T11:00:00Z",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box).toHaveAttribute("data-dispatch-status", "400");
    expect(box).toHaveAttribute("data-recorded-verdict", "true");
    // saved after the last send, so the fallback alone would offer a re-send
    // that coord would refuse again.
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();
  });

  it("settings stored for the next connect stay deferred and re-sendable after a reload", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "offline",
          dispatched: null,
          dispatch_status: 502,
          dispatch_error: "stored_for_next_connect",
          dispatch_detail:
            "A runner that fetches saved settings on connect receives them the next time it connects; otherwise apply them again once it is connected.",
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box).toHaveAttribute("data-deferred", "true");
    expect(box.textContent).toMatch(/Not sent yet: the coordinator saved/);
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("stamps a recorded verdict with the save it is about, not as a reading of now", async () => {
    const requestedAt = "2026-11-22T12:00:00Z";
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          reachability: "online",
          dispatched: null,
          dispatch_status: 502,
          dispatch_error: "stored_for_next_connect",
          dispatch_detail: null,
          requested_at: requestedAt,
          dispatched_at: null,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const stamp = await screen.findByTestId("ci-node-dispatch-recorded-at");
    expect(stamp.textContent).toContain(
      `As of the save at ${new Date(requestedAt).toLocaleString()}`
    );
    expect(stamp.textContent).toMatch(/not a reading of the machine now/);
  });

  it("a verdict this request produced (a PUT answer) carries no recorded-at stamp", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          ...SUPERSEDED_READ,
          dispatched: false,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const box = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(box).toHaveAttribute("data-recorded-verdict", "false");
    expect(
      screen.queryByTestId("ci-node-dispatch-recorded-at")
    ).not.toBeInTheDocument();
  });

  it("a read with no recorded verdict, saved after the last send, still enables Apply", async () => {
    // Transport failure, unpaired, or a row older than the record: all three
    // null, so the savedButUnsent fallback decides.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          dispatched: null,
          dispatch_status: null,
          dispatch_error: null,
          dispatch_detail: null,
          requested_at: "2026-11-22T12:00:00Z",
          dispatched_at: "2026-11-21T12:00:00Z",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(
      screen.queryByTestId("ci-node-dispatch-refusal")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("dispatchRefusalCopy and canResendUnchanged classify a recorded verdict as the PUT answer that produced it", () => {
    const read = state(SUPERSEDED_READ);
    const put = state({ ...SUPERSEDED_READ, dispatched: false });
    expect(dispatchRefusalCopy(read)).toEqual(dispatchRefusalCopy(put));
    expect(canResendUnchanged(read)).toBe(false);
    expect(canResendUnchanged(put)).toBe(false);
    // An unconfigured machine has no save for a verdict to be about.
    expect(
      dispatchRefusalCopy(state({ ...SUPERSEDED_READ, configured: false }))
    ).toBeNull();
  });
});

/**
 * "Let CI dispatches converge this machine's toolchains" — the device's
 * canonical-convergence grant (plan
 * `2026-11-28-a-coord-relayed-ci-node-directive-revokes-the-canonical-convergence-grant`
 * Phase 3). Three choices; "Leave as set on the machine" is the default and
 * sends nothing, because this page cannot see the machine's current grant.
 */
describe("CiNodeConfigPanel — toolchain-convergence grant", () => {
  function putBody(call = 1): Record<string, unknown> {
    const [, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    expect(init.method).toBe("PUT");
    return JSON.parse(String(init.body));
  }

  function pressed(choice: string): string | null {
    return screen
      .getByTestId(`ci-node-canonical-converge-${choice}`)
      .getAttribute("aria-pressed");
  }

  async function saveAndReadBody(): Promise<Record<string, unknown>> {
    fetchMock.mockResolvedValueOnce(jsonResponse(state({ dispatched: true })));
    fireEvent.click(screen.getByTestId("ci-node-apply"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    return putBody();
  }

  it("renders three choices, says what the grant does before the control, and defaults to leaving it as set", async () => {
    // The real backend's GET shape: the field present, as null.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, canonical_converge: null },
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const field = await screen.findByTestId("ci-node-canonical-converge");

    expect(
      within(field).getByTestId("ci-node-canonical-converge-machine")
        .textContent
    ).toBe("Leave as set on the machine");
    expect(
      within(field).getByTestId("ci-node-canonical-converge-on").textContent
    ).toBe("Grant");
    expect(
      within(field).getByTestId("ci-node-canonical-converge-off").textContent
    ).toBe("Revoke");
    expect(pressed("machine")).toBe("true");
    expect(pressed("on")).toBe("false");
    expect(pressed("off")).toBe("false");

    // What it does on this machine, stated before the control.
    const residual = within(field).getByTestId(
      "ci-node-canonical-converge-residual"
    );
    expect(field.textContent).toMatch(/\[canonical\]/);
    expect(field.textContent).toMatch(/rustup, volta, pyenv/);
    expect(field.textContent).toMatch(/refused with the drift named/);
    expect(residual.textContent).toMatch(/not one per repository/);
    expect(
      residual.compareDocumentPosition(
        within(field).getByTestId("ci-node-canonical-converge-on")
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // "Leave as set" says the page cannot see the machine's value.
    const label = screen.getByTestId("ci-node-canonical-converge-state");
    expect(label).toHaveAttribute("data-state", "machine");
    expect(label.textContent).toMatch(
      /cannot see whether this machine holds the grant right now/
    );
    expect(label.textContent).toMatch(/sends nothing for it/);
    // A runner predating the keep-on-absent change revokes a grant nothing
    // was sent for; the copy must not promise "kept" there.
    expect(label.textContent).toMatch(
      /older runner .* turns it off on any settings change; choose Grant to keep it on there/
    );
    // ...and Grant only keeps it on there once the coordinator carries the
    // grant: an older coordinator drops it and the older runner revokes
    // anyway, which the save then reports. The copy promises no more.
    expect(label.textContent).toMatch(
      /choose Grant to keep it on there once the coordinator carries the grant — until then, a save with Grant reports that the grant did not reach the machine\.$/
    );

    // The model-access field is still its own control, unchanged.
    expect(screen.getByTestId("ci-node-model-access-machine")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("a grant-only change enables Apply, and Grant saves an explicit true", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();

    fireEvent.click(screen.getByTestId("ci-node-canonical-converge-on"));
    expect(pressed("on")).toBe("true");
    expect(
      screen.getByTestId("ci-node-canonical-converge-state")
    ).toHaveAttribute("data-state", "on");
    expect(screen.getByTestId("ci-node-apply")).toBeEnabled();

    const body = await saveAndReadBody();
    expect(body.canonical_converge).toBe(true);
    // The grant does not speak for the other consent.
    expect(body.model_access ?? null).toBeNull();
  });

  it("Revoke saves an explicit false", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    fireEvent.click(screen.getByTestId("ci-node-canonical-converge-off"));
    expect(screen.getByTestId("ci-node-apply")).toBeEnabled();
    expect((await saveAndReadBody()).canonical_converge).toBe(false);
  });

  it.each([
    ["on", true],
    ["off", false],
  ] as const)(
    "an explicit %s says every later save re-sends it, and that Leave as set stops that",
    async (choice, stored) => {
      // A delivered choice is stored, so the next save of ANY setting sends
      // it again — overriding whatever was set on the machine since.
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          state({
            requested: { ...state().requested, canonical_converge: stored },
            configured: true,
          })
        )
      );
      render(<CiNodeConfigPanel machine={MACHINE} />);
      await screen.findByTestId("ci-node-panel");
      expect(pressed(choice)).toBe("true");
      const label = screen.getByTestId("ci-node-canonical-converge-state");
      expect(label).toHaveAttribute("data-state", choice);
      expect(label.textContent).toMatch(
        /Every save from this panel sends this choice again, overriding a change made on the machine since; choose Leave as set on the machine to stop sending it\./
      );

      // And it is true: an unrelated edit re-sends the stored choice.
      fireEvent.click(screen.getByTestId("ci-node-enabled"));
      expect((await saveAndReadBody()).canonical_converge).toBe(stored);
    }
  );

  it("Leave as set does not claim a re-send it does not make", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(
      screen.getByTestId("ci-node-canonical-converge-state").textContent
    ).not.toMatch(/sends this choice again/);
  });

  it("returning to Leave as set disables Apply again, and a save left there sends nothing for the grant", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(state()));
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");

    fireEvent.click(screen.getByTestId("ci-node-canonical-converge-on"));
    fireEvent.click(screen.getByTestId("ci-node-canonical-converge-machine"));
    expect(pressed("machine")).toBe("true");
    expect(screen.getByTestId("ci-node-apply")).toBeDisabled();

    // An unrelated save must not grant or revoke.
    fireEvent.click(screen.getByTestId("ci-node-enabled"));
    expect((await saveAndReadBody()).canonical_converge ?? null).toBeNull();
  });

  it("a stored grant reads back as Grant; choosing Leave as set from it is a change that sends nothing", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, canonical_converge: true },
          configured: true,
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    await screen.findByTestId("ci-node-panel");
    expect(pressed("on")).toBe("true");

    fireEvent.click(screen.getByTestId("ci-node-canonical-converge-machine"));
    expect(screen.getByTestId("ci-node-apply")).toBeEnabled();
    expect((await saveAndReadBody()).canonical_converge ?? null).toBeNull();
  });

  it("a coordinator that predates the grant is reported as not delivered, and Apply can re-send", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, canonical_converge: true },
          configured: true,
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "coord_predates_canonical_converge",
          dispatch_detail:
            "The coordinator accepted the other settings, but it does not yet carry the toolchain-convergence grant, so that choice did not reach the machine.",
          requested_at: "2026-11-28T12:00:00Z",
          dispatched_at: "2026-11-28T12:00:01Z",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
    const headline = refusal.querySelector("p.font-medium")?.textContent;
    expect(headline).toMatch(
      /does not carry the toolchain-convergence grant yet/
    );
    // The directive that did arrive carried no grant, which an older runner
    // reads as a revoke: "did not reach the machine" alone would hide that.
    expect(headline).toMatch(
      /on an older runner the settings that did arrive turned toolchain convergence off/
    );
    expect(refusal).toHaveAttribute("data-fixable-here", "false");
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("an answer that could not confirm the grant is UNKNOWN, not 'older coordinator', and Apply can re-send", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: { ...state().requested, canonical_converge: false },
          configured: true,
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "canonical_converge_unconfirmed",
          dispatch_detail:
            "whether the toolchain-convergence grant reached the machine is unknown",
          requested_at: "2026-11-28T12:00:00Z",
          dispatched_at: "2026-11-28T12:00:01Z",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
    const headline = refusal.querySelector("p.font-medium")?.textContent;
    expect(headline).toMatch(/did not confirm the toolchain-convergence grant/);
    expect(headline).toMatch(
      /if it did not, an older runner turned toolchain convergence off/
    );
    expect(refusal.textContent).not.toMatch(/does not carry/);
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("when both choices failed to arrive, the headline names both and so does the detail", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          requested: {
            ...state().requested,
            model_access: false,
            canonical_converge: true,
          },
          configured: true,
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "coord_predates_model_access",
          consent_relay_errors: [
            "coord_predates_model_access",
            "coord_predates_canonical_converge",
          ],
          dispatch_detail:
            "The coordinator accepted the other settings, but it does not yet carry the model-access choice and the toolchain-convergence grant, so those choices did not reach the machine. They are saved here; apply again once the coordinator is updated.",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(refusal.querySelector("p.font-medium")?.textContent).toBe(
      "Sent, but the coordinator does not carry the model-access choice and the toolchain-convergence grant yet, so those choices did not reach the machine. On an older runner the settings that did arrive turned toolchain convergence off."
    );
    expect(screen.getByTestId("ci-node-dispatch-detail").textContent).toMatch(
      /the model-access choice and the toolchain-convergence grant/
    );
    expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
  });

  it("a backend that sends only the first code still gets that code's own headline", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        state({
          configured: true,
          dispatched: false,
          dispatch_status: 200,
          dispatch_error: "coord_predates_model_access",
          dispatch_detail: "detail",
        })
      )
    );
    render(<CiNodeConfigPanel machine={MACHINE} />);
    const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
    expect(refusal.querySelector("p.font-medium")?.textContent).toBe(
      "Sent, but the coordinator does not carry the model-access choice yet, so that choice did not reach the machine."
    );
  });

  it.each([
    ["model_access_echo_mismatch", "model-access choice"],
    ["canonical_converge_echo_mismatch", "toolchain-convergence grant"],
  ])(
    "an echo carrying another value (%s) is said as such, not as an older coordinator, and can be re-sent",
    async (code, noun) => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          state({
            configured: true,
            dispatched: false,
            dispatch_status: 200,
            dispatch_error: code,
            consent_relay_errors: [code],
            dispatch_detail: "detail",
            requested_at: "2026-11-28T12:00:00Z",
            dispatched_at: "2026-11-28T12:00:01Z",
          })
        )
      );
      render(<CiNodeConfigPanel machine={MACHINE} />);
      const refusal = await screen.findByTestId("ci-node-dispatch-refusal");
      const headline = refusal.querySelector("p.font-medium")?.textContent;
      expect(headline).toBe(
        `Sent, but the coordinator answered with a different ${noun} than this save sent, so the machine may hold a choice you did not make.`
      );
      expect(headline).not.toMatch(/does not carry/);
      expect(screen.getByTestId("ci-node-apply")).not.toBeDisabled();
    }
  );

  it("consentRelayHeadline names every choice for mixed or all-unconfirmed codes", () => {
    expect(
      consentRelayHeadline([
        "model_access_unconfirmed",
        "canonical_converge_unconfirmed",
      ])
    ).toBe(
      "Sent, but the coordinator's answer did not confirm the model-access choice and the toolchain-convergence grant, so whether those choices reached the machine is unknown. If the grant was dropped, an older runner turned toolchain convergence off."
    );
    expect(
      consentRelayHeadline([
        "coord_predates_model_access",
        "canonical_converge_echo_mismatch",
      ])
    ).toBe(
      "Sent, but the model-access choice and the toolchain-convergence grant did not reach the machine as chosen."
    );
    expect(consentRelayHeadline(["not_a_relay_code"])).toBeUndefined();
  });

  it("configsEqual treats a config predating the grant as unset, not as a change", () => {
    const base = state().requested;
    const legacy = { ...base };
    delete legacy.canonical_converge;
    expect(configsEqual({ ...base, canonical_converge: null }, legacy)).toBe(
      true
    );
    expect(configsEqual({ ...base, canonical_converge: true }, legacy)).toBe(
      false
    );
    expect(configsEqual({ ...base, canonical_converge: false }, legacy)).toBe(
      false
    );
  });
});
