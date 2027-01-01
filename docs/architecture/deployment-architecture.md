# Deployment & Service Architecture

This document provides a comprehensive overview of the deployment architecture for both production and development environments, including all services, frameworks, and their communication patterns.

## Architecture Overview

Production runs on one host, Nilan, as a Docker Compose stack defined in
qontinui-stack (`local/prod`). Nothing on it accepts connections from the
internet: a Cloudflare Tunnel carries every request to a Caddy edge, which
routes by host name. Email and user accounts stay on AWS (SES and Cognito).

```mermaid
graph TB
    Client[Client Browser]
    CF[Cloudflare<br/>TLS, CDN, DDoS protection]

    subgraph "Nilan - Docker Compose"
        Tunnel[cloudflared<br/>Cloudflare Tunnel]
        Edge[Caddy edge<br/>routes by host name]
        NextJS[frontend<br/>Next.js standalone server<br/>port 3000]
        FastAPI[web<br/>Uvicorn + FastAPI<br/>port 8000]
        Coord[coord<br/>port 9870]
        Redis[(Redis<br/>Caching & Sessions)]
        S3[versitygw<br/>S3-compatible object storage]
    end

    Postgres[(PostgreSQL<br/>native on the host)]

    subgraph "AWS"
        SES[SES<br/>Email]
        Cognito[Cognito<br/>User accounts]
    end

    Client -->|HTTPS| CF
    CF --> Tunnel
    Tunnel --> Edge
    Edge -->|qontinui.io| NextJS
    Edge -->|api.qontinui.io| FastAPI
    Edge -->|coord.qontinui.io| Coord
    NextJS -->|proxied /api requests| FastAPI
    NextJS -->|proxied /coord requests| Coord
    NextJS -->|UI Bridge relay| Redis
    FastAPI --> Postgres
    FastAPI --> S3
    FastAPI --> Redis
    FastAPI --> SES
    FastAPI --> Cognito
    Coord --> Postgres

    style NextJS fill:#0070f3
    style FastAPI fill:#009688
    style Postgres fill:#336791
    style S3 fill:#569A31
    style SES fill:#DD344C
    style Redis fill:#DC382D
```

## Development Environment

```mermaid
graph TB
    subgraph "Development Environment - Docker Compose"
        subgraph "Developer Machine"
            Browser[Developer Browser<br/>localhost:3001]
        end

        subgraph "Frontend Container"
            NextDev[Next.js Dev Server<br/>Port 3001<br/>Hot Reload]
        end

        subgraph "Backend Container"
            UvicornDev[Uvicorn Dev Server<br/>Port 8000<br/>Auto Reload]
            FastAPIDev[FastAPI Application<br/>Debug Mode]
        end

        subgraph "Database Container"
            PostgresLocal[(PostgreSQL<br/>Port 5432<br/>Local DB)]
        end

        subgraph "Cache Container"
            RedisLocal[(Redis<br/>Port 6379<br/>Local Cache)]
        end

        subgraph "Storage Container"
            ObjStore[versitygw S3-Compatible<br/>Port 9000<br/>Local Object Storage]
        end

        subgraph "Email Container"
            Mailpit[Mailpit<br/>Port 1025/8025<br/>Email Testing]
        end

        subgraph "External Development"
            QontinuiAPIDev[qontinui-api<br/>Local/Staging]
        end
    end

    %% Development Flow
    Browser -->|HTTP| NextDev
    NextDev -->|API Proxy| UvicornDev
    UvicornDev --> FastAPIDev
    FastAPIDev -->|Query| PostgresLocal
    FastAPIDev -->|Store| ObjStore
    FastAPIDev -->|Send| Mailpit
    FastAPIDev -->|Cache| RedisLocal
    FastAPIDev -->|ML API| QontinuiAPIDev
    NextDev -->|Cache| RedisLocal

    style NextDev fill:#0070f3
    style FastAPIDev fill:#009688
    style PostgresLocal fill:#336791
    style RedisLocal fill:#DC382D
    style ObjStore fill:#C72E49
    style Mailpit fill:#6F42C1
```

