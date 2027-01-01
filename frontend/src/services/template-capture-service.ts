/**
 * Template Capture Service
 *
 * API client for the template capture system (click-to-template).
 * Handles candidate management, profile CRUD, and tuning operations.
 */

import { HttpClient } from "./http-client";
import { ApiConfig } from "./api-config";

// Types matching qontinui-schemas
export type CandidateStatus = "pending" | "approved" | "rejected" | "modified";
export type ElementType =
  | "button"
  | "icon"
  | "text"
  | "image"
  | "panel"
  | "menu"
  | "unknown";
export type DetectionStrategyType =
  | "contour"
  | "edge"
  | "color_segmentation"
  | "flood_fill"
  | "gradient";

export interface CandidateBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  strategy: DetectionStrategyType;
}

export interface TemplateCandidate {
  id: string;
  session_id: string;
  project_id?: string;
  click_x: number;
  click_y: number;
  click_button: string;
  timestamp: number;
  frame_number: number;
  primary_boundary: CandidateBoundingBox;
  alternative_boundaries?: CandidateBoundingBox[];
  detection_strategies?: DetectionStrategyType[];
  pixel_data_url?: string;
  thumbnail_url?: string;
  mask_url?: string;
  status: CandidateStatus;
  adjusted_boundary?: CandidateBoundingBox;
  confidence_score: number;
  element_type: ElementType;
  application_name?: string;
  created_at: string;
  reviewed_at?: string;
  // User-defined metadata
  user_metadata?: {
    state_hint?: string;
    name?: string;
  };
}

export interface TuningMetrics {
  samples_analyzed: number;
  avg_boundary_accuracy: number;
  strategy_success_rates: Record<string, number>;
  optimal_edge_thresholds: [number, number];
  optimal_color_tolerance: number;
  element_size_distribution: {
    min: [number, number];
    max: [number, number];
    avg: [number, number];
  };
}

export interface ApplicationProfile {
  id: string;
  name: string;
  inference_config: Record<string, unknown>;
  preferred_strategies?: DetectionStrategyType[];
  avg_element_size?: { width: number; height: number };
  common_color_ranges?: Array<{ lower: number[]; upper: number[] }>;
  edge_threshold_overrides?: [number, number];
  tuning_metrics?: TuningMetrics;
  success_rate: number;
  sample_count: number;
  created_at: string;
  updated_at: string;
}

export interface ApplicationProfileCreate {
  name: string;
  inference_config?: Record<string, unknown>;
  preferred_strategies?: DetectionStrategyType[];
}

export interface CandidateListResponse {
  items: TemplateCandidate[];
  total: number;
  limit: number;
  offset: number;
}

export interface ProfileListResponse {
  items: ApplicationProfile[];
  total: number;
}

export interface TuningResult {
  profile_name: string;
  metrics: TuningMetrics;
  recommended_strategies: DetectionStrategyType[];
  success: boolean;
  message?: string;
}

export interface ApproveRequest {
  adjusted_boundary?: CandidateBoundingBox;
}

export interface ImportToStateMachineRequest {
  state_id: string;
  name: string;
  similarity_threshold?: number;
}

// State machine generation types
export type GroupingMethod =
  | "state_hints"
  | "user_assignments"
  | "co_occurrence"
  | "single_state"
  | "one_per_template";

export interface ApprovedTemplateData {
  id: string;
  name?: string;
  state_hint?: string;
  element_type: ElementType;
  frame_number: number;
  pixel_data_base64: string;
  mask_base64?: string;
  bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  confidence: number;
  click_x: number;
  click_y: number;
}

export interface GenerateStateMachineRequest {
  templates: ApprovedTemplateData[];
  grouping_method: GroupingMethod;
  grouping_config?: {
    user_assignments?: Record<string, string[]>;
    co_occurrence_threshold?: number;
    single_state_name?: string;
    video_path?: string;
    sample_interval?: number;
  };
  state_machine_name?: string;
  include_transitions?: boolean;
}

export interface StateImageDefResponse {
  id: string;
  name: string;
  pixel_data_base64: string;
  mask_base64?: string;
  bbox: { x: number; y: number; width: number; height: number };
  similarity_threshold: number;
}

export interface TransitionDefResponse {
  from_state_id: string;
  to_state_id: string;
  trigger_image_id?: string;
  action_type: string;
  action_params?: Record<string, unknown>;
}

export interface StateDefResponse {
  id: string;
  name: string;
  description?: string;
  is_initial: boolean;
  state_images: StateImageDefResponse[];
}

export interface StateMachineConfigResponse {
  name: string;
  version: string;
  states: StateDefResponse[];
  transitions: TransitionDefResponse[];
  initial_state_id: string;
}

export interface GenerateStateMachineResponse {
  config: StateMachineConfigResponse;
  grouping_result: {
    method: string;
    state_count: number;
    total_state_images: number;
    ungrouped_count: number;
    processing_time_ms: number;
  };
}

