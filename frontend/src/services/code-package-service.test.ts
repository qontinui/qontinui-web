/**
 * `CodePackageService` reaches the served `/api/v1/code-packages` routes and
 * maps their bodies.
 *
 * Phase 1 of plan `2026-11-07-the-marketplace-shows-the-security-scan-the-api-serves`.
 * The service is driven through its public methods over a stub `HttpClient`
 * whose responses are bodies typed against the generated OpenAPI client, so a
 * backend schema change reds `type-check` here rather than drifting.
 *
 * Mutation: restoring an unbound `.map(this.transformBackendPackageToFrontend)`
 * makes `this` undefined inside the transform (it calls
 * `this.buildPackage`), so `searchPackages` and `getPopularPackages`
 * reject and these cases red.
 *
 * Phase 2: the scan status each version carries is the one the API served.
 * `getPackage` and `getPackageVersions` read `security_scan_status` /
 * `security_scan_result` from `VersionRead`; payloads that carry no scan
 * (installations, install responses) read `unknown`.
 *
 * Mutation: restoring a `{ status: "passed" }` literal in `toPackageVersion`
 * reds the `failed` and `pending` cases below.
 */

import { describe, expect, it, vi } from "vitest";

import type { components } from "@/lib/api-client/generated-types";

import { ApiConfig } from "./api-config";
import {
  CodePackageService,
  PublishVersionError,
} from "./code-package-service";
import type { HttpClient } from "./http-client";

type PackageListResponse = components["schemas"]["PackageListResponse"];
type PackageSearchResult = components["schemas"]["PackageSearchResult"];
type PopularPackageResponse = components["schemas"]["PopularPackageResponse"];
type PackageDetailRead = components["schemas"]["PackageDetailRead"];
type VersionRead = components["schemas"]["VersionRead"];
type ProjectPackagesResponse = components["schemas"]["ProjectPackagesResponse"];
type InstallResponse = components["schemas"]["InstallResponse"];
type PackageRead = components["schemas"]["PackageRead"];
type InstallRequest = components["schemas"]["InstallRequest"];
type UninstallRequest = components["schemas"]["UninstallRequest"];

/** Projects are keyed by UUID; packages and versions by integer. */
const PROJECT_ID = "0b0c7a52-6d0e-4d4e-9a4e-3f1c2b5a7d10";

const PREFIX = `${ApiConfig.API_BASE_URL}/api/v1/code-packages`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * The served categories. Their ids are deliberately NOT the 1-10 of the
 * retired hard-coded table: a category read off an id table instead of the
 * served list reds every case that maps one.
 */
const SERVED_CATEGORIES: components["schemas"]["CategoryRead"][] = [
  {
    id: 21,
    name: "Data Processing",
    slug: "data-processing",
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 22,
    name: "Utilities",
    slug: "utilities",
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 23,
    name: "Integrations",
    slug: "integrations",
    created_at: "2026-01-01T00:00:00Z",
  },
];

/**
 * A stub `HttpClient`: `GET /categories` answers `categories` (a failing
 * 500 when it is `null`), every other route answers `body`.
 */
function stubClient(
  body: unknown,
  status = 200,
  categories: unknown = SERVED_CATEGORIES
) {
  const fetch = vi.fn(async (url: string) => {
    if (url === `${PREFIX}/categories`) {
      return categories === null
        ? jsonResponse({ detail: "down" }, 500)
        : jsonResponse(categories);
    }
    return jsonResponse(body, status);
  });
  const client = { fetch } as unknown as HttpClient;
  return { fetch, service: new CodePackageService(client) };
}

const searchResult: PackageSearchResult = {
  id: 7,
  name: "Data Extractor",
  slug: "data-extractor",
  description: "Extracts data",
  author_id: "4f1c2a9e-0000-4000-8000-000000000001",
  category_id: 21,
  category_name: "Data Processing",
  license: "MIT",
  tags: ["extract", "csv"],
  is_verified: true,
  total_downloads: 42,
  avg_rating: 4.5,
  latest_version: "1.2.0",
  created_at: "2026-11-01T10:00:00Z",
};

