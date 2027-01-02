/**
 * /admin/coord/overlord: what the overlord did with each session, whether
 * anything needs the operator, and how to tell it that it was wrong. Plan
 * `2027-01-01-overlord-activity-rules-and-training-in-web`, decisions D9 to D11.
 */

import { Suspense } from "react";
import { Activity } from "./_components/Activity";
import { OverlordPage } from "./_rules/_components/OverlordPage";

export default function OverlordActivityPage() {
  return (
    <OverlordPage page="activity">
      <Suspense fallback={null}>
        <Activity />
      </Suspense>
    </OverlordPage>
  );
}
