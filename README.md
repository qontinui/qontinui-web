# Qontinui Web

Open-source (AGPL-3.0-or-later) web application of the [Qontinui](https://github.com/qontinui/qontinui) software factory: the operator console for coord, the plan library, the memory API, and the original workflow editor.

Qontinui is a **software factory**: AI agents develop software autonomously and in parallel against a **digital twin of the software-development process** (served by coord), built on a mathematical model of that process (observation space, transitions, effects, verification credibility; formalised in [qontinui-research](https://github.com/qontinui/qontinui-research)) and governed by served policy, gates and evidence. The project *started* as model-based GUI automation ([Spinak 2025, "Model-Based GUI Automation"](https://link.springer.com/article/10.1007/s10270-025-01319-9), SoSyM); that is its origin, not its focus.

## Overview

qontinui-web is the factory's web surface and document store:

- **Operator console for coord** (`/admin/coord/*`) - gates, findings, merge/land history, agents, computers, dossiers, memory, deploys, migrations, and the served policy and intent prompt documents
- **Plan library** - plan bodies live in `agent.work_artifacts` (`/api/v1/plan-library`), the authoritative read store for plans, with byte-verbatim export
- **Memory API** (`/api/v1/memory/*`) - the store behind coord's memory tools
- **Overview** - project documents and wiki pages
- **Schema authority** - qontinui-web's alembic migrations are the sole author of the `coord.*` schema
- **Runner connection management** - pairing and monitoring of [qontinui-runner](https://github.com/qontinui/qontinui-runner) machines
- **Workflow editor** (legacy, from the GUI-automation origin) - visual editing of state, transition and workflow configurations, with mock execution for checking automation logic in the browser. Real GUI execution lives in [qontinui](https://github.com/qontinui/qontinui) and runs through qontinui-runner.

## Architecture

```
qontinui-web/
├── backend/          # FastAPI backend
│   ├── app/          # api/, services/, models/, schemas/, crud/, worker/ (arq), overview/
│   └── alembic/      # migrations (sole author of the coord.* schema)
├── frontend/         # Next.js frontend
│   └── src/app/      # App Router: (app)/admin/coord/* operator console, (marketing)/
├── docs/             # architecture and design docs
└── terraform/        # infrastructure
```

## Tech Stack

### Backend
- FastAPI (Python 3.12+)
- SQLAlchemy (ORM)
- PostgreSQL (Database)
- Redis (Caching/Sessions)
- arq (Background tasks)

### Frontend
- Next.js 15
- React 19
- TypeScript
- Tailwind CSS
- Zustand (State management)
- TanStack React Query (Data fetching)

## Getting Started

### Prerequisites
- Python 3.12+
- Node.js 22.12+
- PostgreSQL 16+ (production: AWS RDS `qontinui-staging`, 16.13, us-east-1)
- Redis 7+

### Backend Setup

```bash
cd backend
poetry install
cp .env.example .env
# Edit .env with your configuration
poetry run uvicorn app.main:app --reload
```

### Frontend Setup

```bash
cd frontend
npm install
npm run dev  # serves http://localhost:3001
```

## Development

### Running with Docker

```bash
docker-compose up -d  # Redis and the S3-compatible object store
```

### Database Migrations

```bash
cd backend
poetry run alembic upgrade head
```

Alembic is the sole author of the `coord.*` schema; hand-author revisions rather than running `alembic revision --autogenerate`.

### Running Tests

Backend:
```bash
cd backend
poetry run pytest
```

Frontend:
```bash
cd frontend
npm test
```

## Contributing

Outside pull requests are not accepted at present; see [CONTRIBUTING.md](CONTRIBUTING.md) for the terms that would apply if outside contributions open.

Please note that this project is released with a [Code of Conduct](CODE_OF_CONDUCT.md). By participating in this project you agree to abide by its terms.

## License

Licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later). See [LICENSE](LICENSE) for full terms. [NOTICE](NOTICE) adds an AGPL section 7 permission to combine this program with Remotion (only `remotion` and `@remotion/player`), which is under its own, non-AGPL licence. If outside contributions open, they are accepted under the Developer Certificate of Origin (DCO) — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Contact

For questions or licensing inquiries, please contact jspinak@hotmail.com

<!-- dep-label landing-order canary 2026-07-12 (plan 2026-07-11-coord-cross-repo-landing-correctness): parent PR — carries coord:upstream-of naming the coord child; must land FIRST and must NOT be blocked by carrying the label. -->
