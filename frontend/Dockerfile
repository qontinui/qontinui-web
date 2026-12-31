# The production frontend image: the COMPOSED cloud shape of this app, served by
# Next's standalone server on port 3000.
#
# Build context is the REPOSITORY ROOT, not frontend/ (the composed install
# clones qontinui-cloud-control beside frontend/). frontend/Dockerfile.dockerignore
# keeps everything except frontend/'s own sources out of it.
#
#   docker buildx build -f frontend/Dockerfile \
#     --build-arg WEB_COMMIT_SHA="$(git rev-parse HEAD)" \
#     --build-arg CLOUD_CONTROL_SHA="$(bash .github/scripts/cloud-control-pin.sh)" \
#     --secret id=frontend_build_env,src=<KEY=VALUE file> \
#     -t qontinui-prod-frontend:<sha> --load .
#
# The values `next build` bakes in come from that secret file, never from build
# arguments: scripts/deploy-build-env.mjs lists the names it may carry. Runtime
# variables (BACKEND_URL, COORD_URL, UI_BRIDGE_RELAY_REDIS_URL and the rest) are
# the container's own environment and are not in this image.

FROM node:22-trixie@sha256:797b650165d4bcb42a5b09cf1322cd75269a46d9aa4c7dcfae4442f30b0380ea AS build
WORKDIR /src/frontend
ENV NEXT_TELEMETRY_DISABLED=1 HUSKY=0

COPY frontend/ ./

# The commit this image is, and the cloud-control commit it is composed with.
# WEB_COMMIT_SHA is required: it becomes /api/health's buildId, which is how a
# deploy proves what is serving. CLOUD_CONTROL_SHA must equal the committed pin;
# it is a cross-check on the caller, never a way to build something else.
ARG WEB_COMMIT_SHA
ARG CLOUD_CONTROL_SHA
ENV WEB_COMMIT_SHA=${WEB_COMMIT_SHA}
RUN set -eu; \
    printf '%s' "${WEB_COMMIT_SHA}" | grep -qE '^[0-9a-f]{40}$' \
      || { echo "WEB_COMMIT_SHA must be a full 40-character commit sha" >&2; exit 1; }; \
    pin="$(grep -vE '^[[:space:]]*(#|$)' cloud-control.pin | head -n 1 | tr -d '[:space:]')"; \
    [ "${CLOUD_CONTROL_SHA}" = "$pin" ] \
      || { echo "CLOUD_CONTROL_SHA '${CLOUD_CONTROL_SHA}' is not the pin '$pin' in cloud-control.pin" >&2; exit 1; }

# Refuses to finish unless the cloud-control overlay is really installed, and
# writes public/composed-build.json to say so.
RUN --mount=type=cache,target=/root/.npm \
    bash scripts/composed-install.sh --config-source image

# BUILD_ENV_SHA256 (deploy-build-env.mjs digest) is here because a changed
# secret alone does not invalidate a cached layer.
# QONTINUI_DEPLOY_BUILD makes a missing upstream fail the build.
# The Redis address is never dialled and is not kept: it makes the build prove
# that the relay bus can be constructed (src/lib/ui-bridge/relay.ts).
ARG BUILD_ENV_SHA256=unstated
RUN --mount=type=secret,id=frontend_build_env,required=true \
    echo "build env ${BUILD_ENV_SHA256}" \
    && QONTINUI_DEPLOY_BUILD=1 UI_BRIDGE_RELAY_REDIS_URL=redis://127.0.0.1:6399 \
       node scripts/deploy-build-env.mjs exec /run/secrets/frontend_build_env -- npm run build \
    && test -f .next/standalone/server.js

FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS runtime
WORKDIR /app
# UI_BRIDGE_REQUIRE_AUTH is on unless a deployment turns it off by name.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    UI_BRIDGE_REQUIRE_AUTH=1

COPY --from=build /src/frontend/public ./public
# After public/: the standalone tree carries the sw.js with the build id in it.
COPY --from=build /src/frontend/.next/standalone ./
COPY --from=build /src/frontend/.next/static ./.next/static
# next/image writes its optimised files here.
RUN mkdir -p .next/cache && chown node:node .next/cache

ARG WEB_COMMIT_SHA
ARG CLOUD_CONTROL_SHA
ARG BUILD_ENV_SHA256=unstated
LABEL org.opencontainers.image.revision=${WEB_COMMIT_SHA} \
      org.qontinui.cloud-control-sha=${CLOUD_CONTROL_SHA} \
      org.qontinui.build-env-sha256=${BUILD_ENV_SHA256}

USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js"]
