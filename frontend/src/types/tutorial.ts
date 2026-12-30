/**
 * Tutorial Framework Type Definitions
 *
 * Types for tutorials that guide a user through the app step by step, with
 * tooltips, spotlights and steps that wait for the user to act.
 *
 * Event-driven interactive tutorial system inspired by Node-RED and Appsmith.
 */

/**
 * Tutorial display modes
 * - overlay: The store's default mode; no component renders it today
 * - contextual: Embedded in-page tutorial with tooltips and spotlights
 * - hybrid: Combination of both modes, switching as needed
 */
export type TutorialMode = "overlay" | "contextual" | "hybrid";

// ============================================================================
// Event-Driven Step Progression Types
// ============================================================================

/**
 * Types of events that can trigger step advancement
 * - dom-event: Standard DOM events (click, input, change, focus, blur)
 * - dom-appear: Wait for DOM element to appear (MutationObserver)
 * - app-action: Custom application actions via notifyAction()
 * - route-change: Navigation to a specific route (web-specific)
 */
export type WaitEventType =
  | "dom-event"
  | "dom-appear"
  | "app-action"
  | "route-change";

/**
 * Behavior when a wait condition times out
 */
export type TimeoutBehavior = "show-hint" | "allow-skip";

/**
 * Shared state across tutorial steps for filter functions
 */
export interface TourState {
  stepIndex: number;
  tutorialId: string;
  data: Record<string, unknown>;
}

/**
 * Condition for waiting on an event before advancing to the next step
 */
export interface StepWaitCondition {
  /** Type of event to wait for */
  type: WaitEventType;

  /** DOM event name (for dom-event type) */
  event?: string;

  /** CSS selector for target element (for dom-event and dom-appear) */
  selector?: string;

  /** Action name to match (for app-action type) */
  actionName?: string;

  /** Route path to match (for route-change type) */
  route?: string;

  /** Optional filter function to conditionally match events */
  filter?: (eventData: unknown, tourState: TourState) => boolean;

  /** Timeout in milliseconds before triggering timeout behavior */
  timeout?: number;

  /** What to do when timeout occurs */
  onTimeout?: TimeoutBehavior;

  /** Hint message to show on timeout */
  hint?: string;

  /** Delay after event before advancing (for visual feedback) */
  advanceDelay?: number;
}

/**
 * Tooltip position relative to target element
 */
export type TooltipPosition = "top" | "bottom" | "left" | "right" | "center";

/**
 * Target element configuration for contextual tutorials
 * Defines which UI element to highlight and how to interact with it
 */
export interface TargetElement {
  /** CSS selector or data-tutorial-id attribute to find the element */
  selector: string;

  /** Position of the tooltip relative to the target */
  position: TooltipPosition;

  /** Whether user can interact with the highlighted element */
  allowInteraction: boolean;

  /** Optional scroll behavior when focusing element */
  scrollIntoView?: boolean;

  /** Optional delay before highlighting (milliseconds) */
  delay?: number;

  /** Optional custom offset from element (pixels) */
  offset?: { x: number; y: number };
}

/**
 * Validation configuration for interactive tutorial steps
 * Ensures users complete required actions before proceeding
 */
export interface StepValidation {
  /** Validation function (stored as string for serialization) */
  condition: string;

  /** Feedback messages for different outcomes */
  feedback: {
    /** Message shown when validation passes */
    success: string;

    /** Message shown when validation fails */
    failure: string;

    /** Optional hint to help user succeed */
    hint?: string;
  };

  /** Optional flag to allow skipping validation */
  optional?: boolean;
}

/**
 * Difficulty levels for tutorials
 */
export type DifficultyLevel = "beginner" | "intermediate" | "advanced";

/**
 * Individual step in a tutorial sequence
 *
 * Each step explains one part of a feature. It can point at a UI element,
 * wait for an event, and validate what the user did.
 *
 * No component renders `details`, `estimatedDuration`, `tips` or `resources`
 * yet. They hold authored text.
 */
export interface TutorialStep {
  /** Unique identifier for this step */
  id: string;

