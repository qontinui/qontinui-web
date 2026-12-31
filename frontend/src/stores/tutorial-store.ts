/**
 * Tutorial Store
 *
 * Manages interactive tutorial state and progress through tutorial steps.
 * Supports both overlay and contextual tutorial modes.
 * Persists to localStorage to track completion across sessions.
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Tutorial, TutorialStep, TutorialMode } from "@/types/tutorial";
import { evaluateTutorialCondition } from "@/lib/safe-eval";

// ============================================================================
// Types
// ============================================================================

/**
 * Re-export types from tutorial.ts for convenience
 */
export type { Tutorial, TutorialStep, TutorialMode };

export interface TutorialState {
  // ========================================================================
  // Core Tutorial State (Overlay Mode)
  // ========================================================================

  /** Currently active tutorial */
  currentTutorial: Tutorial | null;
  /** Current step index (0-indexed) */
  currentStepIndex: number;
  /** Whether the tutorial dialog is open */
  isOpen: boolean;
  /** Tutorial history - which tutorials have been completed */
  completedTutorials: string[];
  /** User preference to not show tutorials again */
  dontShowTutorialsAgain: boolean;
  /** Tutorials in progress (user started but didn't complete) */
  inProgressTutorials: string[];

  // ========================================================================
  // Contextual Tutorial State
  // ========================================================================

  /** Current tutorial display mode */
  currentMode: TutorialMode | null;
  /** Reference to currently highlighted element (not persisted) */
  targetElement: HTMLElement | null;
}

export interface TutorialActions {
  // ========================================================================
  // Core Tutorial Actions (Overlay Mode)
  // ========================================================================

  /**
   * Open a tutorial dialog
   */
  openTutorial: (tutorial: Tutorial, mode?: TutorialMode) => void;

  /**
   * Close the tutorial dialog
   */
  closeTutorial: () => void;

  /**
   * Move to the next step (with optional validation)
   */
  nextStep: () => Promise<void>;

  /**
   * Move to the previous step
   */
  previousStep: () => void;

  /**
   * Jump to a specific step
   */
  goToStep: (stepIndex: number) => void;

  /**
   * Complete the current tutorial
   */
  completeTutorial: () => void;

  /**
   * Skip the current tutorial
   */
  skipTutorial: () => void;

  /**
   * Mark a tutorial as in progress
   */
  markInProgress: (tutorialId: string) => void;

  /**
   * Mark a tutorial as completed (without running through it)
   */
  markTutorialCompleted: (tutorialId: string) => void;

  /**
   * Get the current step
   */
  getCurrentStep: () => TutorialStep | null;

  /**
   * Check if on the last step
   */
  isLastStep: () => boolean;

  /**
   * Check if on the first step
   */
  isFirstStep: () => boolean;

  /**
   * Get completion percentage
   */
  getCompletionPercentage: () => number;

  /**
   * Check if a tutorial has been completed
   */
  isTutorialCompleted: (tutorialId: string) => boolean;

  /**
   * Set preference to not show tutorials
   */
  setDontShowTutorials: (value: boolean) => void;

  /**
   * Reset all tutorial state
   */
  resetTutorials: () => void;

  // ========================================================================
  // Contextual Tutorial Actions
  // ========================================================================

  /**
   * Set the target element for highlighting
   */
  setTargetElement: (element: HTMLElement | null) => void;

  /**
   * Highlight an element by selector
   */
  highlightElement: (selector: string) => boolean;

  /**
   * Clear the current highlight
   */
  clearHighlight: () => void;

  // ========================================================================
  // Validation Methods
  // ========================================================================

  /**
   * Validate the current step
   */
  validateStep: (stepId: string) => Promise<boolean>;
}

export type TutorialStore = TutorialState & TutorialActions;

// ============================================================================
// Initial State
// ============================================================================

const initialState: TutorialState = {
  // Core state
  currentTutorial: null,
  currentStepIndex: 0,
  isOpen: false,
  completedTutorials: [],
  dontShowTutorialsAgain: false,
  inProgressTutorials: [],

  // Contextual tutorial state
  currentMode: null,
  targetElement: null,
};

// ============================================================================
// Store
// ============================================================================

