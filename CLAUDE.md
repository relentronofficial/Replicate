# CLAUDE.md

## Project

**Replicut** is a reference-to-Reel AI editor. The user uploads one finished reference Reel and one source video; Replicut measures how the reference was edited (StyleDNA), analyses the source (ContentDNA), plans an edit (EditPlan) and renders the source as a 9:16 Instagram Reel (1080×1920, 30 fps, H.264 + AAC) in the reference's style. Tanglish-first captions.

Specs live in `docs/`:

- `docs/Replicut-Technical-PRD.md`: the full product and technical PRD (the source of truth for anything not covered here).
- `docs/Replicut-Rough-Cut-Addendum.md`: the second mode, Rough Cut (deferred, see below).
- `docs/ROADMAP.md`: the MVP task list, in build order. Work through it one task per session and tick boxes as tasks land.

## MVP scope (lean)

Build the **Reel flow only**:

> upload reference + source → reference analysis (StyleDNA) + source analysis (ContentDNA) → EditPlan → render → download

- **Single user.** One seeded local user and workspace; no sign-up, login, invites or roles. Keep `workspace_id` on every business table so multi-tenancy can be added later without a migration rewrite.
- **Runs locally with Docker Compose.** `docker compose up` brings up Postgres, local object storage (fake-gcs-server), the api, web and the three workers.
- **Local stand-ins for GCP services:** fake-gcs-server for Cloud Storage; a Postgres-backed job queue (`jobs` table, `SELECT … FOR UPDATE SKIP LOCKED`) behind a `JobQueue` interface instead of Cloud Tasks; `LISTEN/NOTIFY` for progress. Keep these behind interfaces so GCP adapters can be dropped in later.
- **AI:** OpenRouter for vision/reasoning (key from `.env`, never committed); deterministic CV/audio measurements in the Python analyzer. All AI calls are mockable with recorded fixtures so tests run offline.

PRD items that are not part of this flow (refinement, "Make it more like the reference", Style Match Score, reference library, emails, Brand Profiles) wait until the MVP flow works end to end.

## Deferred (do not build yet)

- Rough Cut mode (everything in the addendum)
- Billing: Razorpay / Stripe, plans, credits, top-ups, invoices
- Workspaces with multiple members, roles, invitations, auth providers
- Admin console
- Terraform / any cloud infrastructure beyond the temporary demo VM (`docs/deploy-gcp.md`)
- Production deployment (staging, prod, Cloud Run, CDN, Cloud Armor)

Leave room in schemas and interfaces where the PRD says so, but write no code for these.

## Tech stack (PRD section 6)

| Layer              | Choice                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| Languages          | TypeScript on Node 22 LTS everywhere except the analyzer; Python 3.12 for CV/audio                  |
| Monorepo           | pnpm workspaces + Turborepo; uv for Python                                                          |
| Frontend           | Next.js (App Router), React, Tailwind CSS, shadcn/ui, TanStack Query; next-intl (`en`, `ta-Latn`)   |
| API                | Fastify, Zod validation, OpenAPI generated from Zod                                                 |
| Auth               | Better Auth (deferred; single seeded user for MVP)                                                  |
| DB                 | PostgreSQL 16, Drizzle ORM + drizzle-kit                                                            |
| Queue              | @google-cloud/tasks in the PRD; Postgres-backed `JobQueue` locally for MVP                          |
| Analyzer           | FastAPI, FFmpeg 7, PySceneDetect, OpenCV, MediaPipe, librosa, scikit-learn                          |
| ASR                | Google Speech-to-Text V2 (Chirp, `ta-IN`); fallback faster-whisper large-v3 (local default for MVP) |
| LLM / vision       | OpenRouter via the OpenAI-compatible SDK                                                            |
| Rendering          | FFmpeg (cuts, crop, LUT, audio, encode) + Remotion (captions, kinetic text, transitions, overlays)  |
| Fonts              | Noto Sans Tamil, Noto Sans, Anton, Montserrat, Poppins (OFL)                                        |
| Payments           | Razorpay + Stripe behind `BillingProvider` (deferred)                                               |
| Email              | Resend + React Email (deferred)                                                                     |
| Analytics / errors | PostHog, Sentry (later)                                                                             |
| IaC / CI           | Terraform (deferred); GitHub Actions for lint, typecheck and tests                                  |
| Testing            | Vitest, Playwright, pytest, Testcontainers (Postgres)                                               |

Repository layout follows PRD section 6.2 (`apps/`, `workers/`, `packages/`, `tests/`); create only the directories a task needs.

## Coding rules

- **TypeScript strict.** `"strict": true` plus `noUncheckedIndexedAccess`; no `any` without a comment explaining why. Python uses type hints and runs mypy/pyright in CI.
- **`packages/schemas` is the single source of truth.** StyleDNA, ContentDNA, EditPlan and API DTOs are defined once in Zod there. TypeScript imports the types; Python uses pydantic models generated from the exported JSON Schema. Never hand-write a duplicate type; CI fails on drift.
- **Validate at every boundary.** Parse API input, AI output and data read from JSON columns with the Zod schema (or generated pydantic model) before use.
- **Tests with every change.** Each PR adds or updates tests for what it changes: Vitest/pytest unit tests, Testcontainers for DB code, snapshot frames for render changes. AI calls use recorded fixtures, never the live API in CI.
- **No secrets in code.** Keys go in `.env` (gitignored), with names listed in `.env.example`. Never log keys, signed URLs or user PII.
- **Small PRs.** One roadmap task (or less) per PR, with a description listing the acceptance tests that now pass.
- Measure with code, judge with models: numbers (shot lengths, colors, beats, face boxes) come from deterministic code, never from an LLM.
- The renderer may read only the source video and the music library, never the reference's footage or audio.
