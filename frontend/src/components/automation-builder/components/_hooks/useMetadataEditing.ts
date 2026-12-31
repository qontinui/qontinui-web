import { useState, useEffect, useCallback } from "react";
import type React from "react";
import { useDraft } from "@/hooks/automation/use-open-item";
import {
  getSuggestedMode,
  type BuilderMode,
  type LibraryItem,
} from "../../types";

export function useMetadataEditing(
  item: LibraryItem,
  onUpdate: (item: LibraryItem) => void
) {
  const [isEditing, setIsEditing] = useState(false);
  const {
    values: { name, description, category, viewMode },
    change,
    discard,
  } = useDraft(item.id, {
    name: item.name,
    description: item.description || "",
    category: item.category || "Main",
    viewMode: (item.metadata?.viewMode ||
      getSuggestedMode(item)) as BuilderMode,
  });

  useEffect(() => setIsEditing(false), [item.id]);

  const stopEditing = useCallback(() => {
    discard();
    setIsEditing(false);
  }, [discard]);

  const handleSave = useCallback(() => {
    if (!name.trim()) {
      return;
    }

    onUpdate({
      ...item,
      name: name.trim(),
      description: description.trim(),
      category,
      metadata: {
        ...item.metadata,
        viewMode,
        updated: new Date().toISOString(),
      },
    });

    stopEditing();
  }, [item, name, description, category, viewMode, onUpdate, stopEditing]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSave();
      } else if (e.key === "Escape") {
        e.preventDefault();
        stopEditing();
      }
    },
    [handleSave, stopEditing]
  );

  const startEditing = useCallback(() => setIsEditing(true), []);

  return {
    isEditing,
    tempName: name,
    setTempName: (next: string) => change({ name: next }),
    tempDescription: description,
    setTempDescription: (next: string) => change({ description: next }),
    tempCategory: category,
    setTempCategory: (next: string) => change({ category: next }),
    tempViewMode: viewMode,
    setTempViewMode: (next: BuilderMode) => change({ viewMode: next }),
    handleSave,
    handleCancel: stopEditing,
    handleKeyDown,
    startEditing,
  };
}
