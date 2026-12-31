/**
 * The publish form creates the package, then publishes its first version with
 * the form's code (plan
 * `2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract`).
 *
 * Mutations: dropping the `publishVersion` call reds the first case;
 * navigating before it resolves reds the scan-failure case; re-creating on a
 * retry, or reusing the spent version number, reds the retry case.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  BackendError,
  readErrorBody,
} from "@/lib/errors/backend-error-message";

const { service, push } = vi.hoisted(() => ({
  service: {
    createPackage: vi.fn(),
    updatePackage: vi.fn(),
    publishVersion: vi.fn(),
    getPackageVersions: vi.fn(),
    getMyPackages: vi.fn(),
  },
  push: vi.fn(),
}));

vi.mock("@/services/service-factory", () => ({ codePackageService: service }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { PublishVersionError } from "@/services/code-package-service";
import {
  nextVersion,
  usePublishForm,
  validatePublishForm,
} from "./usePublishForm";

const CODE = "def run():\n    return 1\n";
const PKG = { id: "9", slug: "my-package", name: "my-package" };

/** A refusal as the API serves it: the typed envelope under `refusal`. */
function refusalBody(
  error: string,
  code: string,
  discriminator: string,
  target: string,
  message: string
) {
  return {
    error,
    message,
    refusal: {
      code,
      discriminator,
      next_action: { kind: "fix_request", target },
      glossary_terms: [],
      detail: message,
      source: "web_backend",
      observed_at: "2026-12-29T16:00:00+00:00",
    },
  };
}

function conflict(discriminator: string, target: string, message: string) {
  const body = refusalBody(
    "CONFLICT",
    "conflict",
    discriminator,
    target,
    message
  );
  return new BackendError(readErrorBody(JSON.stringify(body), 409), 409);
}

/** A failed scan: the envelope beside the scanner's findings. */
function scanRefused() {
  const body = {
    ...refusalBody(
      "BAD_REQUEST",
      "invalid_request",
      "package_security_scan_failed",
      "code_content",
      "Security scan failed. Version 1.0.0 is now used: publish the corrected code under a new version number"
    ),
    scan_result: {
      issues: [{ severity: "critical", message: "Blocked import: 'os'" }],
    },
  };
  return new PublishVersionError(JSON.stringify(body), 400);
}

function stored(version: string, status = "failed", code = CODE) {
  return {
    version,
    code,
    function_name: "run",
    security_scan: { status, issues: [] },
  };
}

