# Replicut — Technical PRD

> Rough Cut (second mode) changes are in [Replicut-Rough-Cut-Addendum.md](Replicut-Rough-Cut-Addendum.md) until they are accepted in the shared doc.

Nov 27, 2026 · @TBT Developer's

Replicut AI is a subscription SaaS that takes one reference Reel and one user video, learns how the reference was edited, and renders the user's video in the same style as a ready-to-post 9:16 Instagram Reel. It runs on Google Cloud (Cloud Run, Cloud SQL, pay-as-you-go), uses OpenRouter for LLM and vision reasoning, and bills through monthly plans with credit quotas.

## 1. Product overview

**Positioning:** Reference-to-Reel AI. Normal editors ask "what kind of video do you want?". Replicut asks "which video should yours look like?".

**Tagline (Tanglish):** "Reference video kudunga. Ungal video-va adhe vibe-la AI edit pannidum." English: "Show AI how you want your video edited."

**Problem.** Agencies and creators spend 1 to 4 hours editing each Reel to match a trending or client-approved style. Generic AI editors use templates, so the result never looks like the reference the client actually pointed at.

**Core flow:** Reference video + your video → AI analysis → StyleDNA + ContentDNA → EditPlan → automatic render → ready Reel → natural-language refinement.

### Locked product decisions

| Decision | Final |
| --- | --- |
| Inputs | 1 finished reference video + 1 source video |
| Editing mode | Fully automatic, no timeline editor |
| Style replication | Editing, pacing, color, composition, captions, effects, transitions, music characteristics |
| Platform / format | Instagram Reels first, 9:16, 1080×1920, 30 fps, MP4 (H.264 + AAC) |
| Language | Tanglish-first UX and captions (Tamil + English,  and Tamil script) |
| Target users | Digital marketing agencies and content creators |
| AI | OpenRouter (LLM + vision) plus specialised CV/audio processing |
| Refinement | Natural-language prompts + "Make it more like the reference" |
| Business model | Subscription with monthly credits, top-up packs |
| Hosting | GCP: Cloud Run (web, API, workers), Cloud SQL Postgres, Cloud Storage |

### Goals for launch (first 90 days after public launch)

- Reference → accepted Reel success rate of 65% or more (north-star; target 78% by month 6).
- Median time from both uploads complete to first preview under 5 minutes for a 60-second source video.
- 300 paying workspaces, of which at least 40 are agencies.
- Gross margin of 60% or more per generated Reel after AI, compute and payment fees.
- Render job failure rate under 3%.

### Non-goals for MVP

No timeline editor, manual keyframes or multi-track editing. No desktop or mobile app (responsive web only). No YouTube landscape, 4K or advanced VFX. No real-time collaboration. No template marketplace. No copying of copyrighted reference audio.

### Success metrics

| Metric | Definition | MVP target |
| --- | --- | --- |
| Reference → Reel success rate (north star) | Generations downloaded or marked accepted ÷ generations completed | ≥ 65% |
| Time to first generation | Signup → first completed render | < 15 min |
| Generation success rate | Jobs completed without error ÷ jobs started | ≥ 97% |
| Regenerations per project | Average versions before download | ≤ 2.5 |
| Style Match Score | Internal similarity metric, 0–100 | Median ≥ 80 |
| Cost per generated Reel | AI + compute + storage per completed version | ≤ ₹25 |
| Revenue per generated Reel | MRR ÷ Reels generated | ≥ ₹60 |
| Free → paid conversion | Within 14 days of signup | ≥ 6% |
| Monthly logo churn | Paying workspaces lost ÷ start of month | ≤ 6% |

## 2. Users and journeys

Two personas drive the MVP; every screen is built for the agency editor first, because agencies produce the volume that makes the subscription work.

| Persona | Who | Job to be done | Volume | Plan fit |
| --- | --- | --- | --- | --- |
| Agency editor (primary) | Editor or social manager at a Tamil Nadu digital marketing agency, handles 5–20 clients | Turn client footage into Reels that match a style the client approved | 50–100 Reels/month | Agency |
| Agency owner | Founder who pays and manages seats | Control cost, seats and client workspaces | — | Agency |
| Creator | Tamil/Tanglish Instagram creator, coach or small business owner | Make own talking-head videos look like viral Reels they admire | 8–30 Reels/month | Creator / Pro |
| Admin (internal) | Replicut ops team | Support, refunds, abuse review, model tuning | — | Internal |

### Journey A — first Reel (creator, self-serve)

1. Lands on site, signs up with Google or email OTP. Free plan gives 3 credits, watermark on.
2. Onboarding asks one question: caption script preference (Tanglish Latin, Tamil script, mixed).
3. Uploads a reference Reel (max 90 s) and their own video (max 3 min, max 500 MB).
4. Clicks **Create My Reel**. Processing screen shows live analysis steps over a server-sent event stream.
5. Output screen: preview, Style Match Score, Download, Regenerate, Make it more like reference, and the "Tell AI what to change" box.
6. Refines once ("captions bigger"), downloads. Watermark prompt leads to the pricing page.

### Journey B — agency production

1. Owner creates a workspace, invites editors, picks the Agency plan.
2. Creates a Client (e.g. ABC Fitness) with a Brand Profile: logo, brand colors, caption font, default CTA, default reference.
3. Editor opens the client, uploads client footage, picks a saved reference from the library (StyleDNA is reused, no re-analysis).
4. Generates V1, refines to V2 and V3, shares a review link with the client, downloads the approved version.
5. Owner sees credit usage per client and per editor on the Usage page.

### Journey C — billing lifecycle

Trial / free → checkout → active → credits run low (80% email) → top-up or upgrade → renewal → failed payment → 7-day grace (read-only after) → cancel at period end.

## 3. Functional requirements

The MVP ships 29 P0 requirements across nine areas; P1 items follow in v1.1 and Phase 2/3 items are listed only so the schema leaves room for them.

### 3.1 Requirements by area

