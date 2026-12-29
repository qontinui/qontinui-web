import uuid
from typing import Any, Literal

from fastapi_users import schemas
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.schemas.base import IsoDatetime


class UserPreferences(BaseModel):
    """User preferences stored as JSON."""

    product_mode: Literal["ai", "visual"] | None = None
    ui_bridge_co_pilot_enabled: bool = Field(
        default=False,
        description=(
            "Per-user durable opt-in for the UI Bridge AI co-pilot. When "
            "false (default), the relay listener never mounts. When true, "
            "the listener still requires a per-session consent grant before "
            "mounting (sessionStorage). See "
            "plans/2026-05-28-production-safe-ui-bridge-design.md §4.5."
        ),
    )
    new_project_policies: Literal["current", "published"] | None = Field(
        default=None,
        description=(
            "What this user's new projects start with, where they have the "
            "choice: the owner's `current` policies or the `published` "
            "edition. Null means the default, `current`."
        ),
    )

    model_config = ConfigDict(extra="allow")


class UserRead(schemas.BaseUser[uuid.UUID]):
    """Schema for reading user data (fastapi-users compatible with UUID)."""

    # Override the inherited ``EmailStr`` with a plain ``str``. A read schema
    # must never 500 on already-stored data: a federated identity that hid its
    # email is provisioned with a synthetic placeholder address, and write-time
    # validation already guards new rows. Keeping ``EmailStr`` here turned any
    # such user's /users/me into an unhandled ValidationError (500). Validation
    # of *incoming* emails stays on ``UserCreate``/``UserUpdate`` (still EmailStr).
    email: str
    username: str
    full_name: str | None = None
    company: str | None = None
    phone: str | None = None
    avatar_url: str | None = None
    subscription_tier: str
    is_beta: bool = False
    preferences: UserPreferences | None = None
    created_at: IsoDatetime
    updated_at: IsoDatetime
    tenant_id: uuid.UUID | None = None
    tenant_slug: str | None = None
    coord_is_admin: bool | None = None
    account_type: str | None = None


class UserCreate(schemas.BaseUserCreate):
    """Schema for creating users (fastapi-users compatible)."""

    username: str
    full_name: str | None = None
    company: str | None = None


class UserUpdate(schemas.BaseUserUpdate):
    """Schema for updating users (fastapi-users compatible).

    Cognito is the sole authentication mechanism: there is no local
    password. The inherited ``password`` field is force-dropped from the
    update dict so the fastapi-users manager never tries to set a
    (now-nonexistent) ``hashed_password`` column.
    """

    username: str | None = None
    full_name: str | None = None
    company: str | None = None
    phone: str | None = None

    def create_update_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = super().create_update_dict()
        data.pop("password", None)
        # Cognito owns the address. A user who could set it could take someone
        # else's before that person's first sign-in, and provisioning would then
        # refuse the real owner (``app.services.cognito_provision``, step 2b).
        # A superuser may still set it. A comment, not the docstring: that is
        # published in the OpenAPI spec.
        data.pop("email", None)
        # The profile form says the username cannot be changed, so a self-service
        # update must not change it either. A superuser may still set it.
        data.pop("username", None)
        return data

    def create_update_dict_superuser(self) -> dict[str, Any]:
        data: dict[str, Any] = super().create_update_dict_superuser()
        data.pop("password", None)
        return data


# Backward compatibility aliases
User = UserRead
UserBase = UserRead
UserInDB = UserRead
UserInDBBase = UserRead


# Profile management schemas
class UserProfileResponse(BaseModel):
    """Full user profile with all fields"""

    id: uuid.UUID  # Changed from int to UUID
    email: EmailStr
    username: str
    full_name: str | None = None
    company: str | None = None
    phone: str | None = None
    avatar_url: str | None = None
    is_verified: bool = False  # Changed from email_verified to match fastapi-users
    subscription_tier: str = "free"
    is_active: bool = True
    created_at: IsoDatetime
    updated_at: IsoDatetime

    model_config = ConfigDict(
        from_attributes=True,
    )


# Base class note (kept OUT of the docstring on purpose: pydantic publishes
# a model's docstring as the OpenAPI component ``description``, and the
# committed openapi-schema*.json snapshots are a CI drift gate — internal
# rationale does not belong in the public API spec).
#
# ``CreateUpdateDictModel`` is inherited purely for its ``create_update_dict()``
# field policy: ``crud.user.update_user_profile`` writes through it, so the
# library's excluded set (id / is_superuser / is_active / is_verified /
# oauth_accounts) is enforced on this writer too. The three fields below are
# all self-service, so the filter is inert today — it exists so that adding a
# privileged field here later cannot reopen the ``PUT /me`` escalation.
# Plan: 2026-07-29-web-put-users-me-self-privilege-escalation.
# The base class adds no fields and no config, so the emitted JSON schema is
# byte-identical to the previous ``BaseModel`` version.
class UserProfileUpdate(schemas.CreateUpdateDictModel):
    """Fields that can be updated by the user"""

    full_name: str | None = None
    company: str | None = None
    phone: str | None = None


class ActivityLogResponse(BaseModel):
    """Activity log entry for user feed"""

    id: int
    action: str
    resource_type: str | None = None
    resource_id: str | None = None
    ip_address: str | None = None
    log_metadata: dict | None = None
    created_at: IsoDatetime

    model_config = ConfigDict(
        from_attributes=True,
    )


# Automation streaming schemas
class AutomationStreamingSettings(BaseModel):
    """Response model for automation streaming settings"""

    enabled: bool
    sessions_limit: int | None = None
    sessions_used: int
    sessions_reset_at: IsoDatetime | None = None

    model_config = ConfigDict(
        from_attributes=True,
    )


class AutomationStreamingToggle(BaseModel):
    """Request model for toggling automation streaming"""

    enabled: bool


class UserPreferencesUpdate(BaseModel):
    """Request model for updating user preferences. Merges with existing preferences."""

    product_mode: Literal["ai", "visual"] | None = None
    ui_bridge_co_pilot_enabled: bool | None = Field(
        default=None,
        description=(
            "When set, persists the per-user UI Bridge co-pilot opt-in. "
            "Pass `true` to enable, `false` to disable, omit to leave "
            "unchanged. See §4.5 of the production-safe plan."
        ),
    )
    new_project_policies: Literal["current", "published"] | None = Field(
        default=None,
        description=(
            "The remembered choice for new projects. Omit to leave it "
            "unchanged; null returns to the default."
        ),
    )

    model_config = ConfigDict(extra="ignore")


# Runner connection schemas
class RunnerConnectionInfo(BaseModel):
    """Connection information for qontinui-runner desktop app"""

    version: str
    url: str
    token: str
    userId: str
    projectId: int | None = None
    createdAt: IsoDatetime
    backendUrl: str  # HTTP(S) URL for REST API calls
    tokenExpiresAt: IsoDatetime | None = None  # When the token expires

    model_config = ConfigDict(
        from_attributes=True,
    )
