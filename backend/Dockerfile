# Stage 1: clone qontinui-schemas only (path dep). qontinui is no longer
# a dependency - per architectural-decisions.md "Web - runner WebSocket
# boundary", heavy deps (torch, vision, ML, OCR, embeddings) live on the
# runner side. The cloud-deployed web image is a thin orchestration tier.
FROM python:3.12-slim AS sibling-deps

RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
# Cache-bust keyed on the upstream qontinui-schemas commit. Without an ARG
# referenced here, Docker caches this clone layer indefinitely and silently
# bakes a stale schemas snapshot into the image. That exact trap crash-looped
# staging on 2026-05-23: schemas #58 added the memory shared types at 03:27,
# but the 08:17 web image reused a pre-#58 cached clone and boot-failed on
# `ModuleNotFoundError: qontinui_schemas.generated.per_type.memory_upsert_request`.
# The deploy workflow passes the resolved main SHA, so the layer re-clones only
# when schemas actually moves. A full (non-shallow) clone is required so an
# arbitrary commit SHA can be checked out. Defaults to `main` so a plain local
# `docker build` (no --build-arg) still produces a current image.
ARG SCHEMAS_SHA=main
RUN git clone https://github.com/qontinui/qontinui-schemas.git \
    && git -C qontinui-schemas checkout "$SCHEMAS_SHA"

# qontinui-cloud-control — the BACKEND half of the composed cloud build.
#
# qontinui.io's FRONTEND is enforced-composed: `frontend/scripts/vercel-install.sh`
# links the overlay and exits non-zero if it did not land, so the deployed app
# always ships cloud-control's admin/billing/organization pages. The backend
# half was never wired, so those pages called routes this image does not serve:
# measured 2026-08-26 against production, /api/v1/admin/{stats,users,projects},
# /api/v1/billing/subscription and /api/v1/pricing/plans ALL returned 404 while
# OSS protected routes returned 401 — the discriminator that separates "route
# absent" from "route present but unauthenticated". Those routes moved here-to-
# there in the 2026-04-30 carve-out (03b28e0e) and nothing replaced them.
#
# Same pin as the frontend (`frontend/cloud-control.pin`), passed in by
# deploy-web.yml, so BOTH halves of one deployment are the same cloud-control
# commit. A second pin would be a new silent-drift axis between them.
# Defaults to `main` so a plain local `docker build` still produces an image.
# The repo is public (AGPL-3.0) — no credential needed, same as CI.
ARG CLOUD_CONTROL_SHA=main
RUN git clone https://github.com/qontinui/qontinui-cloud-control.git \
    && git -C qontinui-cloud-control checkout "$CLOUD_CONTROL_SHA"


# Stage 2: runtime image
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    POETRY_NO_INTERACTION=1 \
    POETRY_VIRTUALENVS_CREATE=false

WORKDIR /app

# Runtime system deps. psycopg2-binary ships libpq, so no libpq-dev.
# tini for PID-1 signal handling. postgresql-client for ad-hoc DSN
# probes. gcc / libgl1 / libglib2.0-0 are dropped: they were present
# for qontinui's native vision extensions and OpenCV runtime, neither
# of which is in this image anymore.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini postgresql-client \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir poetry==2.3.2

# Copy qontinui-schemas path-dep target. qontinui is NOT copied -
# web's runtime has no business importing it.
COPY --from=sibling-deps /src/qontinui-schemas /qontinui-schemas

COPY --from=sibling-deps /src/qontinui-cloud-control /qontinui-cloud-control

COPY pyproject.toml poetry.lock ./
# POETRY_INSTALLER_MAX_WORKERS=8: poetry 2.3.2 defaults to ncpu + 4 workers
# with no upper cap, and with VIRTUALENVS_CREATE=false those workers rewrite
# the same site-packages poetry itself runs from. On a 128-CPU builder (~132
# workers) 1 of 3 clean builds died here with "module 'attr.setters' has no
# attribute 'pipe'", most likely that race; capped at 8 (what a 4-vCPU hosted
# runner gets) 6 of 6 passed. Scoped to this step so the runtime image does
# not carry it.
RUN POETRY_INSTALLER_MAX_WORKERS=8 poetry install --only main --no-root --no-interaction --no-ansi \
    && rm -rf /tmp/poetry-cache

