/**
 * Tutorial System - Main Export File
 *
 * This file provides convenient access to all tutorial components and utilities.
 * Import from here instead of individual component files.
 */

// Main Components
export { TutorialDialog } from "./tutorial-dialog";
export { TutorialSidebar } from "./tutorial-sidebar";
export { StepRenderer } from "./step-renderer";
export {
  AnnotatedImage,
  type Annotation,
  type AnnotatedImageProps,
  type AnnotationType,
  type AnnotationColor,
  type ArrowDirection,
} from "./annotated-image";
export { TryItButton, type TryItButtonProps } from "./try-it-button";

// Contextual Tutorial Components (Enhanced)
export {
  ContextualTutorial,
  ContextualTutorialEnhanced,
  SpotlightOverlay,
  TutorialTooltip,
  CenteredTooltip,
  TutorialPanel,
  ValidationFeedback,
  ProgressIndicator,
  type ContextualTutorialProps,
  type ContextualTutorialEnhancedProps,
  type SpotlightOverlayProps,
  type TutorialTooltipProps,
  type CenteredTooltipProps,
  type TutorialPanelProps,
  type ValidationFeedbackProps,
  type ValidationStatus,
  type ProgressIndicatorProps,
} from "./contextual";

// Tutorial Cards and Menus
export { TutorialCard, type TutorialCardProps } from "./TutorialCard";
export {
  PageTutorialMenu,
  type PageTutorialMenuProps,
} from "./PageTutorialMenu";

// Tutorial Data Registry
export {
  tutorials,
  getTutorialById,
  getTutorialsByCategory,
  getTutorialsByDifficulty,
  getTutorialsByFocusPage,
  getTutorialsByTag,
  getAllCategories,
  getAllTags,
  getFirstTimeTutorial,
  getFeaturedTutorials,
  getRecommendedNextTutorial,
  searchTutorials,
  getTutorialStats,
} from "./data";

// Types (re-exported for convenience)
export type {
  Tutorial,
  TutorialStep,
  TutorialProgress,
  StepProgress,
  TryItConfig,
  TutorialMode,
  TutorialFocusPage,
  StepWaitCondition,
  WaitEventType,
  TourState,
  ValidationFeedback as ValidationFeedbackType,
  PersistedTutorialState,
} from "@/types/tutorial";

// Store hook (for external use)
export { useTutorialStore } from "@/stores/tutorial-store";

/**
 * Quick Start Example:
 *
 * ```tsx
 * import {
 *   TutorialDialog,
 *   getTutorialById,
 *   useTutorialStore,
 * } from '@/components/tutorial';
 *
 * function MyComponent() {
 *   const openTutorial = useTutorialStore((s) => s.openTutorial);
 *   const tutorial = getTutorialById('getting-started-web');
 *
 *   return (
 *     <>
 *       <button
 *         disabled={!tutorial}
 *         onClick={() => tutorial && openTutorial(tutorial, 'overlay')}
 *       >
 *         Start Tutorial
 *       </button>
 *       <TutorialDialog />
 *     </>
 *   );
 * }
 * ```
 *
 * `TutorialDialog` is the 'overlay' mode's full-screen modal, so the example
 * opens the tutorial in that mode. Without the second argument,
 * `openTutorial` uses the tutorial's own `mode` ('contextual' for this one).
 */
