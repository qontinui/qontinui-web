/**
 * Tutorial Data Registry
 *
 * Holds every registered tutorial and looks one up by its ID.
 */

import type { Tutorial } from "@/types/tutorial";
import { testTutorial, eventDrivenTestTutorial } from "./test-tutorial";
import { gettingStartedTutorial, quickTourTutorial } from "./getting-started";
import { onboardingTourTutorial } from "./onboarding-tour";
import { deferredFeedbackTutorial } from "./deferred-feedback";
import { recordingStateMachineTutorial } from "./recording-state-machine";

// ============================================================================
// Tutorial Registry
// ============================================================================

/**
 * All registered tutorials
 * Add new tutorials to this array
 */
const tutorials: Tutorial[] = [
  // Real tutorials
  gettingStartedTutorial,
  quickTourTutorial,
  onboardingTourTutorial,
  deferredFeedbackTutorial,
  recordingStateMachineTutorial,

  // Test tutorials (can be removed in production)
  testTutorial,
  eventDrivenTestTutorial,

  // Legacy example tutorial
  {
    id: "getting-started",
    title: "Getting Started with Qontinui",
    description:
      "Learn the basics of creating and managing automation projects in Qontinui.",
    estimatedTime: 5,
    difficulty: "beginner",
    mode: "contextual",
    focusPage: "projects",
    category: "Getting Started",
    tags: ["basics", "projects", "introduction"],
    learningObjectives: [
      "Create a new automation project",
      "Understand the project structure",
      "Navigate the interface",
    ],
    steps: [
      {
        id: "welcome",
        title: "Welcome to Qontinui",
        content:
          "Qontinui is a visual automation platform that lets you create powerful automation workflows using a state machine approach.",
        action: "Click anywhere to continue",
      },
      {
        id: "create-project",
        title: "Create Your First Project",
        content:
          "Projects contain your automation workflows. Click the 'New Project' button to get started.",
        targetElement: {
          selector: "[data-tutorial-id='new-project-btn']",
          position: "bottom",
          allowInteraction: true,
        },
        wait: {
          type: "dom-event",
          event: "click",
          selector: "[data-tutorial-id='new-project-btn']",
          timeout: 30000,
          onTimeout: "show-hint",
          hint: "Click the 'New Project' button to continue",
        },
      },
      {
        id: "project-created",
        title: "Project Created!",
        content:
          "Great job! You've created your first project. You can now start building your automation workflow.",
        action: "Click 'Finish' to complete this tutorial",
      },
    ],
  },
];

// ============================================================================
// Lookup
// ============================================================================

/**
 * Get a tutorial by its ID
 */
export function getTutorialById(id: string): Tutorial | undefined {
  return tutorials.find((t) => t.id === id);
}