| ID | Area | Requirement | Priority | Acceptance criteria |
| --- | --- | --- | --- | --- |
| AUTH-1 | Accounts | Sign up / in with Google OAuth and email OTP | P0 | New user reaches dashboard in < 60 s; session cookie httpOnly, 30-day rolling |
| AUTH-2 | Accounts | Workspaces with roles Owner, Admin, Editor | P0 | Editor cannot see billing; Owner can transfer ownership |
| AUTH-3 | Accounts | Invite members by email | P0 | Invite link expires in 7 days; seat limit enforced by plan |
| UP-1 | Upload | Direct browser upload to Cloud Storage via signed resumable URL | P0 | 500 MB file uploads with resume after network drop; API never proxies bytes |
| UP-2 | Upload | Validate media with ffprobe | P0 | Rejects > 3 min source, > 90 s reference, no video stream, or corrupt file, with a clear message |
| UP-3 | Upload | Content fingerprint (SHA-256 + perceptual hash) | P0 | Same reference uploaded again reuses its StyleDNA; zero AI calls |
| AN-1 | Analysis | Reference analyzer produces StyleDNA | P0 | StyleDNA validates against JSON Schema v1; all 11 dimensions present or flagged "unknown" |
| AN-2 | Analysis | Source analyzer produces ContentDNA (transcript, scenes, faces, story beats) | P0 | Word-level timestamps; Tanglish transcript WER ≤ 20% on internal test set |
| AN-3 | Analysis | Semantic timeline of both videos (hook, problem, explanation, example, solution, CTA) | P0 | Each segment labelled with a beat and confidence |
| AN-4 | Analysis | Live progress events | P0 | UI shows each step tick within 2 s of the worker finishing it |
| PL-1 | Planning | Edit Planner maps StyleDNA onto ContentDNA and outputs EditPlan JSON | P0 | Plan passes schema + rules validation (no segment outside source bounds, total 7–90 s) |
| PL-2 | Planning | Semantic mapping of beats, not timestamps | P0 | Effects land on the matching beat in the user's video |
| PL-3 | Planning | Brand Profile overrides (logo, colors, font, CTA) | P1 | Brand colors replace caption highlight color; logo safe-zone respected |
| RN-1 | Render | Cut, trim, concatenate, speed ramp | P0 | Frame-accurate to ±1 frame at 30 fps |
| RN-2 | Render | Face-aware 9:16 reframing and punch zoom | P0 | Face stays inside the centre 60% of frame width for ≥ 95% of frames |
| RN-3 | Render | Animated Tanglish captions (Latin, Tamil script or mixed), keyword highlight | P0 | Tamil glyphs render correctly (Noto Sans Tamil); captions stay inside Instagram safe zone |
| RN-4 | Render | Color matching to reference (LUT / curves) | P0 | Mean Lab distance to reference palette reduced by ≥ 40% |
| RN-5 | Render | Transitions (whip, zoom, flash, match-cut) and effects (shake, motion blur, flash) | P0 | Library of at least 12 effects, each parameterised by intensity |
| RN-6 | Render | Music: user upload or licensed library, beat-sync, auto-ducking under speech | P0 | Speech stays ≥ 10 dB above music; never re-uses the reference's audio track |
| RN-7 | Render | Output 1080×1920, 30 fps, H.264 High, AAC 48 kHz, ≤ 100 MB | P0 | File plays in Instagram upload without re-encode warnings |
| RN-8 | Render | 480p preview first, full render on download | P1 | Preview ready ≤ 50% of full render time |
| SC-1 | Scoring | Style Match Score per dimension and overall | P0 | Shown as "Style Match", labelled as an internal similarity metric |
| RF-1 | Refine | "Make it more like the reference" | P0 | Produces new version; planner targets the lowest-scoring dimensions |
| RF-2 | Refine | Natural-language refinement box (English or Tanglish) | P0 | "captions bigger", "make it faster", "remove shake" change only the relevant plan fields |
| RF-3 | Refine | Version history V1…Vn per project | P0 | Any version can be re-downloaded until retention expires |
| LIB-1 | Library | Save references with name + emoji tag | P0 | Picking a saved reference skips re-analysis |
| LIB-2 | Library | Clients and Brand Profiles (agency) | P1 | Projects filterable by client |
| LIB-3 | Library | Client review link (view + approve, no login) | P1 | Link expires in 14 days; approval recorded |
| BIL-1 | Billing | Plans, checkout, credits, top-ups, invoices (section 4) | P0 | See section 4 |
| BIL-2 | Billing | Usage page per member and client | P0 | Credits match ledger to the credit |
| NT-1 | Notify | Email when render done, credits at 80%, payment failed | P0 | Sent within 1 min of event |
| ADM-1 | Admin | Internal admin: users, jobs, refunds, credit grants, abuse flags | P0 | All admin actions logged to audit table |
| LEG-1 | Legal | Upload attestation: user owns or has rights to the source; reference used for style analysis only | P0 | Checkbox stored with timestamp per upload |

### 3.2 Screens (MVP)

1. Marketing site: hero "Upload a reference. Upload your video. Let AI do the editing.", demo before/after, pricing, FAQ (English + Tanglish).
2. Auth: sign in, OTP, invite accept.
3. Dashboard: two drop zones (① Reference, ② Your Video), saved-reference picker, **✨ Create My Reel**.
4. Processing: "AI is studying your reference…" (8 analysis steps) then "Applying style to your video…" (8 render steps), percent bar.
5. Output: player, Style Match bars, Download, Regenerate, Make it more like reference, refine box, version tabs.
6. Projects list and project detail.
7. Reference library.
8. Clients + Brand Profiles (P1).
9. Billing: plan, credits, top-up, invoices, payment method. Usage page.
10. Workspace settings: members, roles.
11. Admin console (internal).

### 3.3 Later phases (design for, do not build)

- **Phase 2 — AI Video Agent:** upload a 20-minute video, AI finds best moments, proposes 10 Reel concepts, renders 10 Reels with captions, B-roll, music and CTA.
- **Phase 3 — Agency platform:** multi-client dashboards, approval workflows, bulk generation, white-label review links, API access.
- Other formats: YouTube Shorts, TikTok, 1:1, 16:9; 4K export; more Indian languages (Telugu, Malayalam, Kannada, Hindi).

## 4. Subscription model and billing

Replicut sells monthly and annual plans that each include a credit allowance; 1 credit = 1 rendered version of up to 60 seconds, so pricing tracks the real cost driver (render + AI per version). Prices below are launch proposals in INR, to be validated with 20 agency interviews before launch.

### 4.1 Plans

| Plan | Price / month (annual = 2 months free) | Credits / month | Seats | Max source length | Watermark | Saved references | Clients / Brand Profiles | Retention |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Free | ₹0 | 3 (one-time) | 1 | 60 s | Yes | 2 | — | 7 days |
| Creator | ₹999 | 20 | 1 | 90 s | No | 10 | — | 30 days |
| Pro | ₹2,499 | 60 | 2 | 3 min | No | 50 | 3 | 60 days |
| Agency | ₹7,999 | 200 | 5 (+₹999/seat) | 3 min | No | Unlimited | 25 | 90 days |
| Enterprise | Custom | Custom | Custom | 10 min (Phase 2) | No | Unlimited | Unlimited | Custom |

USD pricing for international cards: Creator $15, Pro $35, Agency $99.

### 4.2 Credit rules

- Credit cost of a version = ceil(output seconds ÷ 60). Reference analysis is free (it is cached and reused).
- Refinement re-renders cost 1 credit; "Make it more like reference" costs 1 credit. Free plan: 1 refinement per project.
- A failed or system-cancelled job refunds its credit automatically.
- Credits are reserved when a job is queued, captured when it completes, released on failure. Never decrement a balance directly; always write a ledger row.
- Monthly credits reset on the renewal date and do not roll over. Top-up packs (₹499 for 10, ₹1,999 for 50) expire after 12 months.
- Hard per-workspace safety cap of 3 concurrent jobs (Agency: 6) to protect GPU/CPU capacity.

### 4.3 Payment providers

Primary audience is Indian, so use **Razorpay Subscriptions** for INR (UPI AutoPay, cards, net banking, GST invoices) and **Stripe Billing** for international cards. Both sit behind one internal `BillingProvider` interface so the rest of the app only sees plans, subscriptions and invoices.

| Concern | Razorpay (India) | Stripe (international) |
| --- | --- | --- |
| Checkout | Razorpay Checkout with subscription\_id | Stripe Checkout Session, mode=subscription |
| Recurring | Subscriptions + UPI AutoPay mandates | Subscriptions |
| Top-ups | Orders (one-time) | Checkout mode=payment |
| Self-serve management | In-app billing page using Razorpay API | Stripe Customer Portal |
| Tax | 18% GST, GSTIN collected for B2B invoices | Stripe Tax |
| Webhooks | subscription.activated, charged, halted, cancelled; payment.failed; order.paid | checkout.session.completed, invoice.paid, invoice.payment\_failed, customer.subscription.updated/deleted |

### 4.4 Subscription state machine

`none → trialing (optional 7-day Pro trial) → active → past_due (payment failed, 7-day grace, generation still allowed) → suspended (read-only: view and download only) → cancelled`. `active → cancel_at_period_end → cancelled`. Upgrades apply immediately with prorated charge and immediate credit top-up to the new allowance; downgrades apply at the next renewal.

### 4.5 Billing implementation rules

1. Webhooks are the only source of truth for subscription state. The checkout redirect only shows a "processing" screen.
2. Verify every webhook signature; store the raw event in `billing_events` with a unique provider event id so retries are idempotent.
3. Entitlements (credits, seats, limits) are computed from the `plans` table, never hardcoded in UI code.
4. Nightly reconciliation job compares provider subscriptions to the database and alerts on drift.
5. Invoices: GST-compliant numbering series, PDF stored in Cloud Storage, emailed to the billing contact.

## 5. System architecture on Google Cloud

Everything runs serverless on GCP pay-as-you-go in region **asia-south1 (Mumbai)**: two request-serving Cloud Run services, three queue-driven Cloud Run worker services, Cloud SQL for state, and Cloud Storage for media. No video bytes pass through the API, and no rendering happens inside a request-serving service.

![System architecture on Google Cloud](diagrams/architecture.png)

The browser uploads straight to Cloud Storage with a signed URL; the api only records metadata and enqueues work, and each worker scales from zero on its own queue.

### 5.1 Components