## Cross-Service Communication Patterns

```mermaid
sequenceDiagram
    participant Client
    participant CF as Cloudflare
    participant Next as Next.js (frontend)
    participant Backend as Uvicorn/FastAPI (web)
    participant Redis
    participant DB as PostgreSQL
    participant S3 as Object storage
    participant SES

    Note over Client,SES: Static Asset Request
    Client->>CF: Request Static Assets
    CF->>Next: On a cache miss, through the tunnel
    Next-->>Client: Assets (JS/CSS/images)

    Note over Client,SES: Page Request
    Client->>CF: Request Page
    CF->>Next: Through the tunnel and the edge
    Next-->>Client: Rendered HTML

    Note over Client,SES: API Request with File Upload
    Client->>Next: /api request
    Next->>Backend: Proxied, with the visitor's address
    Backend->>S3: Upload File
    S3-->>Backend: Stored
    Backend->>DB: Save Metadata
    DB-->>Backend: Confirmation
    Backend->>Redis: Cache Results
    Backend-->>Client: Success Response

    Note over Client,SES: Email Notification
    Backend->>SES: Send Email
    SES-->>Backend: Accepted
```

## Service Responsibilities

### Frontend Layer

#### Frontend container (Production)
- **Image**: `frontend/Dockerfile`, the composed cloud shape (`frontend/docs/composed-cloud-build.md`)
- **Server**: Next.js standalone server on port 3000, as a non-root user
- **Health**: `/api/health` answers the commit the image was built from
- **Edge**: Cloudflare terminates TLS and caches; Caddy routes to the container

#### Next.js Framework
- **SSR (Server-Side Rendering)**: Dynamic page generation
- **Routing**: File-based routing system
- **API Routes**: Backend-for-frontend endpoints
- **Static Generation**: Build-time page optimization
- **Code Splitting**: Automatic bundle optimization
- **Image Optimization**: Next.js Image component

### Backend Layer

#### Backend container (Production)
- **Container Runtime**: The backend image runs as the `web` Compose service
- **Health Monitoring**: The container health check gates every deploy
- **Deployments**: `deploy.sh` replaces the container and puts the previous image back if the new one is not healthy

#### Uvicorn ASGI Server
- **ASGI Protocol**: Async server gateway interface
- **WebSocket Support**: Real-time bidirectional communication
- **HTTP/2**: Modern protocol support
- **Worker Management**: Multi-process handling
- **Performance**: High-throughput request handling

#### FastAPI Application
- **REST API**: RESTful endpoint implementation
- **Authentication**: JWT token validation
- **Authorization**: Role-based access control
- **Data Validation**: Pydantic model validation
- **API Documentation**: Auto-generated OpenAPI/Swagger
- **Business Logic**: Core application functionality

### Data Layer

#### PostgreSQL
- **Primary Database**: Persistent data storage, native on the production host
- **Transactions**: ACID compliance
- **Schema**: User data, application state, metadata

#### Object storage
- **Production and development**: versitygw, an S3-compatible server
- **Use**: Files and assets the backend stores through the S3 API

#### Redis
- **Session Storage**: User session management
- **Caching**: Response and query caching
- **Rate Limiting**: API throttling
- **Temporary Data**: Short-lived data storage
- **Pub/Sub**: Real-time messaging (optional)

### Communication Layer

#### AWS SES (Simple Email Service)
- **Transactional Emails**: User notifications
- **Email Templates**: Branded email formatting
- **Delivery Tracking**: Bounce and complaint handling
- **SMTP/API**: Multiple sending methods
- **Domain Verification**: SPF/DKIM/DMARC setup

### Development Environment

#### Docker Compose
- **Service Orchestration**: Multi-container management
- **Networking**: Internal container communication
- **Volume Management**: Persistent data storage
- **Environment Isolation**: Consistent dev environment
- **One-Command Setup**: `docker-compose up`

#### Development Services
- **PostgreSQL**: Local database instance
- **Redis**: Local caching instance
- **versitygw**: S3-compatible local storage (replaced MinIO)
- **Mailpit**: Email testing and inspection
- **Hot Reload**: Automatic code reloading

