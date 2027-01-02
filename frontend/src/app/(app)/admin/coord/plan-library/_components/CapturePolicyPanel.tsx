"use client";

import { Archive } from "lucide-react";
import { usePlanCapturePolicy } from "../_hooks/usePlanCapturePolicy";
import {
  PolicyChoicePanel,
  type PolicyChoice,
} from "../settings/_components/PolicyChoicePanel";
import type { PlanCaptureLevel } from "../types";

/**
 * What the runner does with the level, which the words below must match:
 *
 * - it re-reads the level every 45 s (`fleet_policy_poller.rs`);
 * - at anything but `record` the copy of plan files to the library is held
 *   until the level opens again, and an agent's own save is refused — in
 *   running sessions too (`plan_library.rs`, `PLAN_LIBRARY_DIAL_OFF`);
 * - only the instruction to save is fixed when a session starts.
 */
const CHOICES: readonly PolicyChoice<PlanCaptureLevel>[] = [
  {
    level: "record",
    label: "On",
    effect:
      "Agents are told to save what they write, and each computer copies its plan files to the library.",
  },
  {
    level: "off",
    label: "Off",
    effect:
      "Nothing new is saved, by sessions already running either. New plans stop appearing on Plans. What is already saved stays.",
    confirm: {
      title: "Stop saving plans, reports and prompts?",
      points: [
        "Connected computers of this project stop within about a minute, sessions already running included. One that cannot reach the server goes on until it can.",
        "New plans stop appearing on Plans. What is already saved stays.",
        "You can switch it on again. Plan files are then copied, but reports and prompts agents could not save in between may be missing for good.",
      ],
      action: "Turn off",
    },
  },
];

/** The `plan_capture` setting: whether new work is saved to the library. */
export function CapturePolicyPanel({
  projectId,
}: {
  /** The project named above this card. Every read and write is sent in it. */
  projectId: string | null;
}) {
  const dial = usePlanCapturePolicy({
    resolvePin: () => (projectId ? { tenant: projectId } : undefined),
  });
  return (
    <PolicyChoicePanel
      testId="plan-capture"
      icon={Archive}
      title="Save plans, reports and prompts"
      purpose="Plans, the Artifact library and plan difficulty ratings are made from what is saved."
      choices={CHOICES}
      defaultLevel="record"
      afterChange="A change reaches connected computers within about a minute. After switching on, only sessions started from then on are told to save."
      dial={dial}
    />
  );
}
