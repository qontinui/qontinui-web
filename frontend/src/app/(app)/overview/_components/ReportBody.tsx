"use client";

/**
 * A report's narrative: rendered with its live blocks, and editable in place
 * by an editor the way a page's text is (drafts kept on this device, a guard
 * on leaving, both versions side by side on a conflict — all from
 * `EditableSection`). The save names the version the writer's copy was built
 * on, so somebody else's save in between is a conflict, never an overwrite.
 */

import { useEffect, useRef, useState } from "react";
import { useUIComponent } from "@qontinui/ui-bridge/react";
import { MarkdownView } from "@/components/overview/MarkdownView";
import {
  isWithheld,
  Served,
  servedText,
} from "@/components/overview/blocks/served";
import {
  EditableSection,
  type EditableText,
} from "@/components/overview/editing/EditableSection";
import { EditGate } from "@/components/overview/editing/permissions";
import { useFocusAfterRender } from "@/components/overview/editing/focus";
import type { SaveResult } from "@/components/overview/editing/useResource";
import { withheldBecause } from "@/components/overview/editing/violations";
import { withheldNarrative, type ReportRecord } from "../_lib/reports";

export type UpdateReport = (
  patch: Record<string, unknown>,
  baseVersion: number
) => Promise<SaveResult<ReportRecord>>;

function asText(report: ReportRecord): EditableText {
  const withheld = withheldNarrative(report).find((w) => w.slot === "body_md");
  return {
    withheld: withheld ? withheldBecause(withheld.reason) : null,
    text: report.body_md ?? "",
    version: report.version,
    updatedBy: report.updated_by,
    updatedAt: report.updated_at,
  };
}

function asEditableResult(
  result: SaveResult<ReportRecord>
): SaveResult<EditableText> {
  if (result.ok) return { ok: true, item: asText(result.item) };
  if ("conflict" in result)
    return { ok: false, conflict: asText(result.conflict) };
  return result;
}

/**
 * The narrative's save as an automated walk drives it. Registered only for an
 * editor (it sits inside `EditGate`), and declared `write`: it changes what
 * every reader sees.
 */
function NarrativeActions({
  report,
  update,
  uiBridgeId,
}: {
  report: ReportRecord;
  update: UpdateReport;
  uiBridgeId: string;
}) {
  const latest = useRef(report);
  useEffect(() => {
    latest.current = report;
  }, [report]);
  useUIComponent({
    id: `${uiBridgeId}.actions`,
    name: "Report narrative",
    description: "Saves the written text of this report",
    actions: [
      {
        id: "save-narrative",
        label: "Save the narrative",
        description: "Replace the report's text with params.text",
        effect: "write" as const,
        handler: async (params?: unknown) => {
          const text = (params as { text?: unknown } | undefined)?.text;
          if (typeof text !== "string") return false;
          const saved = await update({ body_md: text }, latest.current.version);
          return saved.ok;
        },
      },
    ],
  });
  return null;
}

export function ReportBody({
  report,
  canEdit,
  projectId,
  viewerId,
  update,
  uiBridgeId,
}: {
  report: ReportRecord;
  canEdit: boolean;
  projectId: string | null;
  viewerId: string | null;
  update: UpdateReport;
  uiBridgeId: string;
}) {
  const body = report.body_md ?? "";
  const [editing, setEditing] = useState(false);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const focusAfterRender = useFocusAfterRender();
  // A withheld text reads as a placeholder; an editor opened on it would save
  // the placeholder over the real words. A withheld title or summary blocks
  // the text too: the server checks the whole narrative on every save, and
  // refuses it while any part of it names a confidential term. An editor
  // already open stays open, though: a save conflict can bring back a copy
  // with a withheld part, and the writer's words must not vanish with it.
  const withheld = withheldNarrative(report);
  const blocked = withheld.find((w) => w.slot === "body_md") ?? withheld[0];
  return (
    <>
      {blocked ? (
        canEdit && (
          <p
            ref={noticeRef}
            tabIndex={-1}
            role="status"
            className="text-sm text-muted-foreground focus:outline-none"
            data-ui-bridge-id={`${uiBridgeId}.withheld`}
          >
            {`${
              editing
                ? "What you wrote is still in the editor, but it can't be saved here"
                : "The text of this report can't be edited here"
            }: ${blocked.words} is withheld from you, because ${withheldBecause(blocked.reason)}.`}
          </p>
        )
      ) : (
        <EditGate resource="reports">
          <NarrativeActions
            report={report}
            update={update}
            uiBridgeId={uiBridgeId}
          />
        </EditGate>
      )}
      <EditableSection
        projectId={projectId}
        resource="reports"
        recordId={report.id}
        viewerId={viewerId}
        record={asText(report)}
        canEdit={canEdit && (!blocked || editing)}
        onOpen={() => setEditing(true)}
        onDone={() => {
          setEditing(false);
          // Closing on a withheld copy leaves no Edit button to return focus
          // to: the notice saying why takes it. Without a notice, a no-op.
          focusAfterRender(noticeRef);
        }}
        label={servedText(report.title)}
        onSave={async (text, version) =>
          asEditableResult(await update({ body_md: text }, version))
        }
        uiBridgeId={`${uiBridgeId}.body`}
      >
        {isWithheld(body) ? (
          <p className="text-[15px]">
            <Served text={body} />
          </p>
        ) : body.trim() ? (
          <MarkdownView headingOffset={1}>{body}</MarkdownView>
        ) : (
          <p
            className="text-[15px] text-muted-foreground"
            data-ui-bridge-id={`${uiBridgeId}.body.empty`}
          >
            This report has no text yet.
          </p>
        )}
      </EditableSection>
    </>
  );
}
