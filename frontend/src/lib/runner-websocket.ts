/** The events of an automation session, as a runner reports them. */

/**
 * UI Bridge command received via WebSocket
 */
export interface UIBridgeCommandEvent {
  type: "ui_bridge_command";
  command_id: string;
  action: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface CommandResponseEvent {
  command: string;
  result: {
    success: boolean;
    extraction_id?: string;
    error?: string;
    [key: string]: unknown;
  };
  timestamp: string;
}

export interface SessionStartEvent {
  session_id: string;
  project_id: string;
  runner_version?: string;
  runner_os?: string;
  runner_hostname?: string;
  timestamp: string;
}

export interface ScreenshotEvent {
  screenshot_id: string;
  session_id: string;
  name: string;
  presigned_url: string;
  width: number;
  height: number;
  automation_metadata?: {
    state_name?: string;
    action_type?: string;
    mouse_position?: { x: number; y: number };
    click_location?: { x: number; y: number };
    drag_locations?: Array<{ x: number; y: number }>;
    keyboard_events?: Array<{ key: string; timestamp: string }>;
    detected_elements?: Array<{
      label: string;
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    recognition_results?: Array<{
      pattern_id: string;
      confidence: number;
      location: { x: number; y: number };
    }>;
    error?: string;
    execution_time_ms?: number;
  };
  timestamp: string;
}

export interface LogEvent {
  log_id: string;
  session_id: string;
  level: "debug" | "info" | "warning" | "error" | "critical";
  message: string;
  log_data?: Record<string, unknown>;
  sequence_number: number;
  timestamp: string;
}

export interface SessionEndEvent {
  session_id: string;
  status: "completed" | "failed" | "disconnected";
  error_message?: string;
  timestamp: string;
}

// Web extraction events
export interface ExtractionStartedEvent {
  extraction_id: string;
  config: {
    urls: string[];
    viewports: [number, number][];
  };
  // New architecture fields
  mode?: "static_only" | "black_box" | "white_box";
  framework?: string;
  app_id?: string;
  app_name?: string;
  timestamp: string;
}

export interface ExtractionProgressEvent {
  extraction_id: string;
  current_url: string;
  pages_visited: number;
  states_found: number;
  elements_found: number;
  // New architecture fields
  phase?: "static_analysis" | "runtime_extraction" | "correlation";
  phase_progress?: number; // 0-100
  timestamp: string;
}

export interface ExtractionStateDetectedEvent {
  extraction_id: string;
  state: {
    id: string;
    name: string;
    state_type: string;
    bbox: { x: number; y: number; width: number; height: number };
    screenshot_id: string;
    element_ids: string[];
    // New architecture fields (correlated state)
    source_component?: string;
    controlling_variables?: string[];
    conditions?: string[];
    source_file?: string;
    source_line?: number;
    route?: string;
    confidence?: number;
    match_evidence?: Array<{
      evidence_type: string;
      description: string;
      strength: number;
    }>;
  };
  thumbnail: string; // base64
  timestamp: string;
}

export interface ExtractionElementDetectedEvent {
  extraction_id: string;
  element: {
    id: string;
    element_type: string;
    bbox: { x: number; y: number; width: number; height: number };
    text?: string;
    tag_name: string;
    // New architecture fields
    selector?: string;
    is_interactive?: boolean;
    is_enabled?: boolean;
    is_visible?: boolean;
    semantic_role?: string;
    aria_label?: string;
  };
  timestamp: string;
}

export interface ExtractionTransitionDetectedEvent {
  extraction_id: string;
  transition: {
    id: string;
    trigger_handler?: string;
    action_type?: string;
    state_before?: string;
    state_after?: string;
    causes_appear?: string[];
    causes_disappear?: string[];
    confidence: number;
    verified?: boolean;
    trigger_element?: string;
    trigger_selector?: string;
  };
  timestamp: string;
}

export interface ExtractionCompleteEvent {
  extraction_id: string;
  summary: {
    total_pages: number;
    total_states: number;
    total_elements: number;
    total_transitions: number;
  };
  // New architecture fields
  mode?: "static_only" | "black_box" | "white_box";
  framework?: string;
  application_state?: {
    app_id: string;
    app_name: string;
    app_type: string;
    framework: string;
    states: unknown[];
    transitions: unknown[];
    elements: unknown[];
  };
  composite_state?: {
    id: string;
    name: string;
    applications: Record<string, unknown>;
  };
  timestamp: string;
}

export interface ExtractionErrorEvent {
  extraction_id: string;
  error: string;
  // New architecture fields
  phase?: "static_analysis" | "runtime_extraction" | "correlation";
  recoverable?: boolean;
  timestamp: string;
}