export const useTutorialStore = create<TutorialStore>()(
  persist(
    (set, get) => ({
      ...initialState,

      // ========================================================================
      // Dialog Management
      // ========================================================================

      openTutorial: (tutorial: Tutorial, mode?: TutorialMode) => {
        // Determine mode: use provided mode, or tutorial's default mode, or 'overlay'
        const tutorialMode = mode || tutorial.mode || "overlay";

        set({
          currentTutorial: tutorial,
          currentStepIndex: 0,
          isOpen: true,
          currentMode: tutorialMode,
        });
        get().markInProgress(tutorial.id);

        // If contextual mode, try to highlight the first step's target element
        if (tutorialMode === "contextual" || tutorialMode === "hybrid") {
          const firstStep = tutorial.steps[0];
          if (firstStep?.targetElement?.selector) {
            get().highlightElement(firstStep.targetElement.selector);
          }
        }
      },

      closeTutorial: () => {
        // Clean up highlighted elements
        get().clearHighlight();

        set({
          isOpen: false,
          currentMode: null,
          targetElement: null,
        });
      },

      // ========================================================================
      // Navigation
      // ========================================================================

      nextStep: async () => {
        const { currentTutorial, currentStepIndex, isOpen } = get();
        if (!currentTutorial) return;

        const currentStep = currentTutorial.steps[currentStepIndex];

        // Check if validation is required for this step
        if (currentStep?.validation && !currentStep.validation.optional) {
          const isValid = await get().validateStep(currentStep.id);
          if (!isValid) {
            // Validation failed, don't advance
            return;
          }

          // The user may have navigated, closed or switched tutorials while the
          // condition was pending; its answer is then about a step they have left.
          const latest = get();
          if (
            latest.currentTutorial !== currentTutorial ||
            latest.currentStepIndex !== currentStepIndex ||
            latest.isOpen !== isOpen
          ) {
            return;
          }
        }

        const { currentMode } = get();

        // Clear current highlight before moving to next step
        get().clearHighlight();

        const maxSteps = currentTutorial.steps.length;
        if (currentStepIndex < maxSteps - 1) {
          const nextStepIndex = currentStepIndex + 1;
          set({ currentStepIndex: nextStepIndex });

          // If contextual mode, highlight the next step's target element
          if (currentMode === "contextual" || currentMode === "hybrid") {
            const nextStep = currentTutorial.steps[nextStepIndex];
            if (nextStep?.targetElement?.selector) {
              get().highlightElement(nextStep.targetElement.selector);
            }
          }
        } else {
          // Auto-complete when reaching the end
          get().completeTutorial();
        }
      },

      previousStep: () => {
        const { currentStepIndex, currentTutorial, currentMode } = get();
        if (currentStepIndex > 0) {
          // Clear current highlight
          get().clearHighlight();

          const prevStepIndex = currentStepIndex - 1;
          set({ currentStepIndex: prevStepIndex });

          // If contextual mode, highlight the previous step's target element
          if (
            currentTutorial &&
            (currentMode === "contextual" || currentMode === "hybrid")
          ) {
            const prevStep = currentTutorial.steps[prevStepIndex];
            if (prevStep?.targetElement?.selector) {
              get().highlightElement(prevStep.targetElement.selector);
            }
          }
        }
      },

      goToStep: (stepIndex: number) => {
        const { currentTutorial, currentMode } = get();
        if (!currentTutorial) return;

        // Clear current highlight
        get().clearHighlight();

        const clampedIndex = Math.max(
          0,
          Math.min(stepIndex, currentTutorial.steps.length - 1)
        );
        set({ currentStepIndex: clampedIndex });

        // If contextual mode, highlight the target step's element
        if (currentMode === "contextual" || currentMode === "hybrid") {
          const targetStep = currentTutorial.steps[clampedIndex];
          if (targetStep?.targetElement?.selector) {
            get().highlightElement(targetStep.targetElement.selector);
          }
        }
      },

      // ========================================================================
      // Completion & Progress
      // ========================================================================

      completeTutorial: () => {
        const { currentTutorial, completedTutorials, inProgressTutorials } =
          get();
        if (!currentTutorial) return;

        // Clean up highlights
        get().clearHighlight();

        const updated = new Set(completedTutorials);
        updated.add(currentTutorial.id);

        const inProgress = new Set(inProgressTutorials);
        inProgress.delete(currentTutorial.id);

        set({
          completedTutorials: Array.from(updated),
          inProgressTutorials: Array.from(inProgress),
          isOpen: false,
          currentTutorial: null,
          currentStepIndex: 0,
          currentMode: null,
          targetElement: null,
        });
      },

      skipTutorial: () => {
        const { currentTutorial, inProgressTutorials } = get();
        if (!currentTutorial) return;

        // Clean up highlights
        get().clearHighlight();

        const inProgress = new Set(inProgressTutorials);
        inProgress.delete(currentTutorial.id);

        set({
          inProgressTutorials: Array.from(inProgress),
          isOpen: false,
          currentTutorial: null,
          currentStepIndex: 0,
          currentMode: null,
          targetElement: null,
        });
      },

      markInProgress: (tutorialId: string) => {
        const { inProgressTutorials } = get();
        if (!inProgressTutorials.includes(tutorialId)) {
          set({
            inProgressTutorials: [...inProgressTutorials, tutorialId],
          });
        }
      },

      markTutorialCompleted: (tutorialId: string) => {
        const { completedTutorials, inProgressTutorials } = get();
        if (!completedTutorials.includes(tutorialId)) {
          const updated = new Set(completedTutorials);
          updated.add(tutorialId);

          const inProgress = new Set(inProgressTutorials);
          inProgress.delete(tutorialId);

          set({
            completedTutorials: Array.from(updated),
            inProgressTutorials: Array.from(inProgress),
          });
        }
      },

      // ========================================================================
      // State Queries
      // ========================================================================

      getCurrentStep: (): TutorialStep | null => {
        const { currentTutorial, currentStepIndex } = get();
        if (!currentTutorial) return null;
        return currentTutorial.steps[currentStepIndex] ?? null;
      },

      isLastStep: (): boolean => {
        const { currentTutorial, currentStepIndex } = get();
        if (!currentTutorial) return false;
        return currentStepIndex === currentTutorial.steps.length - 1;
      },

      isFirstStep: (): boolean => {
        return get().currentStepIndex === 0;
      },

      getCompletionPercentage: (): number => {
        const { currentTutorial, currentStepIndex } = get();
        if (!currentTutorial || currentTutorial.steps.length === 0) return 0;
        return Math.round(
          ((currentStepIndex + 1) / currentTutorial.steps.length) * 100
        );
      },

      isTutorialCompleted: (tutorialId: string): boolean => {
        return get().completedTutorials.includes(tutorialId);
      },

      // ========================================================================
      // Preferences
      // ========================================================================

      setDontShowTutorials: (value: boolean) => {
        set({ dontShowTutorialsAgain: value });
      },

      // ========================================================================
      // Reset
      // ========================================================================

      resetTutorials: () => {
        get().clearHighlight();
        set(initialState);
      },

      // ========================================================================
      // Contextual Tutorial Actions
      // ========================================================================

      setTargetElement: (element: HTMLElement | null) => {
        set({ targetElement: element });
      },

      highlightElement: (selector: string): boolean => {
        try {
          const element = document.querySelector<HTMLElement>(selector);
          if (element) {
            get().setTargetElement(element);

            // Scroll element into view if needed
            const currentStep = get().getCurrentStep();
            if (currentStep?.targetElement?.scrollIntoView !== false) {
              element.scrollIntoView({
                behavior: "smooth",
                block: "center",
                inline: "center",
              });
            }

            return true;
          }
          return false;
        } catch (error) {
          console.error("Failed to highlight element:", error);
          return false;
        }
      },

      clearHighlight: () => {
        set({ targetElement: null });
      },

      // ========================================================================
      // Validation Methods
      // ========================================================================

      validateStep: async (stepId: string): Promise<boolean> => {
        const currentStep = get().getCurrentStep();
        if (!currentStep || currentStep.id !== stepId) {
          return false;
        }

        const validation = currentStep.validation;
        if (!validation) {
          // No validation required
          return true;
        }

        try {
          // Evaluate condition by registered name instead of executing arbitrary code
          return await evaluateTutorialCondition(validation.condition);
        } catch (error) {
          console.error("Validation error:", error);
          return false;
        }
      },
    }),
    {
      name: "qontinui-tutorial-state",
      // Do not bump without adding a `migrate`: persist discards state whose
      // version differs, which would lose users' completed tutorials.
      version: 2,
      partialize: (state) => ({
        completedTutorials: state.completedTutorials,
        dontShowTutorialsAgain: state.dontShowTutorialsAgain,
        inProgressTutorials: state.inProgressTutorials,
        // targetElement is not persisted: it is transient UI state that should
        // not survive page reloads
      }),
    }
  )
);
