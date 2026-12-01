# Replicut MVP roadmap

Lean MVP: the Reel flow only (upload → reference + source analysis → EditPlan → render → download), single user, running locally with Docker Compose. Scope and deferred items are in [`CLAUDE.md`](../CLAUDE.md); details for every task are in the [Technical PRD](Replicut-Technical-PRD.md).

Tasks follow the build order in PRD section 16.3, adapted for local-only, single-user scope: step 2 (Terraform) becomes Docker Compose, step 3 drops auth, and steps 7 (Style Match), 9 (billing) and 10 (admin, prod) wait until after the MVP. Each task is sized for one session and one PR. Tick a box only when every acceptance test for it passes in CI or locally as stated.

---

## Phase 1: Foundations (PRD 16.3 step 1)

### 1. Monorepo scaffold

pnpm workspaces + Turborepo, shared `packages/config` (tsconfig strict, eslint, prettier), Vitest, uv-managed Python workspace for `workers/analyze`, GitHub Actions CI running lint, typecheck and tests.

- [x] `pnpm install && pnpm lint && pnpm typecheck && pnpm test` passes on a clean clone.
- [x] A deliberate type error in any package fails `pnpm typecheck` (strict mode and `noUncheckedIndexedAccess` are on).
- [x] `uv run pytest` passes in `workers/analyze` with one placeholder test.
- [x] CI workflow runs all of the above on pull requests and is green.
- [x] `.env.example` exists; `.env` is gitignored.

### 2. Core schemas (`packages/schemas`)

Zod schemas for StyleDNA v1, ContentDNA v1 and EditPlan v1 (PRD 7.4), JSON Schema export, generated pydantic models for the analyzer.

- [x] The three example documents in PRD 7.4 parse successfully; fixtures with a missing required field, a wrong type or `version: 2` are rejected.
- [x] Every StyleDNA dimension accepts the value `"unknown"` or a confidence flag, per AN-1. (The schema has the 8 dimensions of the PRD 7.4 example; AN-1 says 11 without listing them, so this needs a decision.)
- [x] `pnpm --filter schemas build` writes JSON Schema files; a generator script produces pydantic models in `workers/analyze`.
- [x] Contract test: a document round-trips TS → JSON → pydantic → JSON → TS unchanged.
- [x] CI fails if the generated pydantic models are out of date with the Zod source.

### 3. Database package (`packages/db`)

Drizzle schema and migrations for the MVP subset of PRD 8.1: `users`, `workspaces`, `assets`, `references`, `style_dnas`, `content_dnas`, `projects`, `generations`, `jobs`, `job_events`, `ai_models`, `ai_calls`, `music_tracks`. UUIDv7 keys, indexes per PRD 8.2. Seed: one local user and workspace and `ai_models` rows. Music tracks are seeded once the licensed library is chosen (PRD 16.2 open question).

- [x] Testcontainers test: migrations apply to an empty Postgres 16, and applying them twice is a no-op.
- [x] Seed is idempotent (running it twice leaves the same row counts).
- [x] `style_dnas` enforces UNIQUE(workspace_id, fingerprint); inserting a duplicate fails.
- [x] jsonb columns are typed with the Zod types from `packages/schemas` (no duplicate type definitions).

## Phase 2: Local runtime (PRD 16.3 step 2, local instead of Terraform)

### 4. Docker Compose with hello-world services

`docker-compose.yml` with Postgres 16, fake-gcs-server, and hello-world `api` (Fastify), `web` (Next.js), `analyze` (FastAPI), `planner` and `render` (Node). Multi-stage Dockerfiles per PRD 11.4. A one-shot migrate + seed service.

- [x] `docker compose up` brings every service to healthy; `/healthz` returns 200 on api and each worker; `/readyz` on api pings the DB.
- [x] The web app loads at `http://localhost:3000` and shows the api health status.
- [x] Migrations and seed run automatically on first start.
- [x] The render image contains FFmpeg 7 and Noto Sans Tamil (`ffmpeg -version` and `fc-list | grep "Noto Sans Tamil"` succeed in the container).
- [x] README section "Run locally" documents the commands; works from a clean clone.