function setup() {
  const client = new QueryClient({
    // The app's client retries a mutation once (`query-provider.tsx`).
    defaultOptions: { mutations: { retry: 1, retryDelay: 0 } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result, unmount } = renderHook(() => usePublishForm(), { wrapper });
  act(() => {
    result.current.setters.setName("my-package");
    result.current.setters.setDescription("Does one thing well");
    result.current.setters.setCode(CODE);
    result.current.setters.setFunctionName("run");
    result.current.setters.setReadme("# Usage");
    result.current.setters.setCategoryId(42);
  });
  return {
    get current() {
      return result.current;
    },
    unmount,
  };
}

const publish = (form: ReturnType<typeof setup>) =>
  act(async () => {
    await form.current.handlePublish();
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  service.createPackage.mockResolvedValue(PKG);
  service.updatePackage.mockResolvedValue(PKG);
  service.publishVersion.mockResolvedValue(stored("1.0.0", "passed"));
});

describe("publishing", () => {
  it("creates the package, publishes its code, then opens it", async () => {
    const form = setup();

    await publish(form);

    expect(service.createPackage).toHaveBeenCalledWith({
      name: "my-package",
      description: "Does one thing well",
      readme: "# Usage",
      category_id: 42,
      tags: [],
      license: "MIT",
    });
    expect(service.publishVersion).toHaveBeenCalledWith("9", {
      version: "1.0.0",
      code: CODE,
      function_name: "run",
    });
    expect(push).toHaveBeenCalledWith("/marketplace/my-package");
    expect(form.current.publishError).toBeNull();
  });

  it("is publishing until the version is, and opens nothing before it", async () => {
    let resolve: (v: unknown) => void = () => {};
    service.publishVersion.mockReturnValue(new Promise((r) => (resolve = r)));
    const form = setup();

    let done: Promise<void> = Promise.resolve();
    await act(async () => {
      done = form.current.handlePublish();
      await vi.waitFor(() => expect(service.publishVersion).toHaveBeenCalled());
    });

    expect(form.current.isPublishing).toBe(true);
    expect(push).not.toHaveBeenCalled();

    await act(async () => {
      resolve(stored("1.0.0", "passed"));
      await done;
    });
    expect(form.current.isPublishing).toBe(false);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("a second click while publishing sends nothing", async () => {
    const form = setup();

    await act(async () => {
      await Promise.all([
        form.current.handlePublish(),
        form.current.handlePublish(),
      ]);
    });

    expect(service.createPackage).toHaveBeenCalledTimes(1);
    expect(service.publishVersion).toHaveBeenCalledTimes(1);
  });

  it("opens nothing once the author has left the page", async () => {
    let resolve: (v: unknown) => void = () => {};
    service.publishVersion.mockReturnValue(new Promise((r) => (resolve = r)));
    const form = setup();
    const done = form.current.handlePublish();
    await vi.waitFor(() => expect(service.publishVersion).toHaveBeenCalled());

    form.unmount();
    resolve(stored("1.0.0", "passed"));
    await done;

    expect(push).not.toHaveBeenCalled();
  });

  it("an invalid form sends nothing", async () => {
    const form = setup();
    act(() => form.current.setters.setName("My Package"));

    await publish(form);

    expect(form.current.fieldErrors).toEqual({
      name: "Package name can use only lowercase letters, numbers and hyphens",
    });
    expect(service.createPackage).not.toHaveBeenCalled();
  });
});

describe("a failed version", () => {
  it("stays on the page with the error and locks the name", async () => {
    const error = scanRefused();
    // A resend would meet the version number the refused one spent.
    service.publishVersion
      .mockRejectedValueOnce(error)
      .mockRejectedValue(
        conflict(
          "package_version_exists",
          "version",
          "Version 1.0.0 already exists"
        )
      );
    const form = setup();

    await publish(form);

    expect(push).not.toHaveBeenCalled();
    expect(form.current.publishError).toBe(error);
    expect(service.publishVersion).toHaveBeenCalledTimes(1);
    expect(form.current.lockedName).toBe("my-package");
    expect(form.current.isPublishing).toBe(false);
  });

  it("shows the stored name, whatever was typed meanwhile", async () => {
    let created: (v: unknown) => void = () => {};
    service.createPackage.mockReturnValue(new Promise((r) => (created = r)));
    service.publishVersion.mockRejectedValue(scanRefused());
    const form = setup();

    await act(async () => {
      const done = form.current.handlePublish();
      await vi.waitFor(() => expect(service.createPackage).toHaveBeenCalled());
      form.current.setters.setName("");
      created(PKG);
      await done;
    });

    expect(form.current.formState.name).toBe("my-package");
    expect(form.current.fieldErrors).toEqual({});
  });

  it("is retried on the same package, as its next version", async () => {
    service.publishVersion.mockRejectedValueOnce(scanRefused());
    service.getPackageVersions.mockResolvedValue([
      stored("1.0.9"),
      stored("1.0.10"),
    ]);
    const form = setup();
    await publish(form);
    act(() => {
      form.current.setters.setDescription("A better description");
      form.current.setters.setReadme("");
      form.current.setters.setCategoryId(null);
    });

    await publish(form);

    expect(service.createPackage).toHaveBeenCalledTimes(1);
    expect(service.updatePackage).toHaveBeenCalledWith("9", {
      description: "A better description",
      readme: null,
      category_id: null,
      tags: [],
      license: "MIT",
    });
    expect(service.publishVersion).toHaveBeenLastCalledWith(
      "9",
      expect.objectContaining({ version: "1.0.11" })
    );
    expect(form.current.publishError).toBeNull();
    expect(push).toHaveBeenCalledWith("/marketplace/my-package");
  });
});

describe("a publish whose answer was lost", () => {
  beforeEach(() => {
    service.publishVersion.mockRejectedValueOnce(new Error("timeout"));
    service.getPackageVersions.mockResolvedValue([stored("1.0.0", "passed")]);
  });

  it("is not published twice: the retry opens the package", async () => {
    const form = setup();
    await publish(form);

    await publish(form);

    expect(service.publishVersion).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/marketplace/my-package");
  });

  it.each([
    ["code", { code: `${CODE}# edited` }],
    ["function name", { function_name: "main" }],
  ])("publishes a %s edited since then", async (_field, edit) => {
    const sent = { code: CODE, function_name: "run", ...edit };
    const form = setup();
    await publish(form);
    act(() => {
      form.current.setters.setCode(sent.code);
      form.current.setters.setFunctionName(sent.function_name);
    });

    await publish(form);

    expect(service.publishVersion).toHaveBeenLastCalledWith("9", {
      version: "1.0.1",
      ...sent,
    });
  });
});

describe("a taken name", () => {
  const taken = conflict(
    "package_name_taken",
    "name",
    "A package named 'my-package' already exists"
  );

  beforeEach(() => {
    service.createPackage.mockRejectedValue(taken);
  });

  it("that is the author's own unfinished package is published onto", async () => {
    service.getMyPackages.mockResolvedValue([{ ...PKG, id: "5" }]);
    service.getPackageVersions.mockResolvedValue([stored("1.0.0")]);
    const form = setup();

    await publish(form);

    expect(service.updatePackage).toHaveBeenCalledWith("5", expect.anything());
    expect(service.publishVersion).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ version: "1.0.1" })
    );
    expect(push).toHaveBeenCalledWith("/marketplace/my-package");
  });

  it.each([
    ["somebody else's", [], []],
    ["the author's own published package", [PKG], [stored("1.0.0", "passed")]],
  ])("that is %s shows the refusal", async (_whose, mine, versions) => {
    service.getMyPackages.mockResolvedValue(mine);
    service.getPackageVersions.mockResolvedValue(versions);
    const form = setup();

    await publish(form);

    expect(form.current.publishError).toBe(taken);
    expect(form.current.lockedName).toBeNull();
    expect(service.updatePackage).not.toHaveBeenCalled();
    expect(service.publishVersion).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("that could not be looked up shows the refusal", async () => {
    service.getMyPackages.mockRejectedValue(new Error("down"));
    const form = setup();

    await publish(form);

    expect(form.current.publishError).toBe(taken);
  });
});

describe("nextVersion", () => {
  it.each([
    [[], "1.0.0"],
    [["1.0.0"], "1.0.1"],
    [["1.0.10", "1.0.9"], "1.0.11"],
    [["1.9.9", "2.0.0", "1.10.0"], "2.0.1"],
  ])("%j -> %s", (versions, expected) => {
    expect(nextVersion(versions.map((version) => ({ version })))).toBe(
      expected
    );
  });
});

describe("validatePublishForm", () => {
  const valid = {
    name: "abc",
    description: "x".repeat(10),
    functionName: "f",
    code: "x = 123456",
    readme: "",
  };

  it("accepts each limit", () => {
    expect(validatePublishForm(valid)).toEqual({});
    expect(
      validatePublishForm({
        name: "a".repeat(100),
        description: "x".repeat(500),
        functionName: "f".repeat(100),
        code: CODE,
        readme: "x".repeat(5000),
      })
    ).toEqual({});
  });

  it.each([
    ["name", "ab"],
    ["name", "a".repeat(101)],
    ["name", "snake_case"],
    ["description", "x".repeat(9)],
    ["description", "x".repeat(501)],
    ["functionName", " "],
    ["functionName", "f".repeat(101)],
    ["code", "x = 1"],
    ["readme", "x".repeat(5001)],
  ])("names the rule %s breaks", (field, value) => {
    expect(
      Object.keys(validatePublishForm({ ...valid, [field]: value }))
    ).toEqual([field]);
  });
});