| Component | GCP service | Config (MVP) | Responsibility |
| --- | --- | --- | --- |
| web | Cloud Run service | 1 vCPU, 512 MiB, min 0 (min 1 after launch), max 20 | Next.js SSR: marketing pages, app UI |
| api | Cloud Run service | 1 vCPU, 1 GiB, min 1, max 30, concurrency 80, timeout 3600 s for SSE | REST API, auth, signed URLs, billing webhooks, SSE progress, enqueue jobs |
| analyze-worker | Cloud Run service (private, Cloud Tasks push) | 4 vCPU, 8 GiB, concurrency 1, timeout 30 min, max 20 | ffprobe, scene detection, face tracking, color stats, beat/BPM, ASR call, frame sampling, OpenRouter vision calls |
| planner-worker | Cloud Run service (private) | 1 vCPU, 1 GiB, concurrency 10, timeout 10 min | OpenRouter reasoning calls: semantic mapping, EditPlan, refinements, validation |
| render-worker | Cloud Run service (private) | 8 vCPU, 16 GiB, concurrency 1, timeout 60 min, max 20 | FFmpeg + Remotion render, upload MP4 and thumbnail |
| Queues | Cloud Tasks | queues `analyze`, `plan`, `render`; max dispatches set per plan tier; retries 3 with backoff | Durable job dispatch with OIDC-authenticated push |
| Database | Cloud SQL for PostgreSQL 16 | Enterprise edition, 2 vCPU / 8 GB, 50 GB SSD auto-grow, private IP, daily backups + PITR 7 days; HA from 500 paying workspaces | System of record |
| Media | Cloud Storage | buckets `replicut-uploads`, `replicut-renders`, `replicut-assets`; uniform access, lifecycle deletes by plan retention | Source, reference, intermediate and final media |
| Edge | External HTTPS LB + Cloud CDN + Cloud Armor | Managed certs, WAF rules, per-IP rate limits | TLS, caching of static assets and renders, DDoS / bot protection |
| Secrets | Secret Manager | One secret per key, mounted as env at deploy | OpenRouter, Razorpay, Stripe, email, session keys |
| Images | Artifact Registry | One repo per environment | Container images |
| Scheduler | Cloud Scheduler | Cron → api internal endpoints | Credit resets, reconciliation, retention cleanup, stuck-job sweeper |
| Email | Resend (or SendGrid) | Domain with SPF, DKIM, DMARC | Transactional email |
| Observability | Cloud Logging, Monitoring, Trace, Error Reporting + Sentry | Structured JSON logs with `job_id`, `workspace_id` | Logs, metrics, alerts |

### 5.2 Job lifecycle

1. `POST /projects/:id/generations` checks entitlement, reserves credits, writes `generations` (status `queued`) and the first `jobs` row, enqueues to Cloud Tasks.
2. analyze-worker runs reference analysis only if no StyleDNA exists for the reference fingerprint, then source analysis → ContentDNA. Writes progress rows and `NOTIFY job_progress`.
3. planner-worker builds the EditPlan, validates it, stores it, enqueues render.
4. render-worker renders, uploads MP4, computes Style Match Score, marks generation `completed`, captures credits, sends email.
5. Any step fails 3 times → generation `failed`, credits released, user sees a retry button, Error Reporting alert.
6. Every job is idempotent on `job_id`: a redelivered task checks the row state first and exits if already done. A sweeper every 5 min re-enqueues jobs stuck in `running` past their timeout.

**Progress to the browser:** api holds one Server-Sent Events stream per open project, subscribed to Postgres `LISTEN job_progress`; falls back to polling `GET /generations/:id` every 3 s.

## 6. Tech stack and repository

One TypeScript monorepo plus one Python worker, sharing schemas generated from a single source, so StyleDNA, ContentDNA and EditPlan can never drift between services.

### 6.1 Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Language | TypeScript (Node 22 LTS) everywhere except the analyzer; Python 3.12 for CV/audio | Python owns the CV ecosystem; TS owns web and rendering |
| Frontend | Next.js (App Router), React, Tailwind CSS, shadcn/ui, TanStack Query | Fast to build, SSR for marketing SEO |
| i18n | next-intl with `en` and `ta-Latn` (Tanglish) message files, `ta` later | Tanglish-first copy |
| API | Fastify, Zod validation, OpenAPI generated from Zod | Typed contracts, fast |
| Auth | Better Auth (Google OAuth + email OTP) on Postgres | Self-hosted, no per-MAU fees |
| ORM / migrations | Drizzle ORM + drizzle-kit | SQL-first, typed |
| Queue client | @google-cloud/tasks | Native GCP, no Redis to run |
| Analyzer | FastAPI, FFmpeg 7, PySceneDetect, OpenCV, MediaPipe (face detection + landmarks), librosa (BPM, onsets, energy), scikit-learn (palette k-means) | Proven open-source CV/audio |
| ASR | Google Cloud Speech-to-Text V2, Chirp model, `ta-IN` with word timestamps; fallback faster-whisper large-v3 | Tamil + code-mixed speech; confirm in spike S2 |
| LLM / vision | OpenRouter via OpenAI-compatible SDK | One key, many models, fallbacks |
| Rendering | FFmpeg (cuts, crop, color LUT, audio mix, encode) + Remotion (captions, kinetic text, transitions, overlays) | FFmpeg for speed, Remotion for motion graphics |
| Fonts | Noto Sans Tamil, Noto Sans, Anton, Montserrat, Poppins (all OFL) | Correct Tamil shaping, licensed for commercial use |
| Payments | Razorpay + Stripe behind `BillingProvider` | INR + international |
| Email | Resend + React Email templates | Simple |
| Analytics | PostHog (product), Cloud Monitoring (system) | Funnels + feature flags |
| Errors | Sentry (web, api, workers) | Stack traces with release tags |
| IaC | Terraform (google provider), remote state in GCS | Reproducible environments |
| CI/CD | GitHub Actions + Workload Identity Federation → Artifact Registry → Cloud Run | No long-lived keys |
| Testing | Vitest, Playwright, pytest, k6, Testcontainers (Postgres) | Section 12 |

### 6.2 Repository layout

```text
replicut/
  apps/
    web/                 Next.js app (marketing + product UI)
    api/                 Fastify API, auth, billing, SSE, enqueue
    admin/               internal admin (Next.js, IAP-protected)
  workers/
    analyze/             Python FastAPI: reference + source analysis
    planner/             Node: OpenRouter planning, validation, refinement
    render/              Node: FFmpeg + Remotion renderer
  packages/
    schemas/             Zod: StyleDNA, ContentDNA, EditPlan, API DTOs (+ JSON Schema export → pydantic)
    db/                  Drizzle schema, migrations, seed
    ai/                  OpenRouter client, model router, prompt registry, cost meter
    billing/             BillingProvider, Razorpay + Stripe adapters
    effects/             Remotion compositions: captions, transitions, effects
    ui/                  shared components
    config/              eslint, tsconfig, tailwind presets
  infra/
    terraform/           envs/dev, envs/staging, envs/prod, modules/*
  tests/
    e2e/                 Playwright
    load/                k6
    golden/              reference/source video pairs + expected scores
  .github/workflows/     ci.yml, deploy.yml, nightly-eval.yml
```

Tooling: pnpm workspaces + Turborepo, uv for Python, Docker multi-stage builds, Renovate for dependency updates.

## 7. AI layer

Measure with code, judge with models: everything numeric (shot lengths, color, motion, beats, face position) is computed deterministically by the analyzer, and OpenRouter models are used only for what needs judgement (caption style, effect labels, story beats, the edit plan). This keeps cost per Reel low and stops models from inventing numbers.

### 7.1 Three AI engines

| Engine | Question it answers | Deterministic inputs (analyze-worker) | Model work (OpenRouter) | Output |
| --- | --- | --- | --- | --- |
| 1. Style Analyzer | How was the reference edited? | Shot boundaries, shot-length stats, cut rate, luma/chroma histograms, palette (k-means in Lab), contrast/saturation/temperature, face box per frame, zoom/shake from optical flow, flash from luma spikes, BPM/energy/onsets, OCR boxes of on-screen text | Vision model on 12–24 sampled frames + caption crops: caption style, typography, animation, transitions, effects, overall look; text model on transcript: story beats | StyleDNA |
| 2. Content Analyzer | What is in the user's video? | Transcript with word timestamps (ASR), silences, filler words, shots, faces, speaker framing, audio loudness | Text model: story beats (hook, problem, explanation, example, solution, CTA), key phrases to highlight, best-moment ranking; Tanglish caption rewrite in the chosen script | ContentDNA |
| 3. Edit Planner | How do I apply StyleDNA to ContentDNA? | Beat grid of chosen music, target duration, safe zones | Reasoning model with structured output: segments, crops, captions, effects, transitions, music, color | EditPlan |

