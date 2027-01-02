import { redirect } from "next/navigation";
import { ACTIVITY_PAGE, decisionHref } from "../_shared/links";

/**
 * /admin/coord/overlord/label: the form that judged a decision by its id. "Right"
 * and "Wrong" on the Activity page took its place, so an old link opens the
 * decision there.
 */
export default async function OverlordLabelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { intervention_id: decision } = await searchParams;
  redirect(
    typeof decision === "string" && decision !== ""
      ? decisionHref(decision)
      : ACTIVITY_PAGE
  );
}
