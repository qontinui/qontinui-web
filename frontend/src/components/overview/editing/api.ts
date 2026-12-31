/**
 * The overview authoring contract, client side (plan
 * `2026-09-20-overview-authoring-layer` §1). Every editable overview resource
 * is read and written through these calls; no page hand-rolls its own save.
 *
 * What the contract guarantees, and this module relies on:
 * - every record carries `id` and `version`;
 * - a write names the version it was built on (`If-Match`), and a stale one
 *   is refused with the SERVER'S copy — {@link VersionConflictError};
 * - every read carries `can_edit`, decided for the project on screen by the
 *   same rule the write enforces.
 *
 * Built on `httpClient.fetch` rather than its `get`/`patch` helpers, because
 * those flatten every failure into a message string and the conflict body is
 * the whole point of a 409 here.
 *
 * Every call takes the project to send it in (`pin`). A page passes its view's
 * (`useOverviewPin`): none for the team, whose requests go to the project
 * selected when they are sent, and always one for a customer's workspace.
 */

import { httpClient } from "@/services/service-factory";
import { ApiConfig } from "@/services/api-config";
import { pinned, type ProjectPin } from "@/services/http-client";
import {
  describeViolations,
  readViolations,
  type Violation,
} from "./violations";

export const OVERVIEW_API = "/api/v1/overview";

/** What every overview request takes. */
export interface RequestOptions {
  /** The project to send it in, on every attempt. Omitted, it goes to the one
   *  selected when it is sent. */
  pin?: ProjectPin;
}

/** Where a write comes from, recorded in the change log. Omitted means `api`. */
export type WriteSource = "ui" | "import";

/** What a write through the contract takes. */
export interface WriteOptions extends RequestOptions {
  /** For the change log. Default `ui`. */
  source?: WriteSource;
}

export interface VersionedRecord {
  id: string;
  version: number;
}

export interface ResourceList<T> {
  items: T[];
  total: number;
  can_edit: boolean;
  /** The store answered but cannot see its data: an empty list is UNKNOWN. */
  degraded: string | null;
  /** The store left out records that are not shared with this caller (a
   *  member without a team role). Says that some were, never which. Absent
   *  from an older backend, which withholds nothing. */
  withheld?: boolean;
}

export interface ResourceItem<T> {
  item: T;
  can_edit: boolean;
}

export interface ResourceDescriptor {
  name: string;
  path: string;
  title: string;
  description: string;
  operations: string[];
  can_edit: boolean;
  /** Whether the caller may read this resource at all — what the read routes
   *  enforce. False only for a member without a team role on a resource that
   *  shares nothing with them. */
  can_read?: boolean;
  schemas: Record<string, JsonSchema>;
}

export interface ResourceCatalog {
  tenant_id: string;
  resources: ResourceDescriptor[];
}

export interface ChangeLogEntry {
  id: string;
  resource: string;
  record_id: string;
  action: "create" | "update" | "delete";
  source: "ui" | "api" | "import";
  actor: string | null;
  created_at: string;
  version_before: number | null;
  version_after: number | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** The device whose credential made the write, when a device did. Plan
   *  `2026-10-07-agents-publish-documents-to-the-project-overview` D2. */
  via_device?: string | null;
  /** The session the writer REPORTED (`X-Overview-Session`) — a label,
   *  never proof. */
  via_session?: string | null;
}

export interface ChangeLogPage {
  entries: ChangeLogEntry[];
  truncated: boolean;
}

/** The subset of JSON Schema the served write schemas use. */
export interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  anyOf?: JsonSchema[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  pattern?: string;
  enum?: unknown[];
  title?: string;
  "x-numeric"?: { precision: number; scale: number };
  [key: string]: unknown;
}

/** Any refusal: the status, the server's `error` code, a readable line, and
 *  the rules the write broke when the server listed them. */
export class ResourceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly violations: readonly Violation[] = []
  ) {
    super(message);
    this.name = "ResourceError";
  }
}

/** A write built on a version the server has moved past. Carries theirs. */
export class VersionConflictError<T> extends ResourceError {
  constructor(readonly current: T) {
    super(
      409,
      "version_conflict",
      "Somebody else saved this since you opened it."
    );
    this.name = "VersionConflictError";
  }
}

