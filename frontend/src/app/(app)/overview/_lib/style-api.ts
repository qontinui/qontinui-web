/**
 * `GET /api/v1/overview/style` — what each product of the project looks like,
 * as its own repository records it (plan
 * `2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it`,
 * Phases 4 and 5). The shapes are the backend's (`app/overview/style.py`),
 * generated. Nothing here writes: a look changes in the product's repository.
 */

import type { components } from "@/lib/api-client/generated-types";
import { ApiConfig } from "@/services/api-config";
import { pinned } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import {
  OVERVIEW_API,
  type RequestOptions,
} from "@/components/overview/editing/api";

type Schemas = components["schemas"];
export type StyleList = Schemas["StyleList"];
export type StyleApp = Schemas["StyleApp"];
export type StyleProduct = Schemas["StyleProduct"];
export type StyleCompiled = Schemas["StyleCompiled"];
export type StyleLook = Schemas["StyleLook"];
export type StyleLookPart = Schemas["StyleLookPart"];
export type StyleMainColour = Schemas["StyleMainColour"];
export type StyleTypeface = Schemas["StyleTypeface"];
export type StyleMedia = Schemas["StyleMedia"];
export type StyleLibrary = Schemas["StyleLibrary"];
export type StyleLeaf = Schemas["StyleLeaf"];
export type StyleExclusion = Schemas["StyleExclusion"];
export type StyleUnreadRepo = Schemas["StyleUnreadRepo"];

export const STYLE_PATH = `${OVERVIEW_API}/style`;

/** A refused style request. `code` is the backend's word for it, and the page
 *  has a sentence for each; `reason` says more about a file. */
export class StyleRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly reason: string | null,
    readonly retryAfterSeconds: number | null,
    message: string
  ) {
    super(message);
    this.name = "StyleRequestError";
  }
}

async function refused(response: Response): Promise<StyleRequestError> {
  const text = await response.text().catch(() => "");
  let detail: Record<string, unknown> = {};
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    // The error handler lifts a typed refusal's fields out of `detail`.
    const inner = body.detail ?? body;
    if (inner && typeof inner === "object")
      detail = inner as Record<string, unknown>;
  } catch {
    // Not JSON: a gateway's own page.
  }
  const word = (value: unknown) => (typeof value === "string" ? value : null);
  return new StyleRequestError(
    response.status,
    word(detail.error),
    word(detail.reason),
    typeof detail.retry_after_seconds === "number"
      ? detail.retry_after_seconds
      : null,
    // Worded as `httpClient`'s own failures are, for `describeFailure`.
    `GET ${response.url} failed: ${response.status} - ${text}`
  );
}

async function get(
  path: string,
  { pin, signal }: RequestOptions & { signal?: AbortSignal }
): Promise<Response> {
  const response = await httpClient.fetch(
    `${ApiConfig.getBaseUrl()}${STYLE_PATH}${path}`,
    {
      method: "GET",
      ...pinned(pin),
      // "Still collecting" and "could not read" are answers. The page says so at
      // once and asks again by itself.
      noRetryStatuses: [503],
      signal,
    }
  );
  if (!response.ok) throw await refused(response);
  return response;
}

export async function fetchStyles(
  options: RequestOptions = {}
): Promise<StyleList> {
  return (await get("", options)).json() as Promise<StyleList>;
}

export async function fetchStyle(
  appId: string,
  options: RequestOptions = {}
): Promise<StyleProduct> {
  const path = `/${encodeURIComponent(appId)}`;
  return (await get(path, options)).json() as Promise<StyleProduct>;
}

/** The bytes of a file the product's style names. The blob's type comes from
 *  the bytes, not from the file's name. */
export async function fetchStyleFile(
  appId: string,
  sha256: string,
  options: RequestOptions & { signal?: AbortSignal } = {}
): Promise<Blob> {
  const path = `/${encodeURIComponent(appId)}/files/${sha256}`;
  return (await get(path, options)).blob();
}