# Compile the bytecode here, once. PYTHONDONTWRITEBYTECODE (above) keeps the
# running container from saving any, so every start used to compile every module
# it imports. compileall writes it whatever that variable says.
# unchecked-hash: Python loads the .pyc without comparing it with the source, so
# a source file edited inside a container has no effect on code already compiled.
# `|| true`: third-party trees ship files that do not compile. What gates is
# scripts/check_compiled_bytecode.py, below.
# Its own layer, before COPY, so that a code-only deploy reuses it.
RUN python -m compileall -q -f -j 8 --invalidation-mode unchecked-hash \
      "$(python -c 'import sysconfig; print(sysconfig.get_path("stdlib"))')" || true

# Install cloud-control AFTER poetry so the lock resolves first, exactly as
# backend-ci.yml does it (`pip install -e` into the same environment). It is a
# separate step rather than a poetry dependency for the same reason the
# frontend overlay is not a `file:` dep: an OSS install must stay clean, and a
# path dep in the committed manifest would break every build without the
# sibling present.
COPY . .

# The rest of the bytecode: the app, the two siblings, and the files this install
# added to site-packages after the layer above compiled it.
RUN touch /tmp/before \
    && pip install --no-cache-dir --no-compile -e /qontinui-cloud-control \
    && find "$(python -c 'import sysconfig; print(sysconfig.get_path("purelib"))')" \
         -name '*.py' -cnewer /tmp/before > /tmp/added \
    && { python -m compileall -q -f -j 8 --invalidation-mode unchecked-hash \
           -i /tmp/added /app /qontinui-schemas /qontinui-cloud-control || true; } \
    && rm /tmp/before /tmp/added

# COMPOSE-OR-FAIL. The frontend install script refuses to exit 0 unless the
# overlay landed, and this is the backend's half of that guarantee. Without it
# a clone or install failure would produce a GREEN deploy of an image serving
# none of cloud-control's routes — which is precisely the state production was
# in, undetected, and it is indistinguishable from a correct OSS build from the
# outside. An import alone is not enough: the package registers its routers via
# `add_route_registrar` at import time, so assert a registrar actually landed.
# Docker keeps the previous image serving when a build fails, so failing loud
# here costs no availability.
RUN python -c "\
import qontinui_cloud_control;\
import app.extensions as ext;\
n = len(ext._route_registrars);\
assert n > 0, 'cloud-control imported but registered no route registrars';\
print(f'composed backend OK: {n} cloud-control route registrar(s)')"

# COMPILED-OR-FAIL: every module that `app.main` imports loads from bytecode
# compiled above, or the build stops.
RUN python scripts/check_compiled_bytecode.py

RUN mkdir -p /app/uploads

# The qontinui-web commit this image was built from. deploy-web.yml passes
# GITHUB_SHA. GET /api/v1/meta/served-routes reports it as `build_sha`, which
# coord's route-serving observer uses to tell a rollout (two fetches from two
# builds) from a removed route. It is declared after every RUN so it
# invalidates no earlier layer. A plain local `docker build` reports `unknown`.
ARG BUILD_SHA=unknown
ENV QONTINUI_BUILD_SHA=$BUILD_SHA

# Two promises to qontinui-stack's deploy.sh, both kept by app/main.py: this
# image starts as a silent candidate under QONTINUI_WEB_CANDIDATE=1, and prints
# every thread's stack on SIGUSR1 instead of ending. deploy.sh uses neither on an
# image without the label.
LABEL org.qontinui.web-candidate=1

EXPOSE 8000

ENTRYPOINT ["/usr/bin/tini", "--"]
# uvicorn trusts X-Forwarded-For (rewriting request.client.host) only from the
# peers listed in FORWARDED_ALLOW_IPS, and unset that is 127.0.0.1 alone, so
# behind the ALB client.host is the ALB node's address. Nothing sets it yet:
# it must be set to the CIDR of the VPC the ALB lives in, in the deployed ECS
# task definition (infra, not in this repo). Never "*": any caller reaching
# the task directly could then choose its own client.host. The rate-limit
# keys do not wait on it; they read the rightmost X-Forwarded-For themselves
# (app/middleware/rate_limit.py `_peer_key`).
#
# --timeout-keep-alive: the proxies in front of this server keep idle
# connections and reuse them. Caddy drops one after 120 s; the Next.js proxy
# agent has no idle limit. uvicorn's default is 5 s, so a proxy can send a
# request on a connection uvicorn is closing. That request is lost, and a
# proxy cannot safely send a POST again. 7200 s is longer than Caddy's limit,
# which removes the race there. For Next.js it only makes the race rare.
# It does not slow a stop: on SIGTERM uvicorn closes idle connections at once.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-keep-alive", "7200"]