describe("CodePackageService.searchPackages", () => {
  it("calls the served list route and maps every package", async () => {
    const served: PackageListResponse = {
      packages: [
        searchResult,
        { ...searchResult, id: 8, slug: "other", category_id: 22 },
        { ...searchResult, id: 9, slug: "stray", category_id: 99 },
        { ...searchResult, id: 10, slug: "none", category_id: null },
      ],
      total: 4,
      limit: 20,
      offset: 0,
      has_more: false,
    };
    const { fetch, service } = stubClient(served);

    const result = await service.searchPackages({
      query: "extract",
      page: 1,
      limit: 20,
    });

    expect(fetch).toHaveBeenCalledWith(
      `${PREFIX}/packages?query=extract&limit=20&offset=0`
    );
    expect(fetch).toHaveBeenCalledWith(`${PREFIX}/categories`);
    expect(result.total).toBe(4);
    expect(result.page).toBe(1);
    expect(result.total_pages).toBe(1);
    expect(result.packages.map((p) => [p.id, p.slug, p.category])).toEqual([
      ["7", "data-extractor", "Data Processing"],
      ["8", "other", "Utilities"],
      // An id the served list does not carry, and a package with no category,
      // leave it absent: never "other".
      ["9", "stray", undefined],
      ["10", "none", undefined],
    ]);
    expect(result.packages[0]).toMatchObject({
      name: "Data Extractor",
      tags: ["extract", "csv"],
      verified: true,
      total_downloads: 42,
      average_rating: 4.5,
      latest_version_number: "1.2.0",
    });
    // A search result carries no version record, so none is made up.
    expect(result.packages[0].latest_version).toBeUndefined();
  });

  it("serves no author, rating count or counters a search result does not carry", async () => {
    const served: PackageListResponse = {
      packages: [searchResult, { ...searchResult, id: 8, avg_rating: null }],
      total: 2,
      limit: 20,
      offset: 0,
      has_more: false,
    };
    const { service } = stubClient(served);

    const { packages } = await service.searchPackages();

    for (const key of [
      "author",
      "rating_count",
      "weekly_downloads",
      "fork_count",
      "star_count",
    ]) {
      expect(packages[0]).not.toHaveProperty(key);
    }
    expect(packages[0].average_rating).toBe(4.5);
    // An unrated package has no average, which is not 0.
    expect(packages[1]).not.toHaveProperty("average_rating");
  });

  it("leaves every category absent when the categories route cannot be read", async () => {
    const served: PackageListResponse = {
      packages: [searchResult],
      total: 1,
      limit: 20,
      offset: 0,
      has_more: false,
    };
    const { service } = stubClient(served, 200, null);

    const { packages } = await service.searchPackages();

    expect(packages[0]).not.toHaveProperty("category");
  });

  it("retries a failed categories read on the next call", async () => {
    const served: PackageListResponse = {
      packages: [searchResult],
      total: 1,
      limit: 20,
      offset: 0,
      has_more: false,
    };
    let down = true;
    const fetch = vi.fn(async (url: string) => {
      if (url === `${PREFIX}/categories`) {
        return down
          ? jsonResponse({ detail: "down" }, 500)
          : jsonResponse(SERVED_CATEGORIES);
      }
      return jsonResponse(served);
    });
    const service = new CodePackageService({ fetch } as unknown as HttpClient);

    expect((await service.searchPackages()).packages[0]).not.toHaveProperty(
      "category"
    );
    down = false;
    expect((await service.searchPackages()).packages[0].category).toBe(
      "Data Processing"
    );
  });

  it("reads the categories once for the life of the service", async () => {
    const served: PackageListResponse = {
      packages: [searchResult],
      total: 1,
      limit: 20,
      offset: 0,
      has_more: false,
    };
    const { fetch, service } = stubClient(served);

    await service.searchPackages();
    await service.searchPackages();

    const categoryReads = fetch.mock.calls.filter(
      ([url]) => url === `${PREFIX}/categories`
    );
    expect(categoryReads).toHaveLength(1);
  });

  it("rejects when the route does not answer 2xx", async () => {
    const { service } = stubClient({ detail: "nope" }, 404);

    await expect(service.searchPackages()).rejects.toThrow(
      "Failed to search packages"
    );
  });
});

describe("CodePackageService.getPopularPackages", () => {
  it("calls the popular route and maps its packages", async () => {
    const served: PopularPackageResponse = {
      packages: [searchResult],
      period: "all",
    };
    const { fetch, service } = stubClient(served);

    const packages = await service.getPopularPackages();

    expect(fetch).toHaveBeenCalledWith(`${PREFIX}/packages/popular`);
    expect(packages.map((p) => p.slug)).toEqual(["data-extractor"]);
    expect(packages[0].category).toBe("Data Processing");
  });
});

