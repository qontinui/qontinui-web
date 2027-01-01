import { describe, expect, it } from "vitest";
import { PassThrough, Readable } from "node:stream";
import { NextRequest } from "next/server";
import { getCloneableBody } from "next/dist/server/body-streams";
import { canonicalRunnerCallback } from "@/app/(app)/connect-runner/callback-redirect";
import { FORMATS } from "@/lib/image-slots/manifest";
import {
  PROXY_BODY_COPY_BYTES,
  PROXY_MAX_BODY_BYTES,
} from "../config/proxy-body-limit.mjs";
import { config, middleware } from "./middleware";

/** An anonymous request, as a link-preview crawler sends it: no cookies. */
function anonymous(path: string) {
  return middleware(new NextRequest(`https://qontinui.io${path}`));
}

/**
 * Where Next serves the app's social cards: `app/` and `app/(marketing)/`
 * (`src/lib/public-routes.test.ts` derives these from the files on disk).
 */
const SOCIAL_CARD_ROUTES = [
  "/opengraph-image",
  "/twitter-image",
  "/opengraph-image-pwu6ef",
  "/twitter-image-pwu6ef",
];

describe("middleware — anonymous requests", () => {
  // One plain test, not `it.each`, so it can be named exactly: it is the
  // arming test for the card routes' public-route entry.
  it("lets an anonymous link-preview crawler fetch every social card", async () => {
    for (const path of SOCIAL_CARD_ROUTES) {
      const res = await anonymous(path);

      expect({ path, redirect: res.headers.get("location") }).toEqual({
        path,
        redirect: null,
      });
      expect({ path, next: res.headers.get("x-middleware-next") }).toEqual({
        path,
        next: "1",
      });
    }
  });

  it("still sends an anonymous request for a protected route to /login", async () => {
    const res = await anonymous("/build/workflows");

    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
  });

  it("keeps a lookalike of a card route gated", async () => {
    // `-xg4ifa` is the suffix an `(app)` group card would be served at;
    // `opengraph-image2` is a numbered card no tree serves.
    for (const path of [
      "/opengraph-image2",
      "/opengraph-image-xg4ifa",
      "/twitter-image9-zzzzzz",
    ]) {
      const res = await anonymous(path);

      expect({ path, status: res.status }).toEqual({ path, status: 307 });
      expect(new URL(res.headers.get("location") ?? "").pathname).toBe(
        "/login"
      );
    }
  });
});

describe("middleware — the size of a proxied request", () => {
  function upload(bytes: number) {
    return middleware(
      new NextRequest("https://qontinui.io/api/v1/recordings/upload", {
        method: "POST",
        headers: { "content-length": String(bytes) },
      })
    );
  }

  it("refuses a body longer than the proxy forwards, instead of letting it be cut", async () => {
    const res = await upload(PROXY_MAX_BODY_BYTES + 1);

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      error: "request_too_large",
      max_bytes: PROXY_MAX_BODY_BYTES,
    });
  });

  it("forwards a body of exactly the limit", async () => {
    const res = await upload(PROXY_MAX_BODY_BYTES);

    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  /** A request that declares no length, as a chunked one does. */
  function chunked(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
    return middleware(
      new NextRequest("https://qontinui.io/api/v1/recordings/upload", {
        method: "POST",
        body,
        signal,
        duplex: "half",
      })
    );
  }

  /** `bytes` in 1 MB parts, all the same memory: only its length is read. */
  function* parts(bytes: number) {
    const part = Buffer.alloc(1024 * 1024);
    for (let left = bytes; left > 0; left -= part.byteLength) {
      yield part.subarray(0, left);
    }
  }

  function chunkedUpload(bytes: number) {
    return chunked(ReadableStream.from(parts(bytes)));
  }

  it("refuses a chunked body longer than the limit, which declares no length", async () => {
    const res = await chunkedUpload(PROXY_MAX_BODY_BYTES + 1);

    expect(res.status).toBe(413);
  });

  it("forwards a chunked body of exactly the limit", async () => {
    const res = await chunkedUpload(PROXY_MAX_BODY_BYTES);

    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  // The middleware never sees the whole of a longer body, only the copy
  // Next.js cut, so this runs Next.js's own cutting.
  it("refuses the copy Next.js cuts from a longer chunked body", async () => {
    const source = new PassThrough();
    const copy = getCloneableBody(
      source as never,
      PROXY_BODY_COPY_BYTES
    ).cloneBodyStream();
    Readable.from(parts(PROXY_BODY_COPY_BYTES + 2 * 1024 * 1024)).pipe(source);

    // Iterated, as Next.js reads it: the copy's writable side never finishes.
    const res = await chunked(ReadableStream.from(copy));

    expect(res.status).toBe(413);
  });

  // Next.js leaves its copy open when the client disconnects mid-upload.
  it.each(["while it is read", "before it is read"])(
    "stops reading a chunked body when the request is aborted %s",
    async (when) => {
      const client = new AbortController();
      if (when === "before it is read") client.abort();
      const unending = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new Uint8Array(1)),
      });
      const pending = chunked(unending, client.signal);
      client.abort();

      await expect(pending).resolves.toBeDefined();
    }
  );
});