## Phase 3: Upload and pipeline (PRD 16.3 step 3, without auth)

### 5. Upload and validation

API endpoints `POST /v1/workspaces/:wid/uploads` (signed resumable URL against fake-gcs-server), `POST …/assets/:id/complete` (ffprobe validation, SHA-256 + perceptual hash), `GET …/assets/:id`. Upload attestation stored with timestamp (LEG-1). Errors as problem+json with stable codes. Locally the upload and read URLs are fake-gcs-server URLs without signatures; the Cloud Storage adapter (deferred) signs them.

- [x] Integration test: a file uploaded via the signed URL ends up in storage; the API never receives the bytes.
- [x] ffprobe rejects, with codes `SOURCE_TOO_LONG`, `REFERENCE_TOO_LONG`, `NO_VIDEO_STREAM`, `CORRUPT_FILE`: a source over 3 min, a reference over 90 s, an audio-only file, a truncated file.
- [x] Valid assets get duration, width, height, fps, sha256 and phash stored.
- [x] Uploading the same reference twice yields the same fingerprint (UP-3 groundwork).
- [x] Request without attestation is rejected with 422.

### 6. Job queue and pipeline skeleton

`JobQueue` interface with a Postgres implementation (`SKIP LOCKED`), retries (3 with backoff), idempotency on `job_id`, stuck-job sweeper, `job_events` + `NOTIFY job_progress`. Endpoints `POST …/projects`, `POST …/projects/:pid/generations`, `GET …/generations/:gid`, `GET …/generations/:gid/events` (SSE). Stub workers move a generation through `queued → analyzing → planning → rendering → completed`. A `dispatcher` service (local stand-in for Cloud Tasks) claims jobs and pushes them to the workers' `/internal/jobs/:type` endpoints; workers report progress to a callback on it.

- [x] Integration test: creating a generation drives it to `completed` through the stub workers, with ordered `job_events`.
- [x] Delivering the same job twice runs its work once (idempotency).
- [x] A worker that throws 3 times marks the generation `failed` with an `error_code`.
- [x] A job left `running` past `locked_until` is re-enqueued by the sweeper.
- [x] SSE client receives step events in the PRD 9.3 shape and a terminal `completed` or `failed` event.

## Phase 4: Analysis (PRD 16.3 step 4)

### 7. Reference analyzer: deterministic measurements

Python analyze worker: shot boundaries (PySceneDetect), shot-length stats and cuts/min, luma/chroma histograms, Lab palette (k-means), contrast/saturation/temperature, face boxes (MediaPipe), zoom/shake from optical flow, flash from luma spikes, BPM/energy/onsets (librosa). Writes the measured part of StyleDNA; judgement fields set to `"unknown"`. Skips analysis when a StyleDNA for the fingerprint exists. Implemented: the dispatcher prepares each job's input and saves its result (workers stay database-free); MediaPipe uses the vendored BlazeFace model. Transitions are measured only as cut/flash shares, and music mood, captions and structure stay `"unknown"` until the model pass (task 9).

- [x] pytest on synthetic fixture clips: a clip with N hard cuts at known times yields N cuts within ±1 frame; a solid-colour clip yields that colour as the dominant palette entry; a click track at 120 BPM yields 120 ± 2.
- [x] Output validates against the generated pydantic StyleDNA model.
- [x] Re-running on the same reference fingerprint makes no new analysis (cache hit asserted).
- [x] A 90 s reference analyses in under 2 minutes on a laptop-class CPU (timed in a test marked `slow`; 13 s in the dev container).

### 8. Source analyzer: ContentDNA