/** A plain sentence for a failed write, for a reader who is not an engineer. */
export function describeWriteFailure(err: unknown): string {
  if (err instanceof ResourceError) {
    if (err.status === 403)
      return "You can read this project's overview but not change it.";
    if (err.status === 401) return "Your session has expired. Sign in again.";
    if (err.status >= 500)
      return "The service that stores this isn't responding. Your text is kept here; try again in a few minutes.";
    if (err.violations.length > 0)
      return `It wasn't saved. ${describeViolations(err.violations)}`;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

async function readError(response: Response): Promise<ResourceError> {
  return errorFrom(response.status, await response.text().catch(() => ""));
}

/** A refusal from its status and body text. */
function errorFrom(status: number, text: string): ResourceError {
  let code: string | null = null;
  let message = text || `The request failed (${status}).`;
  let violations: Violation[] = [];
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const detail = (body.detail ?? body) as unknown;
    if (detail && typeof detail === "object" && !Array.isArray(detail)) {
      const d = detail as Record<string, unknown>;
      if (typeof d.error === "string") code = d.error;
      if (typeof d.message === "string") message = d.message;
      violations = readViolations(d.violations);
    } else if (Array.isArray(detail)) {
      // FastAPI validation: [{loc, msg}] — name the field and say why.
      message = detail
        .map((e) => {
          const item = e as { loc?: unknown[]; msg?: string };
          const field = item.loc?.slice(1).join(".") || "value";
          return `${field}: ${item.msg ?? "invalid"}`;
        })
        .join("; ");
      code = "validation";
    } else if (typeof detail === "string") {
      message = detail;
    }
  } catch {
    // Not JSON — keep the raw text.
  }
  return new ResourceError(status, code, message, violations);
}

/**
 * Whether a failed write was definitely refused — the server answered and
 * said no — as opposed to lost (a timeout, a dropped connection, a 5xx), when
 * it may well have been applied. A retry of a LOST create must reuse its
 * Idempotency-Key so the server answers with what the first attempt made;
 * only a refused one is a new request.
 */
export function isRefusal(err: unknown): boolean {
  return (
    err instanceof ResourceError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429
  );
}

interface SendOptions extends RequestOptions {
  body?: unknown;
  ifMatch?: number;
  idempotencyKey?: string;
  source?: WriteSource;
}

async function send(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  options: SendOptions & {
    form?: FormData;
    timeoutMs?: number;
    maxRetries?: number;
  } = {}
): Promise<Response> {
  const headers: Record<string, string> = {
    ...(pinned(options.pin).headers as Record<string, string> | undefined),
  };
  if (options.ifMatch !== undefined)
    headers["If-Match"] = `"${options.ifMatch}"`;
  if (options.idempotencyKey)
    headers["Idempotency-Key"] = options.idempotencyKey;
  if (options.source) headers["X-Overview-Source"] = options.source;
  return httpClient.fetch(`${ApiConfig.getBaseUrl()}${url}`, {
    method,
    headers,
    body:
      options.form ??
      (options.body === undefined ? undefined : JSON.stringify(options.body)),
    // A create carrying an Idempotency-Key is safe to re-issue: the server
    // answers a repeat with the record the first attempt made.
    idempotent: method === "POST" && Boolean(options.idempotencyKey),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxRetries !== undefined
      ? { maxRetries: options.maxRetries }
      : {}),
  });
}

/** A 409 carrying the server's copy becomes a {@link VersionConflictError};
 *  any other refusal a {@link ResourceError}. */
async function refusal<T>(response: Response): Promise<ResourceError> {
  if (response.status === 409) {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { error?: string; current?: T };
      if (body.error === "version_conflict" && body.current) {
        return new VersionConflictError<T>(body.current);
      }
    } catch {
      // Not JSON: reported as the text below.
    }
    // Any other 409 (a name already taken, a key reused) reads like any
    // other refusal: its message, not its raw body.
    return errorFrom(409, text);
  }
  return readError(response);
}

function query(params?: Record<string, string | readonly string[]>): string {
  if (!params) return "";
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const v of typeof value === "string" ? [value] : value)
      qs.append(key, v);
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export async function fetchCatalog({
  pin,
}: RequestOptions = {}): Promise<ResourceCatalog> {
  const response = await send("GET", `${OVERVIEW_API}/resources`, { pin });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as ResourceCatalog;
}