### 7.2 OpenRouter integration

- One `AIService` in `packages/ai` calls `https://openrouter.ai/api/v1/chat/completions` with the OpenAI-compatible SDK, `HTTP-Referer` and `X-Title` headers set to the app.
- **Model router:** tasks map to roles, roles map to an ordered model list stored in the `ai_models` table (editable from admin, no redeploy).

| Role | Used for | Requirements | Candidate class (confirm current IDs on openrouter.ai/models) |
| --- | --- | --- | --- |
| `vision` | Frame + caption-crop analysis | Multi-image input, JSON output, low cost per image | Gemini Flash class; fallback GPT-4o-mini class |
| `reasoning` | EditPlan, semantic mapping | Strong structured output, long context, tool/JSON schema | Claude Sonnet class; fallback Gemini Pro class |
| `fast` | Refinement intent parsing, Tanglish caption rewriting, beat labelling | Cheap, low latency, good Tamil/Tanglish | Gemini Flash class; fallback Llama / Qwen class |
| `judge` | Nightly eval scoring of outputs | Vision, consistent | Different vendor from `reasoning` |

- Request `response_format` JSON schema where the model supports it; always validate with Zod; on failure retry once with the validation errors appended, then fall back to the next model in the list.
- Use OpenRouter `models` fallback array and `provider` preferences (data-collection deny) on every call; never send user PII, only media frames and transcript.
- Timeouts: 60 s vision, 120 s reasoning. Circuit breaker per model: 5 failures in 2 min removes it for 10 min.

### 7.3 Prompt management

Prompts live in `packages/ai/prompts/*.md` with a version id; every AI call logs `prompt_id@version`, model, tokens in/out, cost and latency to `ai_calls`. Changing a prompt requires the golden-set eval (section 12) to stay within 2 points of the current Style Match median. Prompts include the JSON Schema, 2 few-shot examples, and explicit rules (e.g. "never place a segment outside the source duration", "caption lines ≤ 3 words for kinetic-bold style").

### 7.4 Core schemas (abridged; full Zod in `packages/schemas`)

```json
// StyleDNA v1
{
  "version": 1,
  "visual": { "brightness": 0.72, "contrast": 0.81, "saturation": 0.68, "temperature": 0.63, "tint": 0.5,
              "palette": ["#1a1a1a", "#f4c542"], "grain": 0.1, "vignette": 0.2, "look": "warm-high-contrast", "lut3d": "gs://.../ref123.cube" },
  "composition": { "subjectPosition": "center", "faceCrop": "medium-close", "headroom": "low", "dynamicReframing": true },
  "editing": { "pace": "very-fast", "avgShotSec": 0.72, "shotSecP90": 1.4, "cutsPerMin": 62, "beatSynced": true, "speedRamps": false },
  "captions": { "enabled": true, "style": "kinetic-bold", "wordsPerLine": 2, "case": "upper", "font": "Anton",
                "position": "lower-center", "highlightKeywords": true, "highlightColor": "#f4c542", "animation": "pop" },
  "effects": [{ "type": "punchZoom", "perMin": 8, "intensity": 0.25 }, { "type": "shake", "perMin": 2, "intensity": 0.3 }],
  "transitions": [{ "type": "whip", "share": 0.3 }, { "type": "cut", "share": 0.6 }],
  "music": { "bpm": 126, "energy": "high", "mood": "aggressive", "duckUnderSpeech": true },
  "structure": [{ "beat": "hook", "share": 0.08 }, { "beat": "problem", "share": 0.12 }, { "beat": "cta", "share": 0.1 }],
  "confidence": { "captions": 0.9, "effects": 0.7 }
}

// ContentDNA v1
{ "version": 1, "durationSec": 48.2, "language": "ta-en",
  "transcript": [{ "w": "business", "s": 0.12, "e": 0.55 }],
  "shots": [{ "s": 0, "e": 12.4, "faceBoxes": "gs://.../faces.json" }],
  "beats": [{ "beat": "hook", "s": 0, "e": 4.8, "text": "Business start panna poringala?", "score": 0.92 }],
  "keyPhrases": ["3 mistakes"], "silences": [{ "s": 9.1, "e": 10.0 }] }

// EditPlan v1
{ "version": 1, "output": { "w": 1080, "h": 1920, "fps": 30 },
  "segments": [{ "src": "source", "in": 0.12, "out": 2.3, "speed": 1.0,
                 "crop": { "mode": "face", "scale": 1.15 },
                 "caption": { "lines": ["BUSINESS START", "PANNA PORINGALA?"], "highlight": ["START"], "style": "ref", "anim": "pop" },
                 "effects": [{ "type": "punchZoom", "at": 0.4, "intensity": 0.25 }],
                 "transitionOut": { "type": "whip", "dur": 0.2 } }],
  "color": { "lut3d": "gs://.../ref123.cube", "strength": 0.8 },
  "music": { "trackId": "lib_0421", "gainDb": -14, "duck": true, "beatAlign": true },
  "brand": { "logo": null, "cta": "DM US NOW" } }
```

**Plan validator** (code, after the model): segments inside source bounds and non-overlapping in output, total 7–90 s, captions inside the 1080×1920 safe zone (top 220 px and bottom 380 px kept clear for Instagram UI), every effect type exists in the effects library, intensity 0–1.

### 7.5 Refinement

A refinement prompt ("captions bigger", "konjam fast-aa pannunga") goes to the `fast` model, which returns a JSON Patch limited to whitelisted EditPlan paths. "Make it more like the reference" is not a prompt: the planner re-plans with the three lowest Style Match dimensions marked as priorities. Each refinement creates a new `generation` row (V2, V3…) linked to its parent.

### 7.6 Style Match Score

After render, the analyzer runs on the output and compares its StyleDNA with the reference's. Each dimension gets a similarity from 0 to 1: editing (shot-length distribution distance), pacing (cuts/min ratio), color (Lab palette + histogram distance), composition (face size and position), captions (style attribute match), effects (per-minute rate match). The overall score is a weighted sum:

```latex
\text{StyleMatch} = 100 \cdot \sum_{d} w_d \, s_d, \quad w = \{\text{editing } 0.2,\ \text{pacing } 0.2,\ \text{captions } 0.2,\ \text{color } 0.15,\ \text{composition } 0.15,\ \text{effects } 0.1\}
```

The UI labels it "Style Match" with a tooltip saying it is an internal similarity metric, not a claim the videos are identical. Weights are tuned against human ratings on the golden set.

### 7.7 Cost controls

- StyleDNA is cached by reference fingerprint (SHA-256 and perceptual hash) for the workspace; saved references never re-run analysis.
- Frames sent to vision are downscaled to 512 px on the long side; caption crops at 768 px; max 24 frames per reference, 12 per source.
- Per-generation AI budget: hard stop at ₹15 of model spend; per-workspace daily AI cap by plan; global daily cap with alert.
- Every call's cost (from OpenRouter usage in the response) is written to `ai_calls` and rolled up per generation for unit economics.

### 7.8 Copyright and content safeguards

- The reference is used to extract style parameters only. Its footage and audio are never placed into the output; the renderer can only read media from the `source` and the licensed music library.
- Music: user-uploaded (with attestation) or a licensed royalty-free library (e.g. a commercial library licence covering social use); the AI matches BPM/energy/mood, not the track.
- Reference files are deleted 7 days after analysis by default; StyleDNA (numbers and labels only) is kept.
- Upload attestation, abuse flags (nudity, violence via Cloud Vision SafeSearch on sampled frames), takedown email and process in the Terms.

## 8. Data model (Cloud SQL, PostgreSQL 16)

The workspace is the tenant: every business table carries `workspace_id`, every query filters by it, and Postgres row-level security enforces it as a second line of defence. Large JSON (StyleDNA, ContentDNA, EditPlan) lives in `jsonb` columns; media lives in Cloud Storage and only its path is stored.

### 8.1 Tables

