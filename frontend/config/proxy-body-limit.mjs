/**
 * The largest request body the `/api/*` proxy forwards.
 *
 * Next.js copies the body of every request it proxies to the backend. It keeps
 * the first 10 MB unless `experimental.proxyClientMaxBodySize` says otherwise,
 * forwards only that part, and answers with whatever the backend made of it:
 * measured on a 16.5.3 production build, 12,000,000 bytes sent, 10,485,623
 * received, status 200. Taking a route out of the middleware's matcher does
 * not avoid it; the proxy step makes the copy too.
 *
 * `src/middleware.ts` answers 413 to a request body over this number: by its
 * Content-Length, or, for a chunked request (which declares none), by counting
 * the bytes of the copy. `next.config.mjs` therefore has Next.js keep
 * `PROXY_BODY_COPY_BYTES`, more than the limit, so that a cut copy still counts
 * as over it.
 *
 * 512 MB is the 500 MB the backend accepts for a video (`MAX_VIDEO_FILE_SIZE`),
 * plus room for the multipart framing. Behind Cloudflare a request over 100 MB
 * never gets here, which is why the recordings page stops at 99 MB. It is also the ceiling for routes the backend does not cap, such as dataset
 * import, and for design-refs blobs, which the backend takes up to 4 GB.
 *
 * The copy is held in memory, before anyone is authenticated, and the 413 does
 * not stop it: a self-hosted server needs its ingress to cap the body size of
 * the paths that take no large upload. Raise this only with the largest upload.
 */
export const PROXY_MAX_BODY_BYTES = 512 * 1024 * 1024;

/**
 * How much of a body Next.js keeps. It drops the whole chunk that crosses this
 * line, so the margin over the limit has to be larger than any one chunk.
 */
export const PROXY_BODY_COPY_BYTES = PROXY_MAX_BODY_BYTES + 1024 * 1024;
