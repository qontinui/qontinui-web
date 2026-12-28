#!/usr/bin/env bash
#
# Prove a built production frontend image by running it: the right commit, the
# composed shape, not root, healthy, image optimisation working, and the visitor's
# address and a large upload reaching the backend it proxies to. Then smoke it in a browser with the
# post-deploy smoke itself, which proves that smoke can run.
#
#   bash frontend/scripts/verify-frontend-image.sh IMAGE WEB_SHA CLOUD_CONTROL_SHA
#
# The image must have been BUILT with BACKEND_URL=http://echo:8000: the rewrite
# table is baked in, and this script answers as `echo` on a throwaway network.
# Needs bash and docker; removes everything it starts. Exit 0 all hold, 1 one
# does not.

set -euo pipefail

IMAGE="${1:?image}" WEB_SHA="${2:?web commit sha}" CC_SHA="${3:?cloud-control sha}"
RUN="frontend-verify-$$-${RANDOM}"
# Named after the image under test: jobs on one daemon must not share it.
SMOKE_IMAGE="qontinui-frontend-smoke:${IMAGE##*:}"
fail() { echo "[verify-frontend-image] FAIL: $*" >&2; exit 1; }
ok() { echo "[verify-frontend-image] ok: $*"; }
cleanup() {
  local rc=$?
  [ "$rc" = 0 ] || docker logs --tail 60 "$RUN" 2>&1 || true
  docker rm -fv "$RUN" "$RUN-echo" >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  docker image rm "$SMOKE_IMAGE" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT

# js SCRIPT: node inside the frontend container, asking the server beside it.
js() { docker exec -i "$RUN" node --input-type=module -; }

docker network create "$RUN" >/dev/null
docker run -d --name "$RUN-echo" --network "$RUN" --network-alias echo \
  --entrypoint node "$IMAGE" -e '
    require("http").createServer(async (q, s) => {
      let bytes = 0;
      try { for await (const chunk of q) bytes += chunk.length; } catch { return; }
      s.setHeader("content-type", "application/json");
      s.end(JSON.stringify({ host: q.headers.host, xff: q.headers["x-forwarded-for"] ?? null,
        signed: q.headers["x-qontinui-client-address"] ?? null, bytes }));
    }).listen(8000, "0.0.0.0");' >/dev/null
docker run -d --name "$RUN" --network "$RUN" \
  -e BACKEND_URL=http://echo:8000 -e COORD_URL=http://echo:8000 \
  -e QONTINUI_TRUSTED_EDGE=cloudflare "$IMAGE" >/dev/null

state=starting
for _ in $(seq 1 60); do
  state="$(docker inspect -f '{{.State.Health.Status}}' "$RUN")"
  [ "$state" != healthy ] || break
  sleep 2
done
[ "$state" = healthy ] || fail "the container's own health check says '$state'"
ok "healthy by its own HEALTHCHECK"

[ "$(docker exec "$RUN" node -p 'process.getuid()')" != 0 ] || fail "runs as root"
ok "not root"

js <<JS || fail "a check above"
const base = "http://127.0.0.1:3000";
const check = (name, holds, got) => {
  console.log(\`[verify-frontend-image] \${holds ? "ok" : "FAIL"}: \${name}\${holds ? "" : " got " + JSON.stringify(got)}\`);
  if (!holds) process.exitCode = 1;
};
const health = await (await fetch(base + "/api/health")).json();
check("/api/health buildId is the commit", health.buildId === "$WEB_SHA", health.buildId);
const marker = await (await fetch(base + "/composed-build.json")).json();
check("composed marker", marker.composed === true && marker.configSource === "image", marker);
check("marker names the pinned cloud-control", marker.cloudControlSha === "$CC_SHA", marker.cloudControlSha);
check("marker names the web commit", marker.webCommitSha === "$WEB_SHA", marker.webCommitSha);
const sw = await (await fetch(base + "/sw.js")).text();
check("sw.js carries the build id", sw.includes("$WEB_SHA"), sw.slice(0, 80));
const home = await fetch(base + "/");
const html = await home.text();
check("the home page renders", home.status === 200 && html.includes("_next/static"), home.status);
const asset = /\/_next\/static\/[^"']+\.js/.exec(html)?.[0];
const js = asset && (await fetch(base + asset));
check("its scripts are served", js?.status === 200, [asset, js?.status]);
const image = await fetch(base + "/_next/image?w=64&q=75&url=" + encodeURIComponent("/q-logo.png"), { headers: { accept: "image/webp" } });
check("next/image optimises (sharp)", image.status === 200 && image.headers.get("content-type") === "image/webp", [image.status, image.headers.get("content-type")]);
const gated = await fetch(base + "/dashboard", { redirect: "manual", headers: { "x-forwarded-proto": "https", "x-forwarded-host": "qontinui.io" } });
const location = gated.headers.get("location") ?? "";
check("a signed-out redirect names no container address", gated.status >= 300 && gated.status < 400 && !location.includes("0.0.0.0"), [gated.status, location]);
const via = await (await fetch(base + "/api/v1/echo", { headers: { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.9, 172.30.0.4" } })).json();
check("unsigned, the visitor's address reaches the backend last in x-forwarded-for", via.xff?.split(",").at(-1).trim() === "203.0.113.7" && via.signed === null, via);
// 100 MiB: Cloudflare's own limit, so the largest upload production can receive.
const upload = await fetch(base + "/api/v1/echo", { method: "POST", body: Buffer.alloc(100 * 1024 * 1024), signal: AbortSignal.timeout(60_000) }).then((r) => r.json()).catch(String);
check("a 100 MiB upload reaches the backend whole", upload.bytes === 100 * 1024 * 1024, upload);
JS

docker exec "$RUN" sh -c 'ls -A .next/cache | grep -q .' || fail ".next/cache is not written to"
ok ".next/cache is writable"
if docker history --no-trunc --format '{{.CreatedBy}}' "$IMAGE" | grep -E 'BACKEND_URL|COORD_URL|NEXT_PUBLIC_'; then
  fail "docker history carries a build value"
fi
ok "docker history names no build value"

# In the container's own network, because a page on plain http is a secure
# context, as production is, only on a loopback address.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SMOKE_BASE_URL=http://127.0.0.1:3000 SMOKE_DOCKER_NETWORK="container:$RUN" SMOKE_IMAGE="$SMOKE_IMAGE" \
  SMOKE_EXPECT_SHA='' SMOKE_CREDENTIALS_FILE='' SMOKE_RESULT_FILE='' \
  bash "$here/post-deploy-smoke.sh" || fail "the post-deploy smoke of this container"
ok "the post-deploy smoke runs, and is clean on this container"

# The signed-in smoke has no account here; that it says so in its own words
# proves it starts.
rc=0
said="$(docker run --rm "$SMOKE_IMAGE" verify-deploy-authed-smoke.ts)" || rc=$?
[ "$rc $said" = "2 SMOKE-RESULT harness" ] || fail "the signed-in smoke does not start (exit $rc, '$said')"
ok "the signed-in smoke starts"
