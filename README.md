# Replicut

Reference-to-Reel AI editor. See [`CLAUDE.md`](CLAUDE.md) for scope and rules, [`docs/ROADMAP.md`](docs/ROADMAP.md) for the build plan, and [`docs/Replicut-Technical-PRD.md`](docs/Replicut-Technical-PRD.md) for the full spec.

## Run locally

Requires Docker with Compose v2 (and, for the tests, Node 22, pnpm 10, uv and ffmpeg).

```bash
git clone https://github.com/relentronofficial/Replicate.git && cd Replicate
cp .env.example .env          # optional: set OPENROUTER_API_KEY for model-based planning
docker compose up --build
```

Then open http://localhost:3000:

1. Drop a reference Reel (up to 90 s) on **① Reference** and your video (up to 3 min, 500 MB) on **② Your video**.
2. Tick the rights box and press **✨ Create My Reel**. The files upload straight to storage.
3. The processing screen shows each step live (English and Tanglish). When it finishes, play the Reel and press **Download** for the 1080×1920 MP4.

What runs where:

| Service    | URL                   | Notes                                                            |
| ---------- | --------------------- | ---------------------------------------------------------------- |
| web        | http://localhost:3000 | Next.js; proxies `/api/*` to the api, streams downloads          |
| api        | http://localhost:4000 | `/healthz`, `/readyz`, the `/v1` API below                       |
| dispatcher | internal (4100)       | local stand-in for Cloud Tasks: pushes jobs to the workers       |
| analyze    | http://localhost:8001 | Python: StyleDNA and ContentDNA measurements, speech recognition |
| planner    | http://localhost:8002 | model passes and the EditPlan                                    |
| render     | http://localhost:8003 | FFmpeg + ASS captions                                            |
| storage    | http://localhost:4443 | fake-gcs-server (local Cloud Storage)                            |
| postgres   | localhost:5432        | user, password and database: `replicut`                          |

Settings that matter:

- **`OPENROUTER_API_KEY`** (in `.env`): without it the planner runs **offline**: no model calls, measured StyleDNA only, story beats by position and a deterministic EditPlan. With it, the vision, beat and plan prompts in `packages/ai/prompts` run through the models in the `ai_models` table.
- **`ASR_PROVIDER`** / **`ASR_MODEL`**: speech recognition for captions. The default, `openrouter`, sends the source's audio to the models in `ASR_OPENROUTER_MODELS` (Gemini first; the most accurate on Tamil in `docs/evaluation`) and falls back to faster-whisper `ASR_MODEL` (`large-v3`, a ~3 GB download from Hugging Face on first use, cached in a volume). Without `OPENROUTER_API_KEY` it uses faster-whisper. `ASR_PROVIDER=faster-whisper` keeps audio local; `ASR_PROVIDER=none` skips transcription (no captions).

`docker compose down -v` stops the stack and deletes its data.

### Checks against the running stack

```bash
scripts/compose-smoke.sh   # every service, an upload and a full generation, then tears down
scripts/e2e.sh             # Playwright: upload -> Create My Reel -> download in Chromium
pnpm golden                # golden pairs through the live API; writes tests/golden/report.json
```

The MVP API (all under `/v1/workspaces/:wid`; the seeded workspace is `01936b2a-0000-7000-8000-000000000002`):

| Method and path                    | Purpose                                                                |
| ---------------------------------- | ---------------------------------------------------------------------- |
| `POST /uploads`                    | Create an asset; returns a resumable upload URL on storage             |
| `POST /assets/:id/complete`        | Validate the uploaded file (ffprobe, fingerprints)                     |
| `GET /assets/:id`                  | Asset status, metadata and read URL                                    |
| `POST /projects` · `GET /projects` | Project from a ready reference and source; list with latest generation |
| `POST /projects/:pid/generations`  | Start a generation (202)                                               |
| `GET /generations/:gid`            | Status, step, progress and AI cost                                     |
| `GET /generations/:gid/events`     | Server-Sent Events progress stream                                     |
| `POST /generations/:gid/download`  | Short-lived URL of the finished Reel                                   |

## Google Cloud demo

A temporary demo runs the same stack on one Compute Engine VM behind Caddy (HTTPS on a free `sslip.io` address, one shared password). One-time setup with `deploy/gcp/bootstrap.sh` in Cloud Shell, then the **Deploy (Google Cloud demo)** workflow: see [docs/deploy-gcp.md](docs/deploy-gcp.md).

## Development

Requires Node 22, pnpm 10, [uv](https://docs.astral.sh/uv/) and Docker (database tests start Postgres 16 with Testcontainers).

```bash
pnpm install
uv sync --directory workers/analyze
pnpm build
pnpm lint && pnpm typecheck && pnpm test
```

### Changing a schema

Zod schemas in `packages/schemas` are the single source of truth. After editing one:

```bash
pnpm --filter @replicut/schemas build          # writes packages/schemas/json/*.json
pnpm --filter @replicut/analyze gen:schemas    # regenerates the pydantic models
```

After changing `packages/db/src/schema.ts`, run `pnpm --filter @replicut/db db:generate` to add a migration. CI fails if any generated file is out of date.

### Database

```bash
export DATABASE_URL=postgres://replicut:replicut@localhost:5432/replicut
pnpm --filter @replicut/db db:migrate
pnpm --filter @replicut/db db:seed
```