export async function listResource<T>(
  path: string,
  params?: Record<string, string | readonly string[]>,
  { pin }: RequestOptions = {}
): Promise<ResourceList<T>> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/${path}${query(params)}`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as ResourceList<T>;
}

export async function getResource<T>(
  path: string,
  id: string,
  { pin }: RequestOptions = {}
): Promise<ResourceItem<T>> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/${path}/${encodeURIComponent(id)}`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as ResourceItem<T>;
}

export async function updateResource<T>(
  path: string,
  id: string,
  patch: Record<string, unknown>,
  version: number,
  { source = "ui", pin }: WriteOptions = {}
): Promise<T> {
  const response = await send(
    "PATCH",
    `${OVERVIEW_API}/${path}/${encodeURIComponent(id)}`,
    { body: patch, ifMatch: version, source, pin }
  );
  if (!response.ok) throw await refusal<T>(response);
  return ((await response.json()) as ResourceItem<T>).item;
}

// Resource-specific calls. Each spells its own path, so the route walker
// (`lib/api/route-walker.test.ts`) can check it against the OpenAPI snapshot;
// a generic `path` parameter would leave it unresolved.

/**
 * Replace the settings of `pin`'s project. This route REPLACES every field and defaults
 * what is omitted, so `body` must carry all of them; build it with
 * `saveBaseCurrency`, never by hand. It answers the bare settings, not an
 * `{item}` envelope, and a stale `expected_version` is a 409 whose body has no
 * server copy: a {@link ResourceError} with status 409, so re-read to continue.
 *
 * Never re-issued: the client would otherwise retry a PUT on a 5xx, and if the
 * first attempt had landed the retry would 409 against its own write.
 *
 * The project is named on the request, because neither the body nor the answer
 * names one: a replay after a token refresh would otherwise read the selection
 * again and could replace a different project's settings. So this is the one
 * call whose `pin` is required, whoever the page is for.
 */
export async function writeSettings<T>(
  body: Record<string, unknown>,
  { pin }: { pin: ProjectPin }
): Promise<T> {
  const response = await send("PUT", `${OVERVIEW_API}/settings`, {
    body,
    source: "ui",
    maxRetries: 0,
    pin,
  });
  if (!response.ok) throw await refusal<T>(response);
  return (await response.json()) as T;
}

/** Delete an uploaded file; `version` is the one on screen (always 1). */
export async function deleteFile<T>(
  id: string,
  version: number,
  { pin }: RequestOptions = {}
): Promise<void> {
  const response = await send(
    "DELETE",
    `${OVERVIEW_API}/files/${encodeURIComponent(id)}`,
    { ifMatch: version, source: "ui", pin }
  );
  if (!response.ok) throw await refusal<T>(response);
}

/** Delete a recorded cost, built on `version` (the one on screen). */
export async function deleteCostEntry<T>(
  id: string,
  version: number,
  { pin }: RequestOptions = {}
): Promise<void> {
  const response = await send(
    "DELETE",
    `${OVERVIEW_API}/cost-entries/${encodeURIComponent(id)}`,
    { ifMatch: version, source: "ui", pin }
  );
  if (!response.ok) throw await refusal<T>(response);
}

/** Delete a recurring cost that has no recorded periods (the server refuses
 *  one that has: it is given an end date instead). */
export async function deleteRecurringCost<T>(
  id: string,
  version: number,
  { pin }: RequestOptions = {}
): Promise<void> {
  const response = await send(
    "DELETE",
    `${OVERVIEW_API}/recurring-costs/${encodeURIComponent(id)}`,
    { ifMatch: version, source: "ui", pin }
  );
  if (!response.ok) throw await refusal<T>(response);
}

/** Delete a cost category no cost uses. */
export async function deleteCostCategory<T>(
  id: string,
  version: number,
  { pin }: RequestOptions = {}
): Promise<void> {
  const response = await send(
    "DELETE",
    `${OVERVIEW_API}/cost-categories/${encodeURIComponent(id)}`,
    { ifMatch: version, source: "ui", pin }
  );
  if (!response.ok) throw await refusal<T>(response);
}