Transcript with word timestamps (faster-whisper locally; ASR behind an interface so Chirp can be added), silences, filler words, shots, face boxes, loudness. Writes ContentDNA minus story beats and key phrases. Implemented: `ASR_PROVIDER` = `faster-whisper` (default model `large-v3`) or `none`; the word-timing test uses a synthetic labelled clip (`tests/fixtures/labelled_speech.*`, espeak-ng words joined at known times) and runs in CI with `ASR_TEST_MODEL=base.en`. ContentDNA gains a face track used for the 9:16 crop.

- [ ] On a labelled fixture clip, word timestamps are within 120 ms of the labels for ≥ 90% of words.
- [x] Silences ≥ 0.5 s in a fixture are detected with start/end within 100 ms.
- [x] Output validates against the ContentDNA schema.
- [x] ASR provider is swappable via config; tests use a fake provider returning a fixed transcript.

### 9. AI layer (`packages/ai`) and judgement fields

OpenRouter client (OpenAI-compatible SDK), role-based model router reading `ai_models`, prompt registry in `packages/ai/prompts/*.md` with versions, Zod-validated structured output with one retry then fallback, cost/latency logged to `ai_calls`. Vision role fills StyleDNA caption/typography/transition/effect labels from ≤ 24 frames at 512 px; fast role labels ContentDNA story beats and key phrases. Implemented: model calls run only in Node (`packages/ai`, used by the planner worker); the analyzer returns frames. Without `OPENROUTER_API_KEY` the stack runs offline: no model calls, deterministic beats and plan. The reference's story `structure` stays `"unknown"` because the reference is not transcribed.

- [x] Unit tests with recorded fixtures (no network): invalid JSON triggers one retry with validation errors appended, then fallback to the next model.
- [x] Every call writes an `ai_calls` row with `prompt_id@version`, model, tokens, cost and latency.
- [x] Circuit breaker: 5 failures in 2 min removes a model for 10 min (fake clock test).
- [x] No user PII is sent: request payloads in tests contain only frames, transcript and schema.
- [ ] Manual check: StyleDNA for 10 real references written and reviewed by hand (notes committed under `tests/golden/notes.md`).

## Phase 5: Render (PRD 16.3 step 5)

### 10. Renderer core (FFmpeg)

Render worker that takes a hand-written EditPlan and the source: cut/trim/concat, speed, face-aware 9:16 crop and punch zoom, 3D LUT colour, music mix with ducking under speech, final encode to 1080×1920, 30 fps, H.264 High, AAC 48 kHz, ≤ 100 MB. Reads only the source and music library. Implemented as one FFmpeg filter graph built from the plan (`workers/render/src/render/graph.ts`): segments trimmed on a 30 fps grid, face-following crop from the ContentDNA face track, LUT blended by `color.strength`, music ducked with `sidechaincompress`.

- [x] Segment boundaries are frame-accurate to ±1 frame at 30 fps (checked with ffprobe on output).
- [x] Face stays inside the centre 60% of frame width for ≥ 95% of frames on a fixture with a moving face.
- [x] Speech stays ≥ 10 dB above music in ducked regions (measured with loudness analysis).
- [x] Output stream specs match RN-7 exactly (ffprobe assertions).
- [x] An EditPlan referencing the reference asset as a media source is rejected.

### 11. Captions, effects and transitions

Captions in Latin Tanglish, Tamil script and mixed, with keyword highlight and the PRD caption styles, kept inside the Instagram safe zone. Effect and transition library (at least 12: punch zoom, shake, motion blur, flash, whip, zoom, flash transition, match-cut, …) each parameterised by intensity 0–1. Remotion for motion graphics, or FFmpeg + ASS if Remotion licensing is a concern (PRD 16.1). Implemented with FFmpeg + ASS (libass) and vendored OFL fonts, so no Remotion licence is needed. Snapshot baselines (`workers/render/test/snapshots`, re-record with `UPDATE_SNAPSHOTS=1`) were checked visually by the developer; the Tamil frames still need a Tamil reader.