| Table | Key columns | Notes |
| --- | --- | --- |
| `users` | id (uuid), email (unique, citext), name, avatar\_url, locale, caption\_script, created\_at | Better Auth also owns `sessions`, `accounts`, `verifications` |
| `workspaces` | id, name, slug, owner\_id → users, plan\_id → plans, billing\_country, gstin, created\_at | Tenant root |
| `memberships` | workspace\_id, user\_id, role (owner/admin/editor), PK(workspace\_id, user\_id) |  |
| `invitations` | id, workspace\_id, email, role, token\_hash, expires\_at, accepted\_at |  |
| `clients` | id, workspace\_id, name, archived\_at | Agency clients |
| `brand_profiles` | id, workspace\_id, client\_id, logo\_asset\_id, colors jsonb, caption\_font, default\_cta, default\_reference\_id |  |
| `assets` | id, workspace\_id, kind (reference/source/music/logo/render/thumbnail/lut), gcs\_path, bytes, duration\_sec, width, height, fps, sha256, phash, status, attested\_at, delete\_after | All media |
| `references` | id, workspace\_id, asset\_id, name, emoji, style\_dna\_id, saved bool | Library entries |
| `style_dnas` | id, workspace\_id, fingerprint (sha256), schema\_version, data jsonb, model\_versions jsonb, created\_at; UNIQUE(workspace\_id, fingerprint) | Cache key for reuse |
| `content_dnas` | id, workspace\_id, asset\_id, schema\_version, data jsonb |  |
| `projects` | id, workspace\_id, client\_id null, title, reference\_id, source\_asset\_id, created\_by, created\_at |  |
| `generations` | id, workspace\_id, project\_id, parent\_id null, version int, status (queued/analyzing/planning/rendering/completed/failed/cancelled), trigger (initial/regenerate/more\_like\_ref/prompt), prompt text, edit\_plan jsonb, style\_match jsonb, output\_asset\_id, preview\_asset\_id, credits\_reserved, error\_code, started\_at, completed\_at | One row per version |
| `jobs` | id, generation\_id, type (analyze\_ref/analyze\_src/plan/render/score), status, attempt, task\_name, progress int, step text, last\_error, locked\_until, created\_at, updated\_at | Idempotency + sweeper |
| `job_events` | id bigserial, job\_id, step, pct, at | Feeds SSE |
| `ai_models` | role, priority, model\_id, enabled, max\_cost\_per\_call | Router config |
| `ai_calls` | id, generation\_id, role, model\_id, prompt\_ref, tokens\_in, tokens\_out, cost\_usd, latency\_ms, ok, error | Cost tracking (partition monthly) |
| `music_tracks` | id, title, artist, licence, bpm, energy, mood, duration\_sec, gcs\_path | Licensed library |
| `plans` | id (free/creator/pro/agency), name, price\_inr, price\_usd, interval, credits, seats, max\_source\_sec, max\_concurrency, watermark, retention\_days, limits jsonb, razorpay\_plan\_id, stripe\_price\_id, active | Entitlements source |
| `subscriptions` | id, workspace\_id, provider (razorpay/stripe), provider\_sub\_id, plan\_id, status, current\_period\_start, current\_period\_end, cancel\_at\_period\_end |  |
| `credit_ledger` | id bigserial, workspace\_id, delta int, reason (grant/renewal/topup/reserve/capture/release/refund/admin), generation\_id, expires\_at, created\_at, idempotency\_key unique | Balance = SUM(delta) of unexpired rows |
| `invoices` | id, workspace\_id, provider, provider\_invoice\_id, number, amount, tax, currency, pdf\_gcs\_path, status, issued\_at | GST series |
| `billing_events` | id, provider, event\_id unique, type, payload jsonb, processed\_at | Webhook idempotency |
| `review_links` | id, generation\_id, token\_hash, expires\_at, approved\_at, approver\_name | P1 |
| `audit_log` | id, actor\_user\_id, workspace\_id, action, target, metadata jsonb, ip, at | Admin and billing actions |
| `feedback` | generation\_id, user\_id, rating (accept/reject), reason, at | Feeds the north-star metric |

### 8.2 Rules

- Primary keys are UUIDv7 (time-ordered) except high-volume append tables (bigserial).
- Indexes: `(workspace_id, created_at desc)` on projects, generations, assets; `(status, locked_until)` on jobs; `(workspace_id)` on credit\_ledger with a covering index on `delta, expires_at`.
- Credit operations run in one transaction with `SELECT … FOR UPDATE` on the workspace row to serialise reserve/capture.
- Migrations: drizzle-kit, forward-only, run by a Cloud Run Job before each deploy; every migration must be backward-compatible with the previous release (expand → migrate → contract).
- Connections: Cloud SQL Node/Python connectors over private IP with IAM database auth; pool size 10 per api instance, 2 per worker; consider PgBouncer (managed connection pooling) past 200 instances.
- Seed: plans, ai\_models, 50 music tracks, a demo workspace with 3 sample references.

## 9. API design

The api exposes a versioned REST API at `https://api.replicut.ai/v1` (domain to be confirmed), described by an OpenAPI 3.1 file generated from the Zod schemas. Browser calls authenticate with a session cookie; workers call internal endpoints with Google-signed OIDC tokens only.

### 9.1 Conventions

- JSON in and out; errors as RFC 9457 problem+json with a stable `code` (e.g. `INSUFFICIENT_CREDITS`, `SOURCE_TOO_LONG`).
- The active workspace is a path segment: `/v1/workspaces/:wid/...`; middleware checks membership and role.
- Every mutating request accepts an `Idempotency-Key` header (stored 24 h).
- Cursor pagination: `?cursor=&limit=` (max 50).
- Rate limits: 120 req/min per user, 10 generation creates/min per workspace; Cloud Armor adds per-IP limits.

### 9.2 Endpoints

| Method + path | Purpose | Role |
| --- | --- | --- |
| `POST /auth/*` | Better Auth routes: Google OAuth, email OTP, sign out | Public |
| `GET /me` | Current user, memberships | User |
| `POST /workspaces` · `GET/PATCH /workspaces/:wid` | Create / read / update workspace | Owner for PATCH |
| `GET/POST/DELETE /workspaces/:wid/members` · `POST /invitations/:token/accept` | Members and invites | Admin |
| `POST /workspaces/:wid/uploads` | Body: kind, filename, bytes, mime, attestation. Returns asset id + signed resumable upload URL (15 min) | Editor |
| `POST /workspaces/:wid/assets/:id/complete` | Marks upload done, triggers ffprobe validation | Editor |
| `GET /workspaces/:wid/assets/:id` | Status, metadata, signed read URL (10 min) | Editor |
| `GET/POST/PATCH/DELETE /workspaces/:wid/references` | Reference library | Editor |
| `GET/POST/PATCH /workspaces/:wid/clients` · `/brand-profiles` | Agency clients and brands (P1) | Editor |
| `POST /workspaces/:wid/projects` | Body: reference\_id or reference\_asset\_id, source\_asset\_id, client\_id? | Editor |
| `GET /workspaces/:wid/projects` · `/projects/:pid` | List / detail with versions | Editor |
| `POST /workspaces/:wid/projects/:pid/generations` | Body: trigger (initial / regenerate / more\_like\_ref / prompt), prompt?, parent\_id?. Reserves credits, returns 202 + generation | Editor |
| `GET /workspaces/:wid/generations/:gid` | Status, step, style\_match, URLs | Editor |
| `GET /workspaces/:wid/generations/:gid/events` | Server-Sent Events progress stream | Editor |
| `POST /workspaces/:wid/generations/:gid/cancel` | Cancel; releases credits | Editor |
| `POST /workspaces/:wid/generations/:gid/download` | Ensures full render, returns signed URL, logs download (north-star signal) | Editor |
| `POST /workspaces/:wid/generations/:gid/feedback` | Accept / reject + reason | Editor |
| `POST /workspaces/:wid/generations/:gid/review-links` | Client review link (P1) | Editor |
| `GET /workspaces/:wid/billing` | Plan, status, credit balance, renewal date | Owner, Admin |
| `POST /workspaces/:wid/billing/checkout` | Body: plan\_id, interval, provider. Returns Razorpay subscription\_id or Stripe Checkout URL | Owner |
| `POST /workspaces/:wid/billing/topups` | Credit pack purchase | Owner, Admin |
| `POST /workspaces/:wid/billing/cancel` · `/change-plan` · `GET /portal` | Self-serve management | Owner |
| `GET /workspaces/:wid/usage?from&to&group=member\|client` | Credit and Reel usage | Owner, Admin |
| `GET /workspaces/:wid/invoices` | Invoice list with PDF links | Owner, Admin |
| `GET /music?bpm&mood&energy` | Licensed library search | Editor |
| `POST /webhooks/razorpay` · `POST /webhooks/stripe` | Signature-verified billing webhooks | Provider |
| `POST /internal/jobs/:type` | Cloud Tasks push targets (on worker services) | OIDC: tasks service account |
| `POST /internal/cron/:name` | Credit renewal, reconcile, retention cleanup, stuck-job sweep | OIDC: scheduler service account |
| `GET /healthz` · `/readyz` | Liveness / readiness (DB ping) | Public |

