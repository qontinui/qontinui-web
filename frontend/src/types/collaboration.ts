/**
 * Collaboration Types
 *
 * Comprehensive type definitions for collaboration features including
 * organizations, permissions, locks, comments, and activity tracking.
 */

// ============================================================================
// Organization Types
// ============================================================================

export interface Organization {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  owner_id: string;
  member_count: number;
  project_count: number;
}

export interface OrganizationCreate {
  name: string;
  description?: string;
}

export interface OrganizationUpdate {
  name?: string;
  description?: string;
}

export interface OrganizationStatistics {
  member_count: number;
  project_count: number;
  active_users_today: number;
  total_workflows: number;
}

export type MemberRole = "owner" | "admin" | "member" | "viewer" | "helper";

export interface TeamMember {
  id: string;
  user_id: string;
  organization_id: string;
  email: string;
  name: string | null;
  role: MemberRole;
  joined_at: string;
  last_active: string | null;
}

export interface Invitation {
  id: string;
  organization_id: string;
  email: string;
  role: MemberRole;
  invited_by: string;
  created_at: string;
  expires_at: string;
  token: string;
  /** Only the preview of an invitation sends its status. */
  status?: "pending" | "accepted" | "expired" | "revoked";
  /** Whether the email went out; null or absent when the response sent none. */
  email_sent?: boolean | null;
}

export interface InvitationCreate {
  email: string;
  role: MemberRole;
}

// ============================================================================
// Permission Types
// ============================================================================

export type PermissionLevel =
  | "none"
  | "view"
  | "comment"
  | "edit"
  | "admin"
  | "owner";

export interface Collaborator {
  id: string;
  project_id: string;
  /** Null when the project is shared with an organization. */
  user_id: string | null;
  /** Empty when the project is shared with an organization. */
  email: string;
  name: string;
  permission: PermissionLevel;
  added_at: string;
  added_by: string | null;
  expires_at: string | null;
  is_expired: boolean;
}

export interface ProjectShare {
  user_id?: string;
  organization_id?: string;
  permission_level: PermissionLevel;
  expires_at?: string;
}

export type ProjectAction =
  | "view"
  | "comment"
  | "edit"
  | "delete"
  | "share"
  | "manage_permissions"
  | "export";

// ============================================================================
// Lock Types
// ============================================================================

export type ResourceType =
  | "workflow"
  | "action"
  | "state"
  | "transition"
  | "project";

export interface Lock {
  id: string;
  project_id: string;
  resource_type: ResourceType;
  resource_id: string;
  user_id: string;
  user_name: string | null;
  user_email: string;
  acquired_at: string;
  expires_at: string;
  refreshed_at: string;
}

export interface LockAcquireRequest {
  resource_type: ResourceType;
  resource_id: string;
  timeout_seconds?: number;
}

// ============================================================================
// Comment Types
// ============================================================================

export interface Comment {
  id: string;
  project_id: string;
  workflow_id: string | null;
  parent_id: string | null;
  author_id: string;
  author_name: string | null;
  author_email: string;
  content: string;
  position: CommentPosition | null;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  mentions: string[];
  replies: Comment[];
  reaction_counts: Record<string, number>;
}

export interface CommentPosition {
  x: number;
  y: number;
  element_id?: string;
}

export interface CommentCreate {
  workflow_id?: string;
  parent_id?: string;
  content: string;
  position?: CommentPosition;
  mentions?: string[];
}

export interface CommentUpdate {
  content: string;
}

// ============================================================================
// Activity Types
// ============================================================================

export type ActivityActionType =
  | "create"
  | "update"
  | "delete"
  | "share"
  | "comment"
  | "lock"
  | "unlock"
  | "execute"
  | "export"
  | "import";

export interface Activity {
  id: string;
  project_id: string;
  user_id: string;
  user_name: string | null;
  user_email: string;
  action_type: ActivityActionType;
  resource_type: ResourceType;
  resource_id: string;
  resource_name: string | null;
  description: string;
  changes: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface ActivityCreate {
  action_type: ActivityActionType;
  resource_type: ResourceType;
  resource_id: string;
  resource_name?: string;
  description?: string;
  changes?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface ActivityFeedOptions {
  limit?: number;
  offset?: number;
  action_types?: ActivityActionType[];
  resource_types?: ResourceType[];
  user_id?: string;
}

// ============================================================================
// Presence Types
// ============================================================================

export type PresenceStatus = "active" | "idle" | "away";

export interface UserPresence {
  user_id: string;
  user_name: string | null;
  user_email: string;
  project_id: string;
  status: PresenceStatus;
  cursor_position: CursorPosition | null;
  current_view: string | null;
  last_seen: string;
}

export interface CursorPosition {
  x: number;
  y: number;
  viewport_id?: string;
}

// ============================================================================
// WebSocket Message Types
// ============================================================================

export type WebSocketMessageType =
  | "presence_update"
  | "cursor_move"
  | "lock_acquired"
  | "lock_released"
  | "resource_update"
  | "comment_added"
  | "comment_updated"
  | "comment_deleted"
  | "activity_update"
  | "ping"
  | "pong"
  | "connection_state"
  | "resend_complete";

export interface WebSocketMessage {
  type: WebSocketMessageType;
  timestamp: string;
  data: unknown;
}

export interface PresenceUpdateMessage {
  user_id: string;
  user_name: string | null;
  user_email: string;
  status: PresenceStatus;
  current_view: string | null;
}

export interface CursorMoveMessage {
  user_id: string;
  user_name: string | null;
  x: number;
  y: number;
  viewport_id?: string;
}

export interface LockUpdateMessage {
  lock: Lock;
  action: "acquired" | "released" | "expired";
}

export interface ResourceUpdateMessage {
  resource_type: ResourceType;
  resource_id: string;
  user_id: string;
  user_name: string | null;
  changes: Record<string, unknown>;
}

// ============================================================================
// Subscription Types
// ============================================================================

export interface Subscription {
  unsubscribe: () => void;
}

// ============================================================================
// Error Types
// ============================================================================

export interface CollaborationError {
  code: string;
  message: string;
  details?: unknown;
}