export class TemplateCaptureService {
  private httpClient: HttpClient;
  private apiUrl: string;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
    this.apiUrl = ApiConfig.API_BASE_URL;
  }

  // ============ Candidate Endpoints ============

  /**
   * List candidates with optional filtering
   */
  async listCandidates(params?: {
    status?: CandidateStatus;
    session_id?: string;
    project_id?: string;
    limit?: number;
    offset?: number;
  }): Promise<CandidateListResponse> {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.append("status", params.status);
    if (params?.session_id)
      searchParams.append("session_id", params.session_id);
    if (params?.project_id)
      searchParams.append("project_id", params.project_id);
    if (params?.limit) searchParams.append("limit", params.limit.toString());
    if (params?.offset) searchParams.append("offset", params.offset.toString());

    const queryString = searchParams.toString();
    const url = `${this.apiUrl}/api/v1/template-capture/candidates${queryString ? `?${queryString}` : ""}`;

    const response = await this.httpClient.fetch(url);

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to list candidates");
    }

    return response.json();
  }

  /**
   * Approve a candidate with optional boundary adjustment
   */
  async approveCandidate(
    id: string,
    request?: ApproveRequest
  ): Promise<TemplateCandidate> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/candidates/${id}/approve`,
      {
        method: "PATCH",
        body: JSON.stringify(request || {}),
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(
        error.message || error.detail || "Failed to approve candidate"
      );
    }

    return response.json();
  }

  /**
   * Reject a candidate as false positive
   */
  async rejectCandidate(id: string): Promise<TemplateCandidate> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/candidates/${id}/reject`,
      {
        method: "PATCH",
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(
        error.message || error.detail || "Failed to reject candidate"
      );
    }

    return response.json();
  }

  /**
   * Import approved candidate as StateImage into state machine
   */
  async importToStateMachine(
    id: string,
    request: ImportToStateMachineRequest
  ): Promise<{ success: boolean; state_image_id?: string }> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/candidates/${id}/import-to-state-machine`,
      {
        method: "POST",
        body: JSON.stringify(request),
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to import to state machine");
    }

    return response.json();
  }

  /**
   * Set state hint for a candidate (for grouping)
   */
  async setStateHint(
    id: string,
    stateHint: string
  ): Promise<TemplateCandidate> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/candidates/${id}/state-hint`,
      {
        method: "PATCH",
        body: JSON.stringify({ state_hint: stateHint }),
        // Safe to re-issue: `set_candidate_state_hint` assigns `state_hint`, no delta.
        idempotent: true,
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to set state hint");
    }

    return response.json();
  }

  /**
   * Export approved candidates as ApprovedTemplateData
   */
  async exportApproved(params?: {
    session_id?: string;
    project_id?: string;
  }): Promise<{ items: ApprovedTemplateData[]; total: number }> {
    const searchParams = new URLSearchParams();
    if (params?.session_id)
      searchParams.append("session_id", params.session_id);
    if (params?.project_id)
      searchParams.append("project_id", params.project_id);

    const queryString = searchParams.toString();
    const url = `${this.apiUrl}/api/v1/template-capture/candidates/approved/export${queryString ? `?${queryString}` : ""}`;

    const response = await this.httpClient.fetch(url);

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to export approved candidates");
    }

    return response.json();
  }

  // ============ Profile Endpoints ============

  /**
   * List all application profiles
   */
  async listProfiles(): Promise<ProfileListResponse> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/profiles`
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to list profiles");
    }

    return response.json();
  }

  /**
   * Create a new application profile
   */
  async createProfile(
    profile: ApplicationProfileCreate
  ): Promise<ApplicationProfile> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/profiles`,
      {
        method: "POST",
        body: JSON.stringify(profile),
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to create profile");
    }

    return response.json();
  }

  /**
   * Get a profile by name
   */
  async getProfile(name: string): Promise<ApplicationProfile> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/profiles/${encodeURIComponent(name)}`
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to get profile");
    }

    return response.json();
  }

  /**
   * Update a profile
   */
  async updateProfile(
    name: string,
    updates: Partial<ApplicationProfileCreate>
  ): Promise<ApplicationProfile> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/profiles/${encodeURIComponent(name)}`,
      {
        method: "PATCH",
        body: JSON.stringify(updates),
        // Safe to re-issue: `update_profile` assigns the body's fields, no delta.
        idempotent: true,
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to update profile");
    }

    return response.json();
  }

  /**
   * Delete a profile
   */
  async deleteProfile(name: string): Promise<void> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/profiles/${encodeURIComponent(name)}`,
      {
        method: "DELETE",
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to delete profile");
    }
  }

  /**
   * Trigger auto-tuning for a profile
   */
  async tuneProfile(
    name: string,
    sampleImageUrls?: string[]
  ): Promise<TuningResult> {
    const response = await this.httpClient.fetch(
      `${this.apiUrl}/api/v1/template-capture/profiles/${encodeURIComponent(name)}/tune`,
      {
        method: "POST",
        body: JSON.stringify({ sample_image_urls: sampleImageUrls }),
      }
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Failed to tune profile");
    }

    return response.json();
  }

  // ============ Image URL Methods ============

  /**
   * Get thumbnail URL for a candidate, if it has one
   */
  getThumbnailUrl(candidate: TemplateCandidate): string | null {
    return candidate.thumbnail_url || candidate.pixel_data_url || null;
  }

  /**
   * Get full-size image URL for a candidate, if it has one
   */
  getImageUrl(candidate: TemplateCandidate): string | null {
    return candidate.pixel_data_url || null;
  }

  /**
   * Get mask image URL for a candidate
   */
  getMaskUrl(candidate: TemplateCandidate): string | null {
    return candidate.mask_url || null;
  }

  /**
   * Get display name for a candidate (user-defined or generated)
   */
  getDisplayName(candidate: TemplateCandidate): string {
    if (candidate.user_metadata?.name) {
      return candidate.user_metadata.name;
    }
    return `${candidate.element_type}_${candidate.id.slice(0, 8)}`;
  }

  /**
   * Get state hint for a candidate
   */
  getStateHint(candidate: TemplateCandidate): string | null {
    return candidate.user_metadata?.state_hint || null;
  }

  /**
   * Get unique state hints from a list of candidates
   */
  getUniqueStateHints(candidates: TemplateCandidate[]): string[] {
    const hints = new Set<string>();
    for (const candidate of candidates) {
      const hint = candidate.user_metadata?.state_hint;
      if (hint) {
        hints.add(hint);
      }
    }
    return Array.from(hints).sort();
  }
}
