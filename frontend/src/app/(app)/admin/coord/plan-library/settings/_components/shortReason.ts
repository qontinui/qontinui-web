import { httpStatusOfError } from "@/components/console/readFailure";

/**
 * Why a read or write failed, without the address and raw body the client puts
 * in its message: "the server answered 502". A message that carries no status
 * is shown as it is — it is all that is known.
 */
export function shortReason(message: string): string {
  const status = httpStatusOfError(new Error(message));
  return status === null ? message : `the server answered ${status}`;
}
