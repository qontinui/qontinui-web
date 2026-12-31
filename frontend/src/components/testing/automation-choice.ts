import type { AutomationSummary } from "@/services/automation-overview";
import type { TestRunFilters } from "@/services/testing-service";

type Automation = Pick<AutomationSummary, "workflow_id" | "workflow_name">;

/**
 * How an address and a list of choices name an automation: by its id, or by its
 * name where it has none. Null for the runs that name no automation.
 */
export const automationKey = ({ workflow_id, workflow_name }: Automation) =>
  workflow_id || workflow_name || null;

/** What the API is asked for to get the runs of an automation. */
export const runsOfAutomation = ({
  workflow_id,
  workflow_name,
}: Automation): Pick<
  TestRunFilters,
  "workflow_id" | "workflow_name" | "without_workflow_id"
> =>
  workflow_id
    ? { workflow_id }
    : { workflow_name: workflow_name ?? undefined, without_workflow_id: true };

export interface AutomationOption {
  key: string;
  /** Its name. Where another option has the same one, it says which it is. */
  text: string;
  automation: AutomationSummary;
}

/** The automations one can choose from: all but the runs that name none. */
export function automationOptions(
  automations: AutomationSummary[]
): AutomationOption[] {
  const named = automations.flatMap((automation) => {
    const key = automationKey(automation);
    return key === null
      ? []
      : [{ key, name: automation.workflow_name || key, automation }];
  });
  return named.map(({ key, name, automation }) => {
    const alike = named.filter((other) => other.name === name);
    const { workflow_id } = automation;
    const text =
      alike.length === 1
        ? name
        : !workflow_id
          ? `${name} (no id)`
          : alike.filter((other) => other.automation.workflow_id).length > 1
            ? `${name} (${workflow_id})`
            : name;
    return { key, text, automation };
  });
}