describe("CodePackageService.getPackage", () => {
  it("loads the package by its URL slug", async () => {
    const served: PackageDetailRead = {
      id: 7,
      name: "Data Extractor",
      slug: "data-extractor",
      description: "Extracts data",
      long_description: null,
      author_id: "4f1c2a9e-0000-4000-8000-000000000001",
      category_id: 7,
      license: "MIT",
      tags: [],
      is_verified: false,
      total_downloads: 0,
      avg_rating: null,
      created_at: "2026-11-01T10:00:00Z",
      updated_at: "2026-11-01T10:00:00Z",
      category: null,
      latest_version: null,
      total_versions: 0,
      total_ratings: 0,
    };
    const { fetch, service } = stubClient(served);

    const pkg = await service.getPackage("data-extractor");

    expect(fetch).toHaveBeenCalledWith(
      `${PREFIX}/packages/by-slug/data-extractor`
    );
    expect(pkg.slug).toBe("data-extractor");
    expect(pkg.id).toBe("7");
  });

  it("rejects on a 404 from the by-slug route", async () => {
    const { service } = stubClient({ detail: "Package not found" }, 404);

    await expect(service.getPackage("missing")).rejects.toThrow(
      "Package not found"
    );
  });
});

/**
 * A `SecurityScanResult` as the scanner's `model_dump()` stores it
 * (`backend/app/services/security/models.py`): WARNING status, which the
 * publishing service maps to a `passed` version.
 */
const warningScanResult: NonNullable<VersionRead["security_scan_result"]> = {
  status: "warning",
  issues: [
    {
      severity: "medium",
      issue_type: "file_operation",
      line_number: 3,
      column: 4,
      message: "File operation 'open' detected",
      code_snippet: "open('x')",
      suggestion: null,
    },
    {
      severity: "info",
      issue_type: "high_complexity",
      line_number: null,
      column: null,
      message: "Function is complex",
      code_snippet: null,
      suggestion: null,
    },
  ],
  risk_score: 30,
  recommendations: [],
  complexity_metrics: {},
  scanned_at: "2026-11-02T12:00:00Z",
};

function versionRead(overrides: Partial<VersionRead> = {}): VersionRead {
  return {
    id: 11,
    package_id: 7,
    version: "1.2.0",
    code_content: "def run():\n    return 1\n",
    function_name: "run",
    created_at: "2026-11-02T12:00:00Z",
    download_count: 5,
    changelog: "First release",
    dependencies: [{ name: "requests", version: ">=2.25.0" }],
    min_python_version: null,
    security_scan_status: "passed",
    security_scan_result: null,
    ...overrides,
  };
}

function detailRead(latest: VersionRead | null): PackageDetailRead {
  return {
    id: 7,
    name: "Data Extractor",
    slug: "data-extractor",
    description: "Extracts data",
    long_description: null,
    author_id: "4f1c2a9e-0000-4000-8000-000000000001",
    category_id: 21,
    license: "MIT",
    tags: [],
    is_verified: false,
    total_downloads: 0,
    avg_rating: null,
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T10:00:00Z",
    category: SERVED_CATEGORIES[0],
    latest_version: latest,
    total_versions: latest ? 1 : 0,
    total_ratings: 0,
  };
}

const SERVED = ["pending", "scanning", "passed", "failed", "skipped"] as const;

