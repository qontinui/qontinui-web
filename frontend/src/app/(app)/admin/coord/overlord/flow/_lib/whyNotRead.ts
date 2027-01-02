/** Why something could not be read, in one sentence and without a code. */

import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { fieldsOf } from "../../_lib/recordFields";
import { readFailure } from "../../_shared/readFailure";

const MEANS = new Map<unknown, string>([
  // What coord answers.
  ["db_unavailable", "Coord's database did not answer."],
  [
    "schema_migration_pending",
    "Coord's database is not ready for these records yet.",
  ],
  ["pass_not_found", "Coord does not hold this round any more."],
  // What this page's server answers in its place.
  ["coord_unreachable", "Coord could not be reached."],
  ["coord_timeout", "Coord did not answer in time."],
  ["coord_upstream_error", "Coord refused the sign-in of this page's server."],
  ["coord_sign_in_failed", "This page's server could not sign in to coord."],
  ["coord_integration_disabled", "This page's server has no access to coord."],
]);

/** What an answer is that came, but is not what this page knows. */
export const UNKNOWN_FORM = "The answer has an unknown form.";

/** The name of the failure, plain or wrapped by the server. */
function codeOf(err: unknown): unknown {
  try {
    const body = fieldsOf(JSON.parse(httpBodyOf(err) ?? ""));
    return (
      fieldsOf(body.refusal).discriminator ??
      fieldsOf(body.detail).error ??
      body.error
    );
  } catch {
    return null;
  }
}

export function whyNotRead(err: unknown): string {
  const status = httpStatusOf(err);
  if (status === null) return readFailure(err).error;
  return MEANS.get(codeOf(err)) ?? `The server answered with error ${status}.`;
}
