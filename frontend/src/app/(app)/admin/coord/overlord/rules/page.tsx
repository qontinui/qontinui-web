/**
 * /admin/coord/overlord/rules: the rules by which the overlord judges sessions,
 * writes to them and closes their tabs, and every way to change them. Plan
 * `2027-01-01-overlord-activity-rules-and-training-in-web`, decisions D2 to D8.
 */

import { Suspense } from "react";
import { OverlordPage } from "../_rules/_components/OverlordPage";
import { Rules } from "./_components/Rules";

export default function OverlordRulesPage() {
  return (
    <OverlordPage page="rules">
      <Suspense fallback={null}>
        <Rules />
      </Suspense>
    </OverlordPage>
  );
}