describe("CodePackageService.getPackage — the latest version's served scan", () => {
  it.each(SERVED)("%s maps through unchanged", async (status) => {
    const { service } = stubClient(
      detailRead(versionRead({ security_scan_status: status }))
    );

    const pkg = await service.getPackage("data-extractor");

    expect(pkg.latest_version?.security_scan.status).toBe(status);
    expect(pkg.latest_version?.security_scan.issues).toEqual([]);
  });

  it("builds latest_version from the served VersionRead", async () => {
    const { service } = stubClient(detailRead(versionRead()));

    const pkg = await service.getPackage("data-extractor");

    expect(pkg.latest_version).toEqual({
      id: "11",
      version: "1.2.0",
      package_id: "7",
      function_name: "run",
      code: "def run():\n    return 1\n",
      changelog: "First release",
      dependencies: [
        {
          package_id: "requests",
          package_name: "requests",
          version_constraint: ">=2.25.0",
          optional: false,
        },
      ],
      created_at: "2026-11-02T12:00:00Z",
      downloads: 5,
      compatibility: {},
      security_scan: { status: "passed", issues: [] },
    });
    expect(pkg.latest_version_number).toBe("1.2.0");
  });

  it("an unrecognized status string reads unknown, never passed", async () => {
    const { service } = stubClient(
      detailRead(versionRead({ security_scan_status: "quarantined" }))
    );

    const pkg = await service.getPackage("data-extractor");

    expect(pkg.latest_version?.security_scan.status).toBe("unknown");
  });

  it("a WARNING scan result is passed with its issues listed", async () => {
    const { service } = stubClient(
      detailRead(
        versionRead({
          security_scan_status: "passed",
          security_scan_result: warningScanResult,
        })
      )
    );

    const pkg = await service.getPackage("data-extractor");

    expect(pkg.latest_version?.security_scan).toEqual({
      status: "passed",
      scanned_at: "2026-11-02T12:00:00Z",
      issues: [
        {
          severity: "medium",
          description: "File operation 'open' detected",
          line_number: 3,
        },
        { severity: "info", description: "Function is complex" },
      ],
    });
  });

  it("a null latest_version is no published version, not a made-up one", async () => {
    const { service } = stubClient(detailRead(null));

    const pkg = await service.getPackage("data-extractor");

    expect(pkg.latest_version).toBeNull();
    expect(pkg.latest_version_number).toBeNull();
  });
});

describe("CodePackageService.getPackageVersions", () => {
  it("calls the served versions route", async () => {
    const { fetch, service } = stubClient([] satisfies VersionRead[]);

    await service.getPackageVersions("7");

    expect(fetch).toHaveBeenCalledWith(`${PREFIX}/packages/7/versions`);
  });

  it("zero versions is an empty list", async () => {
    const { service } = stubClient([] satisfies VersionRead[]);

    expect(await service.getPackageVersions("7")).toEqual([]);
  });

  it("one version carries its served id and scan", async () => {
    const { service } = stubClient([
      versionRead({ id: 21, security_scan_status: "failed" }),
    ] satisfies VersionRead[]);

    const versions = await service.getPackageVersions("7");

    expect(versions.map((v) => [v.id, v.security_scan.status])).toEqual([
      ["21", "failed"],
    ]);
  });

  it("many versions keep the served order and each status", async () => {
    const served: VersionRead[] = [
      versionRead({
        id: 33,
        version: "1.3.0",
        security_scan_status: "pending",
      }),
      versionRead({
        id: 32,
        version: "1.2.0",
        security_scan_status: "passed",
        security_scan_result: warningScanResult,
      }),
      versionRead({ id: 31, version: "1.1.0", security_scan_status: "failed" }),
      versionRead({ id: 30, version: "1.0.0", security_scan_status: "bogus" }),
    ];
    const { service } = stubClient(served);

    const versions = await service.getPackageVersions("7");

    expect(
      versions.map((v) => [
        v.id,
        v.version,
        v.security_scan.status,
        v.security_scan.issues.length,
      ])
    ).toEqual([
      ["33", "1.3.0", "pending", 0],
      ["32", "1.2.0", "passed", 2],
      ["31", "1.1.0", "failed", 0],
      ["30", "1.0.0", "unknown", 0],
    ]);
  });

  it("rejects when the route does not answer 2xx", async () => {
    const { service } = stubClient({ detail: "nope" }, 500);

    await expect(service.getPackageVersions("7")).rejects.toThrow(
      "Failed to fetch package versions"
    );
  });
});