/** A page's versions, newest first. */
export async function fetchPageVersions<T>(
  pageId: string,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/pages/${encodeURIComponent(pageId)}/versions`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

/** One version of a page, with its text. */
export async function fetchPageVersion<T>(
  pageId: string,
  version: number,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/pages/${encodeURIComponent(pageId)}/versions/${version}`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

/** The pages that link to this one. */
export async function fetchPageBacklinks<T>(
  pageId: string,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/pages/${encodeURIComponent(pageId)}/backlinks`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

/**
 * A report's timeline (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D10):
 * the report, its stops in time order, what changed at each, and what the
 * server withheld. Report blocks read it only through `ReportContext`.
 */
export async function fetchReportView<T>(
  reportId: string,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/reports/${encodeURIComponent(reportId)}/view`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

/** Restore `version` of a page, written on `current` (the version on
 *  screen). Answers the page as the restore left it. */
export async function revertPage<T>(
  pageId: string,
  version: number,
  current: number,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "POST",
    `${OVERVIEW_API}/pages/${encodeURIComponent(pageId)}/versions/${version}/revert`,
    { ifMatch: current, source: "ui", pin }
  );
  if (!response.ok) throw await refusal<T>(response);
  return ((await response.json()) as ResourceItem<T>).item;
}

/** A report's saved versions, newest first. */
export async function fetchReportVersions<T>(
  reportId: string,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/reports/${encodeURIComponent(reportId)}/versions`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

/** One version of a report, with its text. */
export async function fetchReportVersion<T>(
  reportId: string,
  version: number,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/reports/${encodeURIComponent(reportId)}/versions/${version}`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

/** Restore `version` of a report, written on `current` (the version on
 *  screen). Answers the report as the restore left it. */
export async function revertReport<T>(
  reportId: string,
  version: number,
  current: number,
  { pin }: RequestOptions = {}
): Promise<T> {
  const response = await send(
    "POST",
    `${OVERVIEW_API}/reports/${encodeURIComponent(reportId)}/versions/${version}/revert`,
    { ifMatch: current, source: "ui", pin }
  );
  if (!response.ok) throw await refusal<T>(response);
  return ((await response.json()) as ResourceItem<T>).item;
}

/** A stored file's bytes, from its authenticated download route (a plain link
 *  would carry no credentials). */
export async function fetchFileBlob(
  fileId: string,
  { pin }: RequestOptions = {}
): Promise<Blob> {
  const response = await send(
    "GET",
    `${OVERVIEW_API}/files/${encodeURIComponent(fileId)}/content`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return response.blob();
}

/** Upload one file (multipart). `pageId` attaches it to a document. */
export async function uploadFile<T>(
  file: File,
  idempotencyKey: string,
  pageId?: string,
  { pin }: RequestOptions = {}
): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  if (pageId) form.append("page_id", pageId);
  const response = await send("POST", `${OVERVIEW_API}/files`, {
    form,
    idempotencyKey,
    source: "ui",
    pin,
    // The request timeout runs until the response starts, so it covers the
    // whole upload: allow for a slow uplink (50 KB/s) with two minutes'
    // floor, rather than cutting a 25 MB file off at the one-minute default.
    timeoutMs: Math.max(120_000, Math.ceil(file.size / 50_000) * 1000),
  });
  if (!response.ok) throw await readError(response);
  return ((await response.json()) as ResourceItem<T>).item;
}

export async function createResource<T>(
  path: string,
  body: Record<string, unknown>,
  idempotencyKey: string,
  { source = "ui", pin }: WriteOptions = {}
): Promise<T> {
  const response = await send("POST", `${OVERVIEW_API}/${path}`, {
    body,
    idempotencyKey,
    source,
    pin,
  });
  if (!response.ok) throw await readError(response);
  return ((await response.json()) as ResourceItem<T>).item;
}

/** A record's write history, newest first — or, with `recordId` null, the
 *  whole resource's (every milestone, say). `source` keeps only the writes
 *  made one way (`api`: agents and scripts). */
export async function fetchChangeLog(
  resource: string,
  recordId: string | null,
  options: RequestOptions & {
    limit?: number;
    source?: ChangeLogEntry["source"];
  } = {}
): Promise<ChangeLogPage> {
  const { limit = 20, source, pin } = options;
  const response = await send(
    "GET",
    `${OVERVIEW_API}/change-log${query({
      resource,
      ...(recordId === null ? {} : { record_id: recordId }),
      ...(source ? { source } : {}),
      limit: String(limit),
    })}`,
    { pin }
  );
  if (!response.ok) throw await readError(response);
  return (await response.json()) as ChangeLogPage;
}
