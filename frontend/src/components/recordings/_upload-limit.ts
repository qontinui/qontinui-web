/**
 * The largest recording the page accepts, in MB of 1,000,000 bytes. Cloudflare
 * refuses a request over 100 MB, and the upload form adds a little around the
 * file. The upload route has no cap of its own.
 */
export const MAX_RECORDING_MB = 99;