describe("payloads with no scan read unknown", () => {
  it("getInstalledPackages: the installed version's scan is unknown", async () => {
    const served: ProjectPackagesResponse = {
      packages: [
        {
          id: 1,
          package_id: 7,
          version_id: 11,
          package_name: "Data Extractor",
          package_slug: "data-extractor",
          package_description: "Extracts data",
          version: "1.2.0",
          status: "active",
          installed_at: "2026-11-03T09:00:00Z",
          updated_at: "2026-11-03T09:00:00Z",
        },
      ],
      total: 1,
    };
    const { fetch, service } = stubClient(served);

    const [installation] = await service.getInstalledPackages("42");

    expect(fetch).toHaveBeenCalledWith(`${PREFIX}/projects/42/packages`);
    expect(installation.version).toMatchObject({
      id: "11",
      version: "1.2.0",
      security_scan: { status: "unknown", issues: [] },
    });
    expect(installation.package.latest_version).toBeUndefined();
    expect(installation.enabled).toBe(true);
    // The payload names no category, author, licence or download count, so
    // none is made up.
    expect(installation.package).not.toHaveProperty("category");
    expect(installation.package).not.toHaveProperty("author");
    expect(installation.package).not.toHaveProperty("total_downloads");
    expect(installation.package.license).toBeUndefined();
  });

  it("installPackage: the install response's scan is unknown", async () => {
    const served: InstallResponse = {
      id: 3,
      package_id: 7,
      version_id: 11,
      project_id: PROJECT_ID,
      status: "active",
      installed_at: "2026-11-03T09:00:00Z",
      package_name: "Data Extractor",
      package_version: "1.2.0",
    };
    const { fetch, service } = stubClient(served);

    const installation = await service.installPackage({
      package_id: "7",
      version_id: "11",
      project_id: PROJECT_ID,
    });

    expect(fetch).toHaveBeenCalledWith(
      `${PREFIX}/packages/7/install`,
      expect.objectContaining({ method: "POST" })
    );
    expect(installation.version.security_scan).toEqual({
      status: "unknown",
      issues: [],
    });
    expect(installation.package.latest_version).toBeUndefined();
    expect(installation.project_id).toBe(PROJECT_ID);
    expect(installation.enabled).toBe(true);
    expect(installation.package).not.toHaveProperty("category");
    expect(installation.package).not.toHaveProperty("author");
    expect(installation.package).not.toHaveProperty("total_downloads");
    expect(installation.package.license).toBeUndefined();
  });
});

/** The `PackageRead` the create and update routes serve. */
function packageRead(overrides: Partial<PackageRead> = {}): PackageRead {
  return {
    id: 9,
    name: "new-pkg",
    slug: "new-pkg",
    description: "A new package",
    author_id: "4f1c2a9e-0000-4000-8000-000000000001",
    category_id: 23,
    category: SERVED_CATEGORIES[2],
    license: "Apache-2.0",
    tags: ["io"],
    is_verified: false,
    total_downloads: 0,
    avg_rating: null,
    created_at: "2026-11-04T10:00:00Z",
    updated_at: "2026-11-05T10:00:00Z",
    ...overrides,
  };
}

/** The JSON body of the one write request the service sent. */
function sentBody(fetch: ReturnType<typeof stubClient>["fetch"]): unknown {
  const writes = (
    fetch.mock.calls as unknown as [string, { body?: string }?][]
  ).filter((call) => call[1]?.body !== undefined);
  expect(writes).toHaveLength(1);
  return JSON.parse(writes[0][1]?.body as string);
}

/** A refusal as the served app shapes it (`error_handler.py`). */
function refusal(message: string, extra: Record<string, unknown> = {}) {
  return {
    ...extra,
    error: "BAD_REQUEST",
    message,
    timestamp: 1798400000,
    path: "https://api.example.test/api/v1/code-packages/packages",
  };
}

/** The same body with the typed envelope nested under `refusal`. */
function typedRefusal(
  message: string,
  code: "conflict" | "invalid_request",
  discriminator: string,
  target: string,
  extra: Record<string, unknown> = {}
) {
  return refusal(message, {
    ...extra,
    refusal: {
      code,
      discriminator,
      next_action: { kind: "fix_request", target },
      glossary_terms: [],
      detail: message,
      source: "web_backend",
      observed_at: "2026-12-29T16:00:00+00:00",
    },
  });
}