  /** Title of this step */
  title: string;

  /** Main content (supports markdown formatting) */
  content: string;

  /** Additional text for this step */
  details?: string;

  /** Optional estimated duration for this step in minutes */
  estimatedDuration?: number;

  /** Optional tips or best practices relevant to this step */
  tips?: string[];

  /** Optional links to external resources or documentation */
  resources?: {
    title: string;
    url: string;
    type?: "documentation" | "video" | "article" | "api-reference";
  }[];

  /** Optional target element for contextual tutorials */
  targetElement?: TargetElement;

  /** Optional validation for interactive steps */
  validation?: StepValidation;

  /** Optional action instruction string to display to user */
  action?: string;

  /** Optional wait condition for event-driven progression */
  wait?: StepWaitCondition;

  /** Whether user can interact with the target element during this step */
  interactive?: boolean;

  /** Optional prepare function to run before step is shown */
  prepare?: () => void | Promise<void>;

  /** Optional complete function to run after step is completed */
  complete?: () => void | Promise<void>;
}

/**
 * Focus pages where tutorials can be triggered
 * Web-specific pages for contextual tutorials
 */
export type TutorialFocusPage =
  | "dashboard"
  | "projects"
  | "project-editor"
  | "workflow-builder"
  | "state-machine"
  | "image-library"
  | "settings"
  | "help"
  | "connect-runner"
  | "admin";

/**
 * Complete tutorial definition
 *
 * A tutorial is a comprehensive guide that takes users through learning
 * a specific feature or workflow of Qontinui.
 */
export interface Tutorial {
  /** Unique identifier for the tutorial */
  id: string;

  /** Display title of the tutorial */
  title: string;

  /** Detailed description of what the tutorial teaches */
  description: string;

  /** Estimated time in minutes (numeric) */
  estimatedTime?: number;

  /** Overall difficulty level of the tutorial */
  difficulty: DifficultyLevel;

  /** Ordered array of tutorial steps */
  steps: TutorialStep[];

  /** Tutorial display mode */
  mode: TutorialMode;

  /** Focus page for contextual tutorials (typed version of targetPage) */
  focusPage?: TutorialFocusPage;

  /** Optional target page/route for contextual tutorials */
  targetPage?: string;

  /** Optional learning objectives for the entire tutorial */
  learningObjectives?: string[];

  /** Optional category. Nothing reads it yet. */
  category?: string;

  /** Optional tags. Nothing reads them yet. */
  tags?: string[];
}

/**
 * User progress for a single tutorial step
 *
 * Tracks completion status and metadata for individual steps within a tutorial.
 */
export interface StepProgress {
  /** ID of the tutorial step */
  stepId: string;

  /** Whether the step's main content has been viewed/completed */
  completed: boolean;

  /** Always false: the "Try It" exercises were removed */
  tryItCompleted: boolean;

  /** Timestamp when step was marked as completed (milliseconds since epoch) */
  timestamp: number;
}

/**
 * Overall user progress tracking for a complete tutorial
 *
 * Maintains state for a user's journey through a tutorial, including
 * which step they're on and their completion status.
 */
export interface TutorialProgress {
  /** ID of the tutorial being tracked */
  tutorialId: string;

  /** Current step index (0-based) */
  currentStepIndex: number;

  /** Array of progress records for each step */
  stepProgress: StepProgress[];

  /** Timestamp when user started the tutorial (milliseconds since epoch) */
  startedAt: number;

  /** Optional timestamp when user completed the tutorial (milliseconds since epoch) */
  completedAt?: number;

  /** Optional overall completion percentage (0-100) */
  completionPercentage?: number;

  /** Optional flag indicating if tutorial is active/in-progress */
  isActive?: boolean;
}

/**
 * Persisted tutorial state for localStorage
 * Compatible with runner's PersistedTutorialState for future unification
 */
export interface PersistedTutorialState {
  completedTutorials: string[];
  inProgressTutorials: string[];
  dontShowAgain: boolean;
  progressRecords: Record<string, TutorialProgress>;
}
