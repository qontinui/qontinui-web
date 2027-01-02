import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { dossierHref } from "../../../dossiers/_lib/dossierDeepLink";
import { LINK } from "../../_shared/links";

/** What your comments are for. */
export function Intro() {
  return (
    <p className="text-xs text-muted-foreground">
      /next-move reads these comments before every decision. Nothing is trained
      into a model. Agents also keep notes of their own, which rank below:{" "}
      <Link
        href={dossierHref("overlord-tips")}
        className={LINK}
        data-testid="overlord-training-notes"
      >
        open them
      </Link>
      .{/* A member reads it at the top of the page. */}
      <CoordAdminOnly>
        {" "}
        “You” here means the administrators of this project.
      </CoordAdminOnly>
    </p>
  );
}