describe("create and update map the served PackageRead", () => {
  it("createPackage sends exactly what the API stores and maps the answer", async () => {
    const { fetch, service } = stubClient(
      packageRead({ long_description: "# Usage" }),
      201
    );

    const pkg = await service.createPackage({
      name: "new-pkg",
      description: "A new package",
      readme: "# Usage",
      category_id: 23,
      tags: ["io"],
      license: "Apache-2.0",
    });

    expect(fetch).toHaveBeenCalledWith(
      `${PREFIX}/packages`,
      expect.objectContaining({ method: "POST" })
    );
    expect(sentBody(fetch)).toEqual({
      name: "new-pkg",
      description: "A new package",
      long_description: "# Usage",
      category_id: 23,
      tags: ["io"],
      license: "Apache-2.0",
    } satisfies components["schemas"]["PackageCreate"]);
    expect(pkg).toMatchObject({
      id: "9",
      slug: "new-pkg",
      category: "Integrations",
      license: "Apache-2.0",
      tags: ["io"],
      long_description: "# Usage",
      created_at: "2026-11-04T10:00:00Z",
      updated_at: "2026-11-05T10:00:00Z",
    });
    // PackageRead carries no version, so neither "no published version"
    // (null) nor a made-up one is asserted.
    expect(pkg).not.toHaveProperty("latest_version");
    expect(pkg).not.toHaveProperty("latest_version_number");
  });

  it("createPackage without a category reads no category list and sends none", async () => {
    const { fetch, service } = stubClient(packageRead(), 201, []);

    await service.createPackage({
      name: "new-pkg",
      description: "A new package",
      tags: [],
      license: "MIT",
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sentBody(fetch)).not.toHaveProperty("category_id");
  });

  it("createPackage rejects with the served refusal and status", async () => {
    const { service } = stubClient(
      typedRefusal(
        "A package named 'new-pkg' already exists",
        "conflict",
        "package_name_taken",
        "name"
      ),
      409
    );

    await expect(
      service.createPackage({
        name: "new-pkg",
        description: "A new package",
        tags: [],
        license: "MIT",
      })
    ).rejects.toMatchObject({
      status: 409,
      reading: {
        kind: "refusal",
        refusal: { detail: "A package named 'new-pkg' already exists" },
      },
    });
  });

  it("updatePackage sends exactly what the API stores, null clearing a field", async () => {
    const { fetch, service } = stubClient(packageRead());

    await service.updatePackage("9", {
      description: "Changed text",
      readme: null,
      category_id: null,
      tags: ["io"],
      license: "MIT",
    });

    expect(sentBody(fetch)).toEqual({
      description: "Changed text",
      long_description: null,
      category_id: null,
      tags: ["io"],
      license: "MIT",
    } satisfies components["schemas"]["PackageUpdate"]);
  });

  it("updatePackage: no category leaves category absent, no licence stays absent", async () => {
    const served = packageRead({ license: null, category: null });
    delete served.category_id;
    const { fetch, service } = stubClient(served);

    const pkg = await service.updatePackage("9", { description: "changed" });

    expect(fetch).toHaveBeenCalledWith(
      `${PREFIX}/packages/9`,
      expect.objectContaining({ method: "PUT" })
    );
    expect(pkg).not.toHaveProperty("category");
    expect(pkg.license).toBeUndefined();
    expect(pkg).not.toHaveProperty("latest_version_number");
    expect(pkg.updated_at).toBe("2026-11-05T10:00:00Z");
  });
});

describe("install and uninstall name the project by its UUID", () => {
  const installed: InstallResponse = {
    id: 3,
    package_id: 7,
    version_id: 11,
    project_id: PROJECT_ID,
    status: "active",
    installed_at: "2026-11-03T09:00:00Z",
    package_name: "Data Extractor",
    package_version: "1.2.0",
  };

  it("installPackage sends the project and the version", async () => {
    const { fetch, service } = stubClient(installed);

    await service.installPackage({
      package_id: "7",
      version_id: "11",
      project_id: PROJECT_ID,
    });

    expect(sentBody(fetch)).toEqual({
      project_id: PROJECT_ID,
      version_id: 11,
    } satisfies InstallRequest);
  });

  it("installPackage with no version names only the project", async () => {
    const { fetch, service } = stubClient(installed);

    await service.installPackage({ package_id: "7", project_id: PROJECT_ID });

    expect(sentBody(fetch)).toEqual({
      project_id: PROJECT_ID,
    } satisfies InstallRequest);
  });

  it("uninstallPackage sends the project", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const service = new CodePackageService({ fetch } as unknown as HttpClient);

    await service.uninstallPackage("7", PROJECT_ID);

    expect(fetch).toHaveBeenCalledWith(`${PREFIX}/packages/7/uninstall`, {
      method: "POST",
      body: JSON.stringify({
        project_id: PROJECT_ID,
      } satisfies UninstallRequest),
    });
  });

  it("both reject with the served sentence", async () => {
    const { service } = stubClient(refusal("Project not found"), 404);

    await expect(
      service.installPackage({ package_id: "7", project_id: PROJECT_ID })
    ).rejects.toThrow("Project not found");
    await expect(service.uninstallPackage("7", PROJECT_ID)).rejects.toThrow(
      "Project not found"
    );
  });
});