### 9.3 SSE event shape

```json
{ "generationId": "0193…", "phase": "analyzing", "step": "detecting_cuts", "pct": 34, "label": { "en": "Detecting cuts", "ta-Latn": "Cuts kandupidikkirom" } }
```

Terminal events: `completed` (with output URLs and style\_match) or `failed` (with problem `code` and a user-facing message).

## 10. Security, privacy and compliance

The main risks are cross-tenant access to client footage, abuse of the paid render pipeline, and copyright claims, so controls focus on tenant isolation, least-privilege service accounts and clear content rules. India's DPDP Act 2023 is the governing privacy law for launch; GDPR basics apply to international users.

| Area | Control |
| --- | --- |
| Identity | Google OAuth + email OTP (no passwords to store); session cookies httpOnly, Secure, SameSite=Lax; CSRF token on mutating routes; 2FA optional for Owners (v1.1) |
| Authorisation | Role checks in api middleware; every query scoped by `workspace_id`; Postgres RLS policies as defence in depth; signed URLs scoped to one object, 10–15 min expiry |
| Service identity | One service account per Cloud Run service with only the roles it needs (e.g. render-worker: read uploads, write renders; no billing secrets); workers are private (ingress internal, IAM invoker = Cloud Tasks SA only) |
| Network | Cloud SQL private IP only; Serverless VPC Access / Direct VPC egress; Cloud Armor OWASP rules + rate limits; admin app behind Identity-Aware Proxy |
| Secrets | Secret Manager, rotated every 90 days; no secrets in images, env files or CI logs; GitHub → GCP via Workload Identity Federation |
| Data at rest / in transit | Google-managed encryption (CMEK optional for Enterprise); TLS 1.2+ everywhere |
| Media safety | Uploads validated with ffprobe in a sandboxed worker (no shell interpolation, fixed FFmpeg args, max duration/size, decode limits); SafeSearch screening on sampled frames |
| Webhooks | Signature verification (Razorpay HMAC, Stripe signing secret), replay window 5 min, idempotent processing |
| AI data | No PII in prompts; OpenRouter provider preference with data collection denied; prompts and outputs logged without user identifiers |
| Abuse | Per-plan concurrency and daily caps; disposable-email block for Free; device + IP heuristics on free signups; credit refunds limited to system failures |
| Privacy (DPDP / GDPR) | Privacy notice and consent at signup; data export and account deletion from settings (hard delete media within 30 days, ledger/invoices kept as required by tax law); data stored in asia-south1; sub-processor list (Google Cloud, OpenRouter + model providers, Razorpay, Stripe, Resend, PostHog, Sentry) |
| Retention | Reference media 7 days after analysis; source and renders per plan (7/30/60/90 days) via bucket lifecycle + DB sweeper; logs 30 days; backups 7 days PITR + 30 daily |
| Content rights | Upload attestation; Terms forbid uploading content without rights; takedown contact and 72-hour response process; reference audio/footage never reused |
| Audit | `audit_log` for admin, billing, role changes, deletions; Cloud Audit Logs for GCP admin activity |
| Appsec process | Dependabot/Renovate, `npm audit` + pip-audit + Trivy image scan in CI, OWASP ZAP baseline scan on staging weekly, third-party pentest before public launch |

**Legal documents needed before launch:** Terms of Service, Privacy Policy, Refund Policy (required by Razorpay), Acceptable Use Policy, Cookie notice, DPA template for agencies, GST registration and invoice format.

## 11. Infrastructure, environments and CI/CD

Three GCP projects (dev, staging, prod) are created by Terraform; GitHub Actions builds every service once per commit and promotes the same image digest from staging to prod after tests pass.

### 11.1 Environments

| Env | GCP project | Purpose | Data | Scale |
| --- | --- | --- | --- | --- |
| local | — | Developer machine: docker compose (Postgres 16, fake-gcs-server, Cloud Tasks emulator), `pnpm dev` | Seed data | — |
| dev | `replicut-dev` | Shared integration, PR preview services (tagged Cloud Run revisions) | Seed + test media | min instances 0, db-f1-micro class |
| staging | `replicut-staging` | Release candidate, E2E + load tests, Razorpay/Stripe test mode | Anonymised copies, golden set | Same shape as prod, smaller |
| prod | `replicut-prod` | Customers | Real | Section 5.1 sizing |

### 11.2 One-time setup from scratch

1. Create a GCP organisation (or use a billing account on pay-as-you-go), link billing, set a **budget with alerts** at 50%, 90%, 100% of the monthly target.
2. Create the three projects and enable APIs: `run`, `sqladmin`, `cloudtasks`, `cloudscheduler`, `secretmanager`, `artifactregistry`, `storage`, `compute`, `speech`, `vision`, `iam`, `iamcredentials`, `servicenetworking`, `monitoring`, `logging`, `cloudtrace`.
3. Bootstrap Terraform state bucket per project; apply `infra/terraform/envs/<env>`: VPC + private service access, Cloud SQL instance + database + IAM users, buckets with lifecycle rules + CORS for direct upload, Artifact Registry, service accounts and IAM bindings, Cloud Tasks queues, Scheduler jobs, Secret Manager secrets (empty), load balancer + certs + Cloud Armor policy, uptime checks and alert policies.
4. Configure Workload Identity Federation for the GitHub repo; grant the deploy service account `run.admin`, `iam.serviceAccountUser`, `artifactregistry.writer`.
5. Add secret values: OpenRouter API key, Razorpay key id/secret + webhook secret, Stripe secret + webhook secret, Resend key, Better Auth secret, Google OAuth client, Sentry DSN, PostHog key.
6. Domain: buy `replicut.ai` (or chosen domain), point `app.`, `api.` and apex to the load balancer IP, verify in Google, set SPF/DKIM/DMARC for email.
7. Razorpay: activate account (KYC, website with policies live), create plans matching the `plans` table, set webhook URL. Stripe: products/prices, webhook endpoint, Tax, Customer Portal.
8. OpenRouter: create org, add credit, set a monthly spending limit, create separate keys per environment.

### 11.3 CI/CD pipeline

1. **On pull request (`ci.yml`):** install with cache → lint (eslint, ruff) → typecheck (tsc, mypy) → unit tests (Vitest, pytest) → integration tests with Testcontainers Postgres → build Docker images → Trivy scan → deploy tagged preview revisions to dev → Playwright smoke against the preview URL. Required to merge.
2. **On merge to `main` (`deploy.yml`):** build once, push images tagged with git SHA → run DB migration Cloud Run Job on staging → deploy all services to staging with `--no-traffic`, then shift 100% → full Playwright E2E + golden-set render test (10 pairs) → k6 smoke load.
3. **Promote to prod (manual approval in a GitHub Environment):** migration job on prod → deploy the same digests with `--no-traffic` → canary 10% traffic for 15 min watching error rate and p95 latency → 100%. Workers deploy after api so the API understands new job types first.
4. **Rollback:** `gcloud run services update-traffic <svc> --to-revisions=<previous>=100` per service (one command in `scripts/rollback.sh`); migrations are expand-only so the old revision still works.
5. **Nightly (`nightly-eval.yml`):** golden-set eval (50 pairs) on staging; posts Style Match median, failure count and cost per Reel to Slack; fails if median drops by more than 2 points.

### 11.4 Container images

| Image | Base | Notable contents | Target size |
| --- | --- | --- | --- |
| web | node:22-slim | Next.js standalone output | < 250 MB |
| api | node:22-slim | Fastify bundle | < 200 MB |
| analyze-worker | python:3.12-slim | FFmpeg 7 static, OpenCV headless, MediaPipe, librosa | < 1.5 GB |
| planner-worker | node:22-slim | ai + schemas packages | < 200 MB |
| render-worker | node:22-bookworm | FFmpeg 7, Chromium (Remotion), Noto Sans Tamil + caption fonts, pre-bundled Remotion compositions | < 2 GB |

