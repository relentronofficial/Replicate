#!/usr/bin/env bash
# Brings up the local stack and checks roadmap task 4's acceptance tests.
# Usage: scripts/compose-smoke.sh            (build images, then check)
#        SKIP_BUILD=1 scripts/compose-smoke.sh (use images already built)
#        KEEP_UP=1 ...                        (leave the stack running afterwards)
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "FAIL: $*" >&2; docker compose ps -a >&2; docker compose logs --tail 30 >&2; exit 1; }
get() { curl -fsS --noproxy '*' --max-time 5 "http://localhost:$1"; }

# The smoke clips have no speech; skip the multi-GB speech model.
export ASR_PROVIDER="${ASR_PROVIDER:-none}"

build_flag=--build
[[ "${SKIP_BUILD:-}" == 1 ]] && build_flag=--no-build
[[ "${KEEP_UP:-}" == 1 ]] || trap 'docker compose down -v >/dev/null 2>&1' EXIT

echo "==> starting stack"
docker compose up -d "$build_flag" --wait || fail "stack did not become healthy"

echo "==> migrate + seed ran"
[[ "$(docker compose ps -a migrate --format '{{.State}} {{.ExitCode}}')" == "exited 0" ]] || fail "migrate did not exit 0"
seeded=$(docker compose exec -T postgres psql -U replicut -tAc 'select count(*) from workspaces')
[[ "$seeded" == 1 ]] || fail "expected 1 seeded workspace, got $seeded"

echo "==> health endpoints"
for path in 4000/healthz 4000/readyz 8001/healthz 8002/healthz 8003/healthz 3000/healthz; do
  get "$path" >/dev/null || fail "GET :$path"
  echo "    ok :$path"
done

echo "==> web shows api status"
page=$(get 3000/)
grep -q 'status-api">ok' <<<"$page" || fail "web page does not show api ok"
grep -q 'status-database">ok' <<<"$page" || fail "web page does not show database ok"

echo "==> render toolchain"
# Capture before matching: grep -q exits early, and under pipefail the writer's SIGPIPE would fail.
ffmpeg_version=$(docker compose exec -T render ffmpeg -hide_banner -version)
grep -q '^ffmpeg version 7\.' <<<"$ffmpeg_version" || fail "render image does not have FFmpeg 7"
fonts=$(docker compose exec -T render fc-list)
grep -q 'Noto Sans Tamil' <<<"$fonts" || fail "Noto Sans Tamil missing"

echo "==> motion graphics (Remotion in the render image)"
docker compose exec -T render node --input-type=module -e "
  const { renderTitles } = await import('/app/dist/render/motion.js');
  const [clip] = await renderTitles([{ type: 'title', at: 0, until: 1, text: 'LEADS', look: 'glow', color: '#7c3aed' }], '/tmp/smoke-titles');
  console.log(clip);" | grep -q 'title-0.mov' || fail "Remotion could not render a title in the render image"

echo "==> upload: browser -> storage, then validate"
wid=01936b2a-0000-7000-8000-000000000002
clip=$(mktemp)
# Generate a 10 s clip with the render image's ffmpeg (fragmented MP4 so it can stream to stdout).
# It becomes the project's source below, and a Reel needs at least 7 s.
docker compose exec -T render ffmpeg -v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=10 \
  -f lavfi -i sine=frequency=300:duration=10 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac \
  -shortest -movflags frag_keyframe+empty_moov -f mp4 pipe:1 >"$clip"
bytes=$(wc -c <"$clip")
created=$(curl -fsS --noproxy '*' -X POST "http://localhost:4000/v1/workspaces/$wid/uploads" \
  -H 'content-type: application/json' \
  -d "{\"kind\":\"source\",\"filename\":\"clip.mp4\",\"bytes\":$bytes,\"mime\":\"video/mp4\",\"attestation\":true}") \
  || fail "POST uploads"
asset_id=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).assetId' <<<"$created")
upload_url=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).uploadUrl' <<<"$created")
curl -fsS --noproxy '*' -X PUT --data-binary "@$clip" "$upload_url" >/dev/null || fail "PUT to storage"
rm -f "$clip"
completed=$(curl -fsS --noproxy '*' -X POST "http://localhost:4000/v1/workspaces/$wid/assets/$asset_id/complete") \
  || fail "complete upload"
