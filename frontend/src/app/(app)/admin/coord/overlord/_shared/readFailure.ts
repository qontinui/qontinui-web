import { operationsErrorMessage } from "@/lib/api/operations/base";
import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
} from "@/services/http-client";

export const NO_CONNECTION = "No connection to the server.";

/** Why something could not be read, in words for a person. */
export interface ReadFailure {
  error: string;
  /** The browser's or the client's own words, where `error` says what they mean. */
  technical: string | null;
}

const MEANS = new Map([
  [NO_CONNECTION_MESSAGE, NO_CONNECTION],
  [REQUEST_TIMEOUT_MESSAGE, "The server did not answer in time."],
]);

export function readFailure(err: unknown): ReadFailure {
  const said = operationsErrorMessage(err);
  // Every browser has its own words for a request that reached nobody.
  const error = err instanceof TypeError ? NO_CONNECTION : MEANS.get(said);
  return error ? { error, technical: said } : { error: said, technical: null };
}