Cloud Run settings for workers: CPU always allocated during request, startup CPU boost on, second-generation execution environment, `/tmp` in-memory so memory size includes scratch video (render-worker 16 GiB). If renders of 3-minute sources exceed 10 minutes, evaluate Cloud Run with an NVIDIA L4 GPU for the analyzer (faster-whisper, tracking) as a v1.1 option.

## 12. Testing strategy

Normal software tests prove the app works; the golden-set evaluation proves the AI works. Both gate every release, and a fall in Style Match or acceptance rate is treated as a failing build.

| Layer | Tool | What it covers | Gate |
| --- | --- | --- | --- |
| Unit | Vitest, pytest | Schemas, plan validator, credit math, entitlement rules, effect parameter mapping, color math, beat detection helpers | 80% line coverage on `packages/*` and workers; 100% on credit ledger and billing state machine |
| Contract | Zod ↔ pydantic generated schemas, OpenAPI diff | StyleDNA/ContentDNA/EditPlan identical across Node and Python; no breaking API changes without version bump | CI fails on drift |
| Integration | Testcontainers Postgres, fake-gcs-server, Cloud Tasks emulator, mocked OpenRouter (recorded fixtures) | Upload → analyze → plan → render on 3 tiny clips; webhook processing with real signed sample payloads; RLS isolation | Every PR |
| Renderer | Snapshot tests: render 2 s clips per effect, compare frames with SSIM ≥ 0.98 to approved frames | Captions (Tamil glyph shaping), transitions, color LUT, crop | Every PR touching `effects` or render |
| E2E | Playwright (Chromium + mobile Safari viewport) | Signup, upload, create Reel, refine, download, checkout in Razorpay/Stripe test mode, cancel, invite member, role limits | Staging, before prod promote |
| AI golden set | 50 reference/source pairs across 6 styles (talking head, fitness, jewellery/product, food, education, beat-sync) with human-rated targets | Style Match median, per-dimension scores, plan validity rate, cost per Reel, latency | Nightly + before prompt/model changes; median drop > 2 points blocks |
| Tanglish ASR | 100 labelled clips (Chennai, Madurai, Coimbatore accents, code-mixed) | WER, caption timing error | WER ≤ 20%, timing error ≤ 120 ms |
| Load | k6 + synthetic job injector | 200 concurrent users on api; 50 concurrent renders; queue drain time; Cloud SQL connections | p95 api < 300 ms; no job lost; error rate < 1% |
| Chaos / failure | Kill worker mid-job, OpenRouter 5xx injection, duplicated Cloud Tasks delivery, webhook retries | Idempotency, credit release, fallback models | No double charge, no stuck job after sweeper |
| Security | ZAP baseline, Trivy, dependency audit, manual pentest | OWASP Top 10, tenant isolation, signed URL scope | No high findings open at launch |
| Accessibility | axe-core in Playwright | WCAG 2.1 AA on main flows | No serious violations |
| UAT / beta | 10 agencies + 30 creators in closed beta for 4 weeks | Real-world acceptance, pricing, Tanglish UX copy | North-star ≥ 60% in final beta week |

**Beta feedback loop:** in-app thumbs up/down with reason on every version, weekly calls with 5 agencies, PostHog session recordings (with consent), and a #beta WhatsApp group for fast Tanglish feedback.

## 13. Observability, SLOs and operations

Four SLOs define "working" for customers; each has an alert, a dashboard tile and a runbook entry.

| SLO | Target (30-day window) | Measured by | Alert |
| --- | --- | --- | --- |
| API availability | 99.5% of requests non-5xx | LB request logs | Burn rate 2% in 1 h → page |
| Generation success | 97% of started generations complete | `generations` status | < 95% over 1 h → page |
| Time to first preview | p90 ≤ 8 min for ≤ 60 s source | `completed_at - created_at` | p90 > 12 min over 1 h → page |
| Webhook processing | 99.9% processed within 5 min | `billing_events.processed_at` | Any unprocessed > 15 min → page |

**Telemetry:** structured JSON logs with `trace_id`, `workspace_id`, `generation_id`, `job_id`; OpenTelemetry traces from api through Cloud Tasks to workers (trace context passed in task headers); custom metrics for queue depth, job duration by type, AI cost per generation, credits consumed, render seconds per output second.

**Dashboards:** (1) System: Cloud Run instances, latency, errors, Cloud SQL CPU/connections/storage. (2) Pipeline: queue depth, job durations, failure codes, fallback-model rate. (3) Business: signups, activations, generations, downloads, acceptance rate, MRR, AI spend vs revenue (PostHog + BigQuery export of billing and ai\_calls).

**Alerts also on:** OpenRouter spend > 120% of daily forecast, GCP budget thresholds, Cloud SQL storage > 80%, failed backups, certificate expiry < 14 days, error spike after deploy.

### 13.1 Runbook (first entries)

| Symptom | First checks | Action |
| --- | --- | --- |
| Jobs stuck in `queued` | Cloud Tasks queue paused? Worker max instances reached? | Resume queue; raise max instances; check quota (CPU per region) |
| Spike in plan failures | `ai_calls` errors by model | Disable model in `ai_models`; fallback takes over |
| Renders failing | Error Reporting stack, FFmpeg stderr in logs | Roll back render-worker revision; refund credits via admin bulk action |
| Payment marked paid but plan not active | `billing_events` for the event id | Re-run processing from admin; run reconcile job |
| Cost spike | Cost per generation dashboard | Lower per-generation AI cap; check for retry loops |
| Bad deploy | Error rate after release | `scripts/rollback.sh <service>` |

**On-call:** founder-led rotation at launch, PagerDuty or Google Cloud alerting to phone, status page (e.g. Better Stack) with incident updates in English and Tanglish. Post-incident review within 48 hours for any page.

## 14. Cost estimate and unit economics

A first-version 60-second Reel costs roughly $0.26 (about ₹22) in variable cost, and the platform's fixed GCP baseline is roughly $350/month (about ₹30,000) across all three environments. All figures are **approximate**, based on public list prices as remembered, not looked up for this doc, at ₹85 = $1. Re-check them in the GCP pricing calculator and on OpenRouter before setting final prices.

### 14.1 Variable cost per first version (60 s output, 60 s source)

| Item | Assumption | Approx. cost (USD) |
| --- | --- | --- |
| OpenRouter models | Vision on 36 frames (Flash class) + plan (\~20k in / 4k out, Sonnet class) + small fast calls | 0.15 |
| render-worker | 8 vCPU, 16 GiB, \~4 min | 0.056 |
| analyze-worker | 4 vCPU, 8 GiB, \~2 min source + \~1 min output scoring (reference cached) | 0.021 |
| Speech-to-Text | \~1 min audio | 0.016 |
| Egress + storage | \~100 MB download via CDN, 30-day storage | 0.015 |
| **Total** |  | **~~0.26 (~~₹22)** |

A refinement version reuses analysis and uses the `fast` model, so it costs about $0.09 (\~₹8). A new uncached reference adds about $0.04.

### 14.2 Fixed monthly baseline

| Item | Approx. USD / month |
| --- | --- |
| Cloud SQL prod (2 vCPU, 8 GB, 50 GB SSD, no HA) | 120 |
| api + web min instances (prod) | 80 |
| Load balancer, Cloud Armor, CDN base | 35 |
| Logging, monitoring, Secret Manager, Tasks, Scheduler | 30 |
| Staging + dev (small SQL, scale to zero) | 70 |
| Resend, status page, misc SaaS (free tiers for Sentry/PostHog at start) | 20 |
| **Total** | **\~350** |

Cloud SQL HA (from about 500 paying workspaces) adds roughly $120/month.

### 14.3 Unit economics by plan

| Plan | Price (₹) | Credits | Revenue / credit (₹) | Cost at 100% usage, 50% refinements (₹) | Gross margin at 100% usage | Gross margin at 60% usage |
| --- | --- | --- | --- | --- | --- | --- |
| Creator | 999 | 20 | 50 | 300 | 70% | 82% |
| Pro | 2,499 | 60 | 42 | 900 | 64% | 78% |
| Agency | 7,999 | 200 | 40 | 3,000 | 62% | 77% |

