# Replicut

Reference-to-Reel AI editor. See [`CLAUDE.md`](CLAUDE.md) for scope and rules, [`docs/ROADMAP.md`](docs/ROADMAP.md) for the build plan, and [`docs/Replicut-Technical-PRD.md`](docs/Replicut-Technical-PRD.md) for the full spec.

## Run locally

Requires Docker with Compose v2.

```bash
docker compose up --build
```

This starts Postgres 16, fake-gcs-server (local Cloud Storage), the api, the web app, the three workers and the dispatcher (the local stand-in for Cloud Tasks: it takes queued jobs from Postgres and pushes them to the workers). On first start a one-shot `migrate` service applies the migrations and seeds the local user and workspace.

| Service    | URL                       | Health check                                |
| ---------- | ------------------------- | ------------------------------------------- |
| web        | http://localhost:3000     | `/healthz`                                  |
| api        | http://localhost:4000     | `/healthz`, `/readyz` (checks the database) |
| dispatcher | internal only (port 4100) | `/healthz`                                  |
| analyze    | http://localhost:8001     | `/healthz`                                  |
| planner    | http://localhost:8002     | `/healthz`                                  |
| render     | http://localhost:8003     | `/healthz` (checks FFmpeg and fonts)        |
| storage    | http://localhost:4443     | fake-gcs-server                             |
| postgres   | localhost:5432            | user, password and database: `replicut`     |

Open http://localhost:3000 to see the api and database status.

The workers are stubs for now: a generation runs through every stage and completes, but nothing is analysed or rendered yet. Set `STUB_STEP_MS` on a worker to change how long each stub step takes (default 500 ms).

The MVP API so far (all under `/v1/workspaces/:wid`; the seeded workspace is `01936b2a-0000-7000-8000-000000000002`):

| Method and path                   | Purpose                                                    |
| --------------------------------- | ---------------------------------------------------------- |
| `POST /uploads`                   | Create an asset; returns a resumable upload URL on storage |
| `POST /assets/:id/complete`       | Validate the uploaded file (ffprobe, fingerprints)         |
| `GET /assets/:id`                 | Asset status, metadata and read URL                        |
| `POST /projects`                  | Project from a ready reference and source                  |
| `POST /projects/:pid/generations` | Start a generation (202)                                   |
| `GET /generations/:gid`           | Status, step and progress                                  |
| `GET /generations/:gid/events`    | Server-Sent Events progress stream                         | `docker compose down -v` stops the stack and deletes its data. |

`scripts/compose-smoke.sh` builds the stack, checks every service and tears it down; CI runs it on every pull request.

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