grep -q '"status":"ready"' <<<"$completed" || fail "upload not ready: $completed"
echo "    ok asset $asset_id ready"

echo "==> generation: project -> pipeline -> SSE"
upload_ready() { # kind -> asset id of a ready 2 s clip
  local kind=$1 clip id url
  clip=$(mktemp)
  docker compose exec -T render ffmpeg -v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=10 \
    -f lavfi -i sine=frequency=300:duration=10 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac \
    -shortest -movflags frag_keyframe+empty_moov -f mp4 pipe:1 >"$clip"
  local created
  created=$(curl -fsS --noproxy '*' -X POST "http://localhost:4000/v1/workspaces/$wid/uploads" \
    -H 'content-type: application/json' \
    -d "{\"kind\":\"$kind\",\"filename\":\"clip.mp4\",\"bytes\":$(wc -c <"$clip"),\"mime\":\"video/mp4\",\"attestation\":true}")
  id=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).assetId' <<<"$created")
  url=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).uploadUrl' <<<"$created")
  curl -fsS --noproxy '*' -X PUT --data-binary "@$clip" "$url" >/dev/null
  curl -fsS --noproxy '*' -X POST "http://localhost:4000/v1/workspaces/$wid/assets/$id/complete" >/dev/null
  rm -f "$clip"
  echo "$id"
}
ref_id=$(upload_ready reference) || fail "reference upload"
project=$(curl -fsS --noproxy '*' -X POST "http://localhost:4000/v1/workspaces/$wid/projects" \
  -H 'content-type: application/json' \
  -d "{\"referenceAssetId\":\"$ref_id\",\"sourceAssetId\":\"$asset_id\"}") || fail "create project"
project_id=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).id' <<<"$project")
generation=$(curl -fsS --noproxy '*' -X POST "http://localhost:4000/v1/workspaces/$wid/projects/$project_id/generations" \
  -H 'content-type: application/json' -d '{}') || fail "create generation"
generation_id=$(node -pe 'JSON.parse(require("fs").readFileSync(0)).id' <<<"$generation")
# The stream ends by itself after the terminal event.
stream=$(curl -sS --noproxy '*' -N --max-time 90 "http://localhost:4000/v1/workspaces/$wid/generations/$generation_id/events") \
  || fail "SSE stream did not end"
for step in queued detecting_cuts measuring_color finding_faces sampling_frames writing_plan cutting uploading; do
  grep -q "\"step\":\"$step\"" <<<"$stream" || fail "SSE stream missed step $step"
done
grep -q '^event: completed' <<<"$stream" || fail "SSE stream did not end with completed: $stream"
status=$(curl -fsS --noproxy '*' "http://localhost:4000/v1/workspaces/$wid/generations/$generation_id")
grep -q '"status":"completed"' <<<"$status" || fail "generation not completed: $status"
dna=$(docker compose exec -T postgres psql -U replicut -tAc "select count(*) from style_dnas where jsonb_typeof(data->'editing') = 'object'")
[[ "$dna" -ge 1 ]] || fail "no measured StyleDNA stored"
reel=$(docker compose exec -T postgres psql -U replicut -tAc \
  "select a.width || 'x' || a.height || ' ' || a.bytes from generations g join assets a on a.id = g.output_asset_id where g.id = '$generation_id'")
[[ "$reel" == 1080x1920* ]] || fail "no 1080x1920 Reel stored for the generation: '$reel'"
echo "    ok Reel rendered: $reel bytes"
echo "    ok generation $generation_id completed via analyze -> planner -> render"

echo "==> api survives a database outage"
docker compose stop -t 2 postgres >/dev/null
code=$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:4000/readyz || true)
[[ "$code" == 503 ]] || fail "expected /readyz 503 with postgres down, got $code"
docker compose start postgres >/dev/null
for _ in $(seq 1 30); do get 4000/readyz >/dev/null 2>&1 && break; sleep 1; done
get 4000/readyz >/dev/null || fail "/readyz did not recover after postgres restarted"

echo "PASS"