Cost column = credits × the average of ₹22 (first version) and ₹8 (refinement). Payment fees (about 2% Razorpay, about 3–4% Stripe international) and 18% GST (collected on top of price, not margin) are excluded. Free-plan cost (3 credits ≈ ₹66 per signup) is a marketing cost: cap free signups per day and require email verification.

**Break-even on infrastructure:** about 15 to 20 Pro-equivalent subscriptions cover the \~₹30,000 fixed baseline; salaries and marketing are outside this estimate.

**Cost levers if margins slip:** cheaper planning model for simple styles, 480p preview with full render only on download, shorter frame sampling, moving the vision role to a cheaper model, committed-use discounts on Cloud SQL after 6 months.

## 15. Delivery plan and launch

The plan reaches public launch on Apr 20, 2027, about 19 weeks after a Dec 7, 2026 kickoff. It assumes a team of 2 full-stack engineers, 1 video/ML engineer, a part-time designer and the founder as product owner, with Claude Code doing much of the implementation. Each phase ends at a go/no-go gate, so a failed spike stops spending early.

![Delivery timeline](diagrams/delivery-timeline.png)

The core AI pipeline is the longest phase and the main schedule risk; product UI work starts in parallel from week 7.

### 15.1 Phases and gates

| Phase | Weeks | Deliverables | Gate (criteria to pass) |
| --- | --- | --- | --- |
| 0. Foundations and spikes | 1–3 | Monorepo, Terraform dev/staging, auth, workspaces, direct upload, CI. Spikes: S1 StyleDNA from 10 references; S2 Tanglish ASR on 30 clips; S3 Remotion + FFmpeg 60 s render on Cloud Run | **G1:** StyleDNA judged accurate on ≥ 7 of 10 references; Tanglish WER ≤ 25%; 60 s render ≤ 6 min |
| 1. Core AI pipeline | 4–9 | Reference + source analyzers, OpenRouter router, planner + validator, renderer with 12 effects, captions (Latin + Tamil), color match, music library + ducking, Style Match Score, golden set v1 (30 pairs) | **G2:** end-to-end on golden set; median Style Match ≥ 70; plan validity ≥ 98% |
| 2. Product UI and billing | 7–13 | Dashboard, processing and output screens, refinement, versions, reference library, Razorpay + Stripe, credit ledger, usage page, emails, admin console, marketing site + legal pages | Internal dogfood: team makes 100 Reels |
| 3. Hardening | 14–15 | Load and chaos tests, pentest, alerts, runbook, prod environment, backups restore drill | **G3:** generation success ≥ 95%; no high security findings; restore drill < 1 h |
| 4. Closed beta | 16–19 | 10 agencies + 30 creators, weekly releases, pricing validation, Tanglish copy pass | **G4:** north-star ≥ 60% in final week; ≥ 10 beta users convert to paid |
| Launch | 20 | Public launch, Product Hunt + Instagram/YouTube creator campaign in Tamil | — |
| 5. v1.1 | 20–25 | Clients + Brand Profiles, review links, 480p fast preview, 2FA, annual plans | Agency retention month 2 ≥ 85% |

### 15.2 Launch checklist

- [ ] Prod Terraform applied; Cloud SQL HA decision made; backups and PITR verified by a restore
- [ ] Razorpay live mode activated (KYC, website policies live), plans created, live webhook verified with a ₹1 test
- [ ] Stripe live mode, Tax, Customer Portal configured
- [ ] OpenRouter production key with monthly spend limit; fallback models tested
- [ ] GCP budget alerts and per-generation AI caps on
- [ ] Domain, TLS, SPF/DKIM/DMARC; transactional emails land in Gmail inbox
- [ ] Terms, Privacy, Refund, Acceptable Use, Cookie pages live (English + Tanglish summaries)
- [ ] Pentest findings closed; Cloud Armor rules on; admin behind IAP
- [ ] Dashboards, alerts and on-call rota live; status page up
- [ ] Golden-set median at or above G2 level on the release build
- [ ] Support inbox + WhatsApp Business number; canned Tanglish replies
- [ ] Launch assets: demo Reels (before/after), 60 s explainer, pricing FAQ
- [ ] Rollback rehearsed on staging

### 15.3 After launch (first 90 days)

- Weekly: north-star, cost per Reel, churn, top failure codes; one prompt/model improvement per week gated by the golden set.
- Expand the golden set to 100 pairs from consented beta data.
- Start Phase 2 discovery (long video → 10 Reels agent) once north-star ≥ 70% for 4 straight weeks.

## 16. Risks, open questions and appendix

The biggest risk is quality: if outputs do not feel like the reference, nothing else matters. That is why spikes and the golden set come before UI polish.

### 16.1 Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Style replication feels generic | High | High | Deterministic measurement first, model judgement second; golden set with human ratings; G1/G2 gates; "more like reference" targets weakest dimensions |
| Tanglish ASR accuracy too low | Medium | High | Spike S2 compares Chirp vs faster-whisper; allow caption edit in refine box ("fix word X to Y"); custom vocabulary per workspace |
| Render time too slow on CPU | Medium | Medium | 480p preview first; parallel segment rendering; GPU option for analyzer; cap source at 3 min |
| AI cost overruns | Medium | High | StyleDNA cache, per-generation and daily caps, cost dashboard, cheaper fallback models |
| Copyright / platform complaints | Medium | Medium | Never reuse reference media/audio, licensed music only, attestation, takedown process |
| Model or API changes on OpenRouter | Medium | Medium | Role-based router in DB, fallbacks, golden-set check before switching |
| Remotion licensing cost | Low | Low | Remotion requires a paid company licence above a small team size; budget it or replace with FFmpeg drawtext + ASS subtitles for captions |
| Razorpay activation delays | Medium | Medium | Apply in week 2 with policies live; Stripe as backup |
| Cloud Run quota limits at peak | Low | Medium | Request CPU/instance quota increase in asia-south1 before launch; per-plan concurrency limits |

### 16.2 Open questions

- [ ] Final product name and domain (Replicut AI vs alternatives); trademark search.
- [ ] Validate prices with 20 agency interviews; confirm credit = 60 s rule.
- [ ] Which licensed music library (cost per track vs subscription)?
- [ ] Free plan: 3 credits with watermark, or 7-day Pro trial with card?
- [ ] Caption default script per persona: Latin Tanglish, Tamil script or mixed?
- [ ] Store user source videos longer than 90 days for agencies (paid add-on)?
- [ ] Do we need an Enterprise SSO/DPA path at launch or only on request?

### 16.3 Recommended build order for Claude Code

1. Scaffold monorepo, schemas package (StyleDNA, ContentDNA, EditPlan in Zod), db package with migrations and seed.
2. Terraform dev environment; deploy a hello-world for each of the 5 services through CI.
3. Auth, workspaces, signed-URL upload, ffprobe validation.
4. Analyzer: deterministic measurements first, then OpenRouter vision; write StyleDNA for 10 references and review by hand.
5. Renderer: hand-written EditPlans → MP4 (cuts, crop, captions, color, music), effect library with snapshot tests.
6. Planner: model router, prompts, validator; connect analyzer → planner → renderer via Cloud Tasks.
7. Style Match Score and golden-set runner.
8. Product UI: dashboard, processing (SSE), output, refinement, versions, library.
9. Billing: plans, credit ledger, Razorpay, Stripe, webhooks, usage, invoices.
10. Admin, emails, observability, hardening, staging/prod Terraform, launch checklist.

### 16.4 Glossary

| Term | Meaning |
| --- | --- |
| StyleDNA | Structured description of how a reference video is edited (visual, composition, pacing, captions, effects, transitions, music, structure) |
| ContentDNA | Structured description of the user's video (transcript, shots, faces, story beats, key phrases) |
| EditPlan | Machine-executable JSON the renderer follows to build the Reel |
| Semantic timeline | Story beats (hook, problem, explanation, example, solution, CTA) used to map reference style onto user content |
| Style Match Score | Internal 0–100 similarity between output and reference styles |
| Credit | 1 rendered version of up to 60 s of output |
| Generation / version | One render of a project (V1, V2, …) |

### Sources

- Product idea: the founder's ChatGPT product-direction conversation, Replicut AI ([shared chat](https://chatgpt.com/s/t_6b09754eb9608191bb2ba341fb99d3bb)).
- Prices and service limits in this document are from general knowledge, not looked up for this draft; verify in the Google Cloud pricing calculator, OpenRouter model pages, and Razorpay/Stripe pricing pages before committing.
