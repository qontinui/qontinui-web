# Collaboration Infrastructure

This document describes the storage and REST endpoints behind project collaboration in qontinui-web.

## Overview

The collaboration infrastructure stores, per project:

- **Resource locks**: Prevent editing conflicts with expiring locks
- **Comments & discussions**: Threaded comments with mentions
- **Activity log**: Track project activities

## Architecture

### Components

1. **Database Models** (`app/models/collaboration.py`)
   - `ProjectLock`: Resource locking for concurrent editing
   - `ProjectComment`: Comments and threaded discussions
   - `ActivityLog`: Activity tracking

2. **Schemas** (`app/schemas/collaboration.py`)
   - Pydantic models for validation

## Database Schema

### project_locks

Manages resource locks to prevent concurrent editing conflicts.

```sql
CREATE TABLE project_locks (
    id UUID PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    resource_type ENUM('workflow', 'state', 'image', 'transition', 'action', 'project'),
    resource_id VARCHAR NOT NULL,
    acquired_at TIMESTAMP NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    auto_release BOOLEAN DEFAULT true,
    metadata JSON
);

CREATE INDEX idx_locks_project_resource ON project_locks(project_id, resource_id);
CREATE INDEX idx_locks_expires ON project_locks(expires_at);
```

**Features:**
- Automatic expiration (default: 5 minutes)
- Extendable lock duration
- Metadata for additional context

### project_comments

Stores comments and discussions on project resources.

```sql
CREATE TABLE project_comments (
    id UUID PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    workflow_id VARCHAR,
    action_id VARCHAR,
    author_id UUID REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    position JSON,  -- {x: float, y: float}
    mentions JSON,  -- [user_id, ...]
    resolved BOOLEAN DEFAULT false,
    resolved_by UUID REFERENCES users(id),
    resolved_at TIMESTAMP,
    parent_comment_id UUID REFERENCES project_comments(id),
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL,
    metadata JSON
);

CREATE INDEX idx_comments_project ON project_comments(project_id);
CREATE INDEX idx_comments_workflow ON project_comments(workflow_id);
CREATE INDEX idx_comments_resolved ON project_comments(resolved);
```

**Features:**
- Canvas positioning for visual comments
- User mentions with notifications
- Threaded discussions (parent_comment_id)
- Resolvable comments
- Workflow and action-specific comments

### activity_logs

Tracks project activities for audit trails.

```sql
CREATE TABLE activity_logs (
    id UUID PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    action_type ENUM('created', 'modified', 'deleted', 'shared', 'commented', 'locked', 'unlocked', 'viewed', 'exported', 'imported'),
    resource_type ENUM('workflow', 'state', 'image', 'transition', 'action', 'project'),
    resource_id VARCHAR NOT NULL,
    resource_name VARCHAR,
    changes JSON,
    metadata JSON,
    created_at TIMESTAMP NOT NULL
);

CREATE INDEX idx_activities_project_created ON activity_logs(project_id, created_at);
CREATE INDEX idx_activities_resource ON activity_logs(resource_id);
```

**Features:**
- Comprehensive action tracking
- Change details for audit trails
- Filterable by type, user, time

## Database Migration

Run the Alembic migration to create the tables:

```bash
# Generate migration (if needed)
alembic revision -m "Create collaboration tables"

# Apply migration
alembic upgrade head
```

## API Endpoints (REST)

Collaboration features are served over REST:

### Comments

```
GET    /api/v1/projects/{project_id}/comments
POST   /api/v1/projects/{project_id}/comments
PUT    /api/v1/projects/{project_id}/comments/{comment_id}
DELETE /api/v1/projects/{project_id}/comments/{comment_id}
POST   /api/v1/projects/{project_id}/comments/{comment_id}/resolve
```

### Locks

```
GET    /api/v1/projects/{project_id}/locks
POST   /api/v1/projects/{project_id}/locks
DELETE /api/v1/projects/{project_id}/locks/{lock_id}
POST   /api/v1/projects/{project_id}/locks/{lock_id}/extend
```

### Activities

```
GET    /api/v1/projects/{project_id}/activity
```

## Performance Considerations

1. **Activity Retention**: Consider archiving old activities after 90 days

## Security

1. **Authentication**: JWT token required
2. **Authorization**: Reads, new locks, new comments and resolving a comment check project access. Releasing or extending a lock checks the lock holder; editing a comment checks its author; deleting one needs its author or a project admin
3. **Validation**: Request bodies validated with Pydantic

## Troubleshooting

### Lock Issues

- Locks expire after 5 minutes
- Check for expired locks in database
