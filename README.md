# Replicut

Reference-to-Reel AI editor. See [`CLAUDE.md`](CLAUDE.md) for scope and rules, [`docs/ROADMAP.md`](docs/ROADMAP.md) for the build plan, and [`docs/Replicut-Technical-PRD.md`](docs/Replicut-Technical-PRD.md) for the full spec.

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