describe("publishVersion", () => {
  const request = {
    version: "1.0.0",
    code: "def run():\n    return 1\n",
    function_name: "run",
  };

  it("sends the code and its entry function, and returns the served version", async () => {
    const { fetch, service } = stubClient(
      versionRead({ id: 40, version: "1.0.0", security_scan_status: "passed" }),
      201
    );

    const version = await service.publishVersion("7", request);

    // One request: a published version is not made to depend on a second read.
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sentBody(fetch)).toEqual({
      version: "1.0.0",
      code_content: request.code,
      function_name: "run",
    });
    expect(version).toMatchObject({
      id: "40",
      version: "1.0.0",
      security_scan: { status: "passed" },
    });
  });

  it("a refused scan rejects with the refusal and the scanner's issues", async () => {
    const { service } = stubClient(
      typedRefusal(
        "Security scan failed. Version 1.0.0 is now used: publish the corrected code under a new version number",
        "invalid_request",
        "package_security_scan_failed",
        "code_content",
        {
          scan_result: {
            status: "failed",
            issues: [
              {
                severity: "critical",
                message: "eval is blocked",
                line_number: 2,
              },
            ],
          },
        }
      ),
      400
    );

    const error = await service.publishVersion("7", request).catch((e) => e);

    expect(error).toBeInstanceOf(PublishVersionError);
    expect(error.status).toBe(400);
    expect(error.reading.kind).toBe("refusal");
    expect(error.reading.refusal.detail).toBe(
      "Security scan failed. Version 1.0.0 is now used: publish the corrected code under a new version number"
    );
    expect(error.issues).toEqual([
      { severity: "critical", description: "eval is blocked", line_number: 2 },
    ]);
  });

  it("any other refusal carries no issues, whatever the body is", async () => {
    const { service } = stubClient(
      typedRefusal(
        "Version 1.0.0 already exists",
        "conflict",
        "package_version_exists",
        "version"
      ),
      409
    );
    await expect(service.publishVersion("7", request)).rejects.toMatchObject({
      status: 409,
      reading: {
        kind: "refusal",
        refusal: { detail: "Version 1.0.0 already exists" },
      },
      issues: [],
    });

    const html = new CodePackageService({
      fetch: async () => new Response("<html>502</html>", { status: 502 }),
    } as unknown as HttpClient);
    await expect(html.publishVersion("7", request)).rejects.toMatchObject({
      message: "HTTP 502",
      issues: [],
    });
  });
});

describe("categories", () => {
  it("the search filter sends the category's id", async () => {
    const { fetch, service } = stubClient({
      packages: [],
      total: 0,
      limit: 20,
      offset: 0,
      has_more: false,
    } satisfies PackageListResponse);

    await service.searchPackages({ category: 22 });

    const url = new URL(fetch.mock.calls[0][0], "http://test");
    expect(url.searchParams.get("category")).toBe("22");
  });

  it("getCategories serves id and name, and rejects when unread", async () => {
    const ok = stubClient(null);
    expect(await ok.service.getCategories()).toEqual([
      { id: 21, name: "Data Processing" },
      { id: 22, name: "Utilities" },
      { id: 23, name: "Integrations" },
    ]);

    const down = stubClient(null, 200, null);
    await expect(down.service.getCategories()).rejects.toThrow(
      "Categories could not be loaded"
    );
  });

  it("getCategories refreshes the list package categories resolve from", async () => {
    let categories = [SERVED_CATEGORIES[0]];
    const popular: PopularPackageResponse = {
      packages: [
        {
          id: 1,
          name: "p",
          slug: "p",
          description: "A package",
          author_id: "4f1c2a9e-0000-4000-8000-000000000001",
          category_id: 22,
          category_name: null,
          license: null,
          tags: [],
          is_verified: false,
          total_downloads: 0,
          avg_rating: null,
          latest_version: null,
          created_at: "2026-11-04T10:00:00Z",
        },
      ],
      period: "all",
    };
    const service = new CodePackageService({
      fetch: async (url: string) =>
        jsonResponse(url.endsWith("/categories") ? categories : popular),
    } as unknown as HttpClient);
    expect((await service.getPopularPackages())[0]).not.toHaveProperty(
      "category"
    );

    categories = SERVED_CATEGORIES;
    await service.getCategories();

    expect((await service.getPopularPackages())[0].category).toBe("Utilities");
  });
});
