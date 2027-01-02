/**
 * /admin/coord/overlord/training: what the operator said about the overlord's
 * decisions, what runs make of each comment, and how to add, correct or delete
 * one. Plan `2027-01-01-overlord-activity-rules-and-training-in-web`, decisions
 * D6, D11 and D13.
 */

import { Suspense } from "react";
import { OverlordPage } from "../_rules/_components/OverlordPage";
import { Training } from "./_components/Training";

export default function OverlordTrainingPage() {
  return (
    <OverlordPage page="training">
      <Suspense fallback={null}>
        <Training />
      </Suspense>
    </OverlordPage>
  );
}