### External Integration

#### qontinui-api
- **ML Processing**: Machine learning model inference
- **Computer Vision**: Image/video analysis
- **Data Processing**: Advanced analytics
- **Async Jobs**: Background task processing
- **API Gateway**: RESTful integration

## Environment Comparison

| Component | Development | Production |
|-----------|------------|------------|
| Frontend | Next.js Dev Server (localhost:3001) | Next.js standalone container on Nilan |
| Backend | Uvicorn Dev (localhost:8000) | Uvicorn container on Nilan |
| Database | PostgreSQL (Docker) | PostgreSQL (native on Nilan) |
| Cache | Redis (Docker) | Redis (Docker) |
| Storage | versitygw (Docker) | versitygw (Docker) |
| Email | Mailpit (Docker) | AWS SES |
| ASGI Server | Uvicorn (single worker) | Uvicorn (multi-worker) |
| SSL | None (HTTP) | Cloudflare (HTTPS) |
| Scaling | Fixed single instance | One container per service |
| Monitoring | Console logs | Container logs |

## Communication Protocols

### HTTP/HTTPS
- **Frontend to Backend**: REST API calls
- **Backend to PostgreSQL**: PostgreSQL wire protocol
- **Backend to object storage**: S3 API
- **Backend to SES**: AWS SDK (HTTPS)
- **Backend to qontinui-api**: REST API (HTTPS)

### Redis Protocol
- **Backend to Redis**: Redis protocol (TCP)
- **Frontend to Redis**: Redis protocol, for the UI Bridge relay

### WebSocket (Optional)
- **Real-time Updates**: Uvicorn WebSocket support
- **Notifications**: Server-push events

## Security Layers

1. **Edge Security**: Cloudflare DDoS protection; the host is reached only through the tunnel
2. **Transport**: TLS 1.3 encryption
3. **Authentication**: JWT tokens, OAuth
4. **Authorization**: RBAC policies
5. **Network**: Private Compose networks; no service is published to the internet
6. **Secrets**: Root-only files on the production host

## Deployment Flow

### Production Deployment

```mermaid
graph LR
    A[Push to main] --> B{Paths changed}
    B -->|backend/**| C[deploy-web.yml]
    B -->|frontend/**| D[deploy-frontend.yml]
    B -->|cloud-control.pin| C
    B -->|cloud-control.pin| D
    C --> E[Build the image on Nilan]
    D --> E
    E --> F[deploy.sh]
    F --> G{Healthy?}
    G -->|no| H[Previous image restored]
    G -->|yes| I[Serving]
    I -->|frontend only| J[Public and signed-in smokes]
    J -->|finding| H
```

### Development Workflow

```mermaid
graph LR
    A[Code Change] --> B{Service}
    B -->|Frontend| C[Hot Reload]
    B -->|Backend| D[Auto Reload]
    C --> E[Browser Refresh]
    D --> F[Container Restart]
```

## Monitoring & Observability

- **Frontend**: Google Analytics on the marketing pages, and Qontinui's own telemetry
- **Services**: Container logs and health checks on the production host
- **Deploys**: `/data/prod/logs/deploys.log` on the host, and each workflow run's summary

## Disaster Recovery

- **Rollback**: The previous images stay on the host. For the frontend, dispatch `deploy-frontend.yml` with `rollback=true` and `source_image_or_commit=<commit>` (`frontend/docs/composed-cloud-build.md` says what a later push does to it). For the backend, `deploy-web.yml` refuses that mode; on Nilan, as root: `/opt/qontinui-prod/local/prod/scripts/deploy.sh web <prior-sha> --migrator-tag <current MIGRATOR_TAG>`
- **Data**: PostgreSQL backups are configured in qontinui-stack (`local/postgres`)

## Performance Optimization

- **CDN Caching**: Static asset caching at edge
- **Redis Caching**: Database query caching
- **Connection Pooling**: Database connection reuse
- **Lazy Loading**: On-demand resource loading
- **Code Splitting**: Reduced bundle sizes
- **Image Optimization**: WebP, responsive images
