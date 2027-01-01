"use client";

import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { UnifiedProcessLibrary } from "@/components/unified-process-library";
import { ActionProperties } from "@/components/action-properties";
import { BuilderModeSelector } from "./components/BuilderModeSelector";
import { ItemMetadataPanel } from "./components/ItemMetadataPanel";
import { EditorToolbar } from "./components/EditorToolbar";
import { EditorContent } from "./components/EditorContent";
import { BuilderDialogs } from "./components/BuilderDialogs";
import { useBuilderState } from "./hooks/useBuilderState";

const PANELS = [
  { id: "library", label: "Library" },
  { id: "steps", label: "Steps" },
  { id: "properties", label: "Properties" },
] as const;

type PanelId = (typeof PANELS)[number]["id"];

function AutomationBuilderContent() {
  const builder = useBuilderState();
  // Below `lg` there is room for one panel; from `lg` on all three are shown.
  const [panel, setPanel] = useState<PanelId>("library");
  // Opening a workflow, or the other editor for it, shows it. Set while
  // rendering and not in an effect: a graph that mounts in a hidden panel has
  // no size to fit itself to.
  const opened = builder.selectedItem
    ? `${builder.mode}:${builder.selectedItem.id}`
    : null;
  const [shown, setShown] = useState<string | null>(null);
  if (opened !== shown) {
    setShown(opened);
    if (opened) setPanel("steps");
  }

  return (
    <div
      className="flex flex-col h-[calc(100vh-4rem)] overflow-hidden"
      data-tutorial-id="automation-builder-container"
    >
      <div
        role="group"
        aria-label="Panel to show"
        className="flex gap-1 border-b border-border-subtle p-2 lg:hidden"
      >
        {PANELS.map(({ id, label }) => (
          <Button
            key={id}
            size="sm"
            variant={panel === id ? "secondary" : "ghost"}
            aria-pressed={panel === id}
            onClick={() => setPanel(id)}
            className="flex-1"
          >
            {label}
          </Button>
        ))}
      </div>

      {/* Main content area */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Panel - Library */}
        <div
          className={cn(
            "w-full lg:w-64 xl:w-72 2xl:w-80 flex-shrink-0 lg:border-r border-border-subtle bg-surface-raised/50 overflow-hidden flex-col lg:flex",
            panel === "library" ? "flex" : "hidden"
          )}
          data-tutorial-id="action-library"
        >
          {/* Mode Selector */}
          <div
            className="p-4 border-b border-border-subtle"
            data-tutorial-id="mode-selector"
          >
            <BuilderModeSelector
              mode={builder.mode}
              onModeChange={builder.setMode}
            />
          </div>

          {/* Library */}
          <div className="flex-1 p-4 overflow-y-auto">
            <UnifiedProcessLibrary
              selectedItem={builder.selectedItem}
              onSelectItem={(item) => {
                builder.handleSelectItem(item);
                setPanel("steps");
              }}
              onDeleteItem={builder.handleDeleteItem}
              onDeleteItems={builder.handleDeleteItems}
              onUpdateWorkflow={builder.handleUpdateWorkflow}
              onCreateSequential={builder.handleCreateSequential}
              onCreateGraph={builder.handleCreateGraph}
              onConvertItem={builder.openConversion}
            />
          </div>
        </div>

        {/* Center Panel - Editor (constrained width for action timeline) */}
        <div
          className={cn(
            "flex-1 min-w-0 lg:max-w-2xl flex-col overflow-hidden lg:flex",
            panel === "steps" ? "flex" : "hidden"
          )}
          data-tutorial-id="workflow-editor"
        >
          {/* Toolbar */}
          <EditorToolbar
            item={builder.selectedItem}
            mode={builder.mode}
            onDelete={() =>
              builder.selectedItem &&
              builder.handleDeleteItem(builder.selectedItem)
            }
            onDuplicate={builder.handleDuplicateItem}
            onConvert={() =>
              builder.selectedItem &&
              builder.openConversion(builder.selectedItem)
            }
            onRun={builder.handleRun}
            runRefusal={builder.runRefusal}
            onShare={builder.handleShare}
            onExport={builder.handleExport}
            onImport={builder.handleImport}
            onVerifyProject={builder.handleVerifyProject}
            onExportProject={builder.handleExportProject}
          />

          {/* Editor Content */}
          <div className="flex-1 overflow-y-auto">
            <EditorContent
              mode={builder.mode}
              selectedItem={builder.selectedItem}
              selectedAction={builder.selectedAction}
              onSelectAction={builder.handleSelectAction}
              onUpdateActions={builder.handleUpdateActions}
              onUpdateWorkflow={builder.handleUpdateWorkflow}
              onAddNode={builder.handleAddNode}
              onCreateSequential={() => builder.handleCreateSequential()}
              onCreateGraph={() => builder.handleCreateGraph()}
            />
          </div>
        </div>

        {/* Right Panel - Properties */}
        <div
          className={cn(
            "flex-1 min-w-0 lg:min-w-[20rem] lg:border-l border-border-subtle bg-surface-raised/50 p-4 overflow-y-auto lg:block",
            panel === "properties" ? "block" : "hidden"
          )}
          data-tutorial-id="properties-panel"
        >
          {builder.selectedItem && !builder.selectedAction ? (
            <ItemMetadataPanel
              item={builder.selectedItem}
              onUpdate={builder.handleUpdateItem}
              currentPermission={builder.myPermission}
              collaboratorCount={builder.collaboratorCount}
              onOpenShare={builder.handleShare}
              states={builder.states}
            />
          ) : (
            <ActionProperties
              action={
                builder.selectedAction as import("@/components/action-properties/types").Action
              }
              onUpdateAction={
                builder.handleUpdateAction as (
                  action: import("@/components/action-properties/types").Action
                ) => void
              }
              workflow={builder.selectedItem}
            />
          )}
        </div>
      </div>

      {/* Dialogs */}
      <BuilderDialogs
        selectedItem={builder.selectedItem}
        shareDialogOpen={builder.shareDialogOpen}
        onShareDialogChange={builder.setShareDialogOpen}
        collaborators={builder.collaborators}
        collaboratorCount={builder.collaboratorCount}
        organizations={builder.organizations}
        onAddUser={builder.addUser}
        onAddOrganization={builder.addOrganization}
        onChangePermission={builder.changePermission}
        onRevoke={builder.revokeAccess}
        onGenerateLink={builder.generateShareLink}
        exportDialogOpen={builder.exportDialogOpen}
        onExportDialogClose={() => builder.setExportDialogOpen(false)}
        importDialogOpen={builder.importDialogOpen}
        onImportWorkflow={builder.handleImportWorkflow}
        onImportDialogClose={() => builder.setImportDialogOpen(false)}
        projectExportDialogOpen={builder.projectExportDialogOpen}
        onProjectExportDialogChange={builder.setProjectExportDialogOpen}
        validationDialogOpen={builder.validationDialogOpen}
        onValidationDialogChange={builder.setValidationDialogOpen}
        validationResults={builder.validationResults}
        onNavigateToWorkflow={builder.handleNavigateToWorkflow}
        ConversionDialog={builder.ConversionDialog}
      />
    </div>
  );
}

export function AutomationBuilder() {
  return (
    <Suspense fallback={null}>
      <AutomationBuilderContent />
    </Suspense>
  );
}