describe("middleware — a qontinui-studio preview load", () => {
  // Studio's D7 gate (plan 2026-10-13-image-generation-and-visual-judgment,
  // Phase 19) loads a page with these two params and reads them back; the
  // page must keep them on every path the middleware takes.
  const PREVIEW = "/runs/active?studio_batch=b-20261019&studio_attempt=2";

  it("passes an authenticated preview through with its query intact", async () => {
    const req = new NextRequest(`https://qontinui.io${PREVIEW}`);
    req.cookies.set("access_token", "x");
    const res = await middleware(req);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("carries both params through the login bounce", async () => {
    const res = await anonymous(PREVIEW);
    const next = new URL(res.headers.get("location") ?? "").searchParams.get(
      "next"
    );
    expect(next).toBe(PREVIEW);
  });
});

describe("middleware — image-slot files", () => {
  // Every format studio publishes, by the extension it writes. A gated one
  // breaks <picture> for every logged-out visitor: the browser takes the
  // first <source> whose type it supports, follows the redirect, and does
  // not fall back to the next source.
  const EXTENSIONS = FORMATS.map(([, , extension]) => extension);

  it("covers every format the slot reader serves", async () => {
    expect([...EXTENSIONS].sort()).toEqual([
      "avif",
      "jpg",
      "png",
      "svg",
      "webp",
    ]);
  });

  it.each(EXTENSIONS)(
    "lets an anonymous request for a .%s slot file through",
    async (ext) => {
      const res = await anonymous(
        `/image-slots/runs.active.idle.${ext}?sha=${"a".repeat(64)}`
      );
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
  );

  it.each(EXTENSIONS)(
    "keeps .%s files out of the middleware altogether",
    async (ext) => {
      const matcher = new RegExp(`^${config.matcher[0]}$`);
      expect(matcher.test(`/image-slots/x.${ext}`)).toBe(false);
      expect(matcher.test("/runs/active")).toBe(true);
    }
  );
});

describe("middleware — the site's own media", () => {
  it.each([
    "/media/brand/q-logo.png",
    "/media/video/factory/opening.mp4",
    "/media/video/factory/opening.webm",
    "/media/fonts/studio/fonts/OFL.txt",
  ])("lets an anonymous request for %s through", async (path) => {
    const res = await anonymous(path);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("middleware — the login bounce's next", () => {
  it("never emits a next that begins with more than one slash", async () => {
    const res = await anonymous("//elsewhere.example/build/workflows?x=1");
    const next = new URL(res.headers.get("location") ?? "").searchParams.get(
      "next"
    );
    expect(next).toBe("/elsewhere.example/build/workflows?x=1");
  });
});

describe("middleware — a pairing link opened while signed out", () => {
  // The runner opens /connect-runner with its loopback callback in the query.
  // Next's NextURL rewrites the first loopback literal anywhere in the URL,
  // the query included, so the callback can come back from the sign-in bounce
  // spelled `localhost`. Whatever Next does to the query, the page must still
  // be able to redirect to the runner's 127.0.0.1 address after sign-in.
  it("still yields the runner's 127.0.0.1 callback after the login bounce", async () => {
    const res = await anonymous(
      "/connect-runner?callback=http%3A%2F%2F127.0.0.1%3A9876%2Fauth%2Frunner-token-callback"
    );
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");

    const next = location.searchParams.get("next") ?? "";
    const callback =
      new URL(next, "https://qontinui.io").searchParams.get("callback") ?? "";
    expect(canonicalRunnerCallback(decodeURIComponent(callback))).toBe(
      "http://127.0.0.1:9876/auth/runner-token-callback"
    );
  });
});