- [x] Snapshot tests: a 2 s clip per effect and per caption style compared with approved frames at SSIM ≥ 0.98.
- [ ] Tamil-script caption snapshot shows correct glyph shaping (approved frame reviewed by a Tamil reader).
- [x] Captions never enter the top 220 px or bottom 380 px (asserted from layout boxes).
- [x] Every effect type in the library is listed in a single registry used by both the renderer and the plan validator.

## Phase 6: Planning and end-to-end pipeline (PRD 16.3 step 6)

### 12. Edit Planner and validator

Planner worker: reasoning-role prompt maps StyleDNA onto ContentDNA beats and returns EditPlan JSON; code validator enforces PRD 7.4 rules (segments within source bounds, non-overlapping, total 7–90 s, captions in safe zone, known effect types, intensity 0–1). Replace stub workers so analyze → plan → render runs for real through the job queue. Implemented: the validator is `validatePlan` in `@replicut/schemas`; the planner runs the vision and labelling passes, then the reasoning model with the validator as an extra check. Without `OPENROUTER_API_KEY` it uses a deterministic planner (silence and filler cuts, shots at the reference pace, captions from the transcript, effects on beats, transitions by share). The PL-2 test runs on that planner.

- [x] Validator unit tests: one failing fixture per rule, each rejected with a specific error.
- [x] With recorded AI fixtures, a fixture project runs analyze → plan → render to a valid MP4 in an integration test.
- [x] An invalid model plan is retried with the validator errors, then falls back to the next model; after that the generation fails with `PLAN_INVALID`.
- [x] Effects in the plan land on the matching beat (PL-2): test asserts a hook-beat effect falls within the source's hook segment.

## Phase 7: Product UI (PRD 16.3 step 8, MVP subset)

### 13. Web flow: upload → processing → output → download

Dashboard with two drop zones (① Reference, ② Your Video) and attestation checkbox, resumable upload with progress, **Create My Reel**; processing screen driven by SSE with step labels in `en` and `ta-Latn`; output screen with player and Download (`POST …/generations/:gid/download` returns a signed URL). Projects list showing past generations. Implemented without Tailwind/shadcn (plain CSS) to keep the slice small; the browser reaches the api through a same-origin `/api` proxy and downloads through `/generations/:gid/download`, because browsers ignore `download` on cross-origin links.

- [x] Component tests (Vitest + Testing Library) for drop-zone validation messages and processing step rendering.
- [x] Processing screen shows each step within 2 s of the worker emitting it (integration test with a fake event stream).
- [x] Falls back to polling `GET …/generations/:gid` every 3 s when SSE disconnects.
- [x] Failed generation shows the user-facing message for its problem `code` and a retry button.
- [x] axe-core reports no serious accessibility violations on the three screens.

## Phase 8: MVP done

### 14. End-to-end test and golden smoke run

Playwright happy path against `docker compose up` with AI calls served from recorded fixtures; a `pnpm golden` script that runs real reference/source pairs through the live pipeline and writes a report (plan validity, latency, AI cost per Reel). Status: the 3 committed pairs (`tests/golden/pairs.json`) are synthetic ffmpeg recipes and the recorded run was offline (AI cost 0); median for 60 s sources 80 s on a 4-CPU dev container. Rerun with real, consented pairs and `OPENROUTER_API_KEY` before launch. The e2e test runs with `ASR_PROVIDER=none` and the offline planner instead of recorded AI fixtures.

- [ ] Playwright: upload a fixture reference and source, create a Reel, wait for completion, download, and verify the file is 1080×1920 H.264 — passes in CI.
- [x] `pnpm golden` on 3 committed pairs completes with valid plans and records cost and latency per Reel in `tests/golden/report.json`.
- [x] Median time from both uploads complete to finished render is under 5 minutes for a 60 s source on the reference machine (recorded in the report).
- [x] README documents the full local flow from clean clone to downloaded Reel.

---

## After the MVP (not in this roadmap)

In PRD order: Style Match Score and golden-set runner (step 7), refinement and versions, reference library, then the deferred list in `CLAUDE.md` (billing, workspaces/roles, admin, Terraform, production) and Rough Cut.
