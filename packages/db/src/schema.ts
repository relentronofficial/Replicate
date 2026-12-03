/**
 * Drizzle schema for the lean MVP: the subset of PRD 8.1 that the Reel flow needs.
 *
 * Deferred tables (memberships, invitations, clients, brand_profiles, plans, subscriptions,
 * credit_ledger, invoices, billing_events, review_links, audit_log, feedback) are added when
 * their roadmap tasks land. Every business table carries `workspace_id` so multi-tenancy can be
 * switched on without reshaping data.
 */
import type {
  ContentDNA,
  EditPlan,
  MusicChoice,
  ReferenceTimeline,
  StyleDNA,
} from '@replicut/schemas';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { uuidv7 } from 'uuidv7';

/** A sampled frame kept for the vision model: time in the video and its storage path. */
export interface StoredFrame {
  t: number;
  gcsPath: string;
}

/** UUIDv7 (time-ordered) primary key, generated in the app (PRD 8.2). */
const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const workspaceId = () =>
  uuid()
    .notNull()
    .references(() => workspaces.id);

export const captionScript = pgEnum('caption_script', ['latn', 'taml', 'mixed']);
export const assetKind = pgEnum('asset_kind', [
  'reference',
  'source',
  'music',
  'logo',
  'render',
  'thumbnail',
  'lut',
]);
export const assetStatus = pgEnum('asset_status', [
  'pending_upload',
  'uploaded',
  'ready',
  'rejected',
]);
export const generationStatus = pgEnum('generation_status', [
  'queued',
  'analyzing',
  'planning',
  'rendering',
  'completed',
  'failed',
  'cancelled',
]);
export const generationTrigger = pgEnum('generation_trigger', [
  'initial',
  'regenerate',
  'more_like_ref',
  'prompt',
]);
export const jobType = pgEnum('job_type', [
  'analyze_ref',
  'analyze_src',
  'plan',
  'render',
  'score',
]);
export const jobStatus = pgEnum('job_status', ['queued', 'running', 'succeeded', 'failed']);
export const aiRole = pgEnum('ai_role', [
  'vision',
  'reasoning',
  'fast',
  'judge',
  'video',
  'image',
  'music',
]);
export const musicEnergy = pgEnum('music_energy', ['low', 'medium', 'high']);

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text().notNull(),
    name: text(),
    avatarUrl: text(),
    locale: text().notNull().default('en'),
    captionScript: captionScript().notNull().default('latn'),
    createdAt: createdAt(),
  },
  // Case-insensitive uniqueness without the citext extension.
  (t) => [uniqueIndex('users_email_lower_key').on(sql`lower(${t.email})`)],
);

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  ownerId: uuid()
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
});

export const assets = pgTable(
  'assets',
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: assetKind().notNull(),
    gcsPath: text().notNull(),
    bytes: bigint({ mode: 'number' }),
    durationSec: real(),
    width: integer(),
    height: integer(),
    fps: real(),
    sha256: text(),
    phash: text(),
    status: assetStatus().notNull().default('pending_upload'),
    /** Problem code when validation rejected the upload (e.g. SOURCE_TOO_LONG). */
    rejectionCode: text(),
    attestedAt: timestamp({ withTimezone: true }),
    deleteAfter: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt.desc())],
);

export const styleDnas = pgTable(
  'style_dnas',
  {
    id: id(),
    workspaceId: workspaceId(),
    /** SHA-256 of the reference file; cache key for reuse (PRD UP-3). */
    fingerprint: text().notNull(),
    schemaVersion: integer().notNull(),
    data: jsonb().$type<StyleDNA>().notNull(),
    modelVersions: jsonb().$type<Record<string, string>>(),
    /** Frames sampled for the vision model, stored in the assets bucket. */
    frames: jsonb().$type<StoredFrame[]>().notNull().default([]),
    /** True once the vision pass has filled the judgement fields (captions, labels, mood). */
    judged: boolean().notNull().default(false),
    /** Every edit event in the reference, from the video model (engine 1); null until decomposed. */
    timeline: jsonb().$type<ReferenceTimeline>(),
    createdAt: createdAt(),
  },
  (t) => [unique('style_dnas_workspace_fingerprint_key').on(t.workspaceId, t.fingerprint)],
);

export const references = pgTable('references', {
  id: id(),
  workspaceId: workspaceId(),
  assetId: uuid()
    .notNull()
    .references(() => assets.id),
  name: text(),
  emoji: text(),
  styleDnaId: uuid().references(() => styleDnas.id),
  saved: boolean().notNull().default(false),
  createdAt: createdAt(),
});

export const contentDnas = pgTable('content_dnas', {
  id: id(),
  workspaceId: workspaceId(),
  assetId: uuid()
    .notNull()
    .references(() => assets.id),
  schemaVersion: integer().notNull(),
  data: jsonb().$type<ContentDNA>().notNull(),
  frames: jsonb().$type<StoredFrame[]>().notNull().default([]),
  /** gs:// URI of the subject matte (engine 3); null when the source shows no person. */
  mattePath: text(),
  /** False for rows analysed before engine 3: the source is analysed again for its matte. */
  matteChecked: boolean().notNull().default(false),
  createdAt: createdAt(),
});

export const projects = pgTable(
  'projects',
  {
    id: id(),
    workspaceId: workspaceId(),
    title: text(),
    referenceId: uuid()
      .notNull()
      .references(() => references.id),
    sourceAssetId: uuid()
      .notNull()
      .references(() => assets.id),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    /** Instagram handle for the follow card, without the @; null shows no follow card. */
    instagramHandle: text(),
    /** Background music choice (engine 7); see MusicChoice. */
    music: jsonb().$type<MusicChoice>().notNull().default({ mode: 'match' }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt.desc())],
);

export const generations = pgTable(
  'generations',
  {
    id: id(),
    workspaceId: workspaceId(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id),
    parentId: uuid(),
    version: integer().notNull(),
    status: generationStatus().notNull().default('queued'),
    trigger: generationTrigger().notNull().default('initial'),
    prompt: text(),
    editPlan: jsonb().$type<EditPlan>(),
    styleMatch: jsonb().$type<Record<string, number>>(),
    outputAssetId: uuid().references(() => assets.id),
    previewAssetId: uuid().references(() => assets.id),
    errorCode: text(),
    startedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt.desc()),
    unique('generations_project_version_key').on(t.projectId, t.version),
  ],
);

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    generationId: uuid()
      .notNull()
      .references(() => generations.id),
    type: jobType().notNull(),
    status: jobStatus().notNull().default('queued'),
    attempt: integer().notNull().default(0),
    progress: integer().notNull().default(0),
    step: text(),
    lastError: text(),
    lockedUntil: timestamp({ withTimezone: true }),
    /** Not delivered before this time; pushed back after a failure (retry backoff). */
    runAfter: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index().on(t.status, t.lockedUntil), index().on(t.status, t.runAfter)],
);

export const jobEvents = pgTable(
  'job_events',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    jobId: uuid()
      .notNull()
      .references(() => jobs.id),
    step: text().notNull(),
    pct: integer().notNull(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.jobId, t.id)],
);

export const aiModels = pgTable(
  'ai_models',
  {
    role: aiRole().notNull(),
    /** Lower runs first; the router falls back in priority order (PRD 7.2). */
    priority: integer().notNull(),
    modelId: text().notNull(),
    enabled: boolean().notNull().default(true),
    maxCostPerCall: numeric({ precision: 10, scale: 4 }),
  },
  (t) => [primaryKey({ columns: [t.role, t.modelId] })],
);

export const aiCalls = pgTable(
  'ai_calls',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    generationId: uuid().references(() => generations.id),
    role: aiRole().notNull(),
    modelId: text().notNull(),
    /** `prompt_id@version` (PRD 7.3). */
    promptRef: text().notNull(),
    tokensIn: integer(),
    tokensOut: integer(),
    costUsd: numeric({ precision: 12, scale: 6 }),
    latencyMs: integer(),
    ok: boolean().notNull(),
    error: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.generationId)],
);

/** `upload`: the creator's own file (rights confirmed at upload); `generated`: composed for them. */
export const musicSource = pgEnum('music_source', ['upload', 'generated']);

export const musicTracks = pgTable('music_tracks', {
  id: id(),
  workspaceId: workspaceId(),
  source: musicSource().notNull(),
  title: text().notNull(),
  artist: text(),
  licence: text().notNull(),
  bpm: real(),
  energy: musicEnergy(),
  mood: text(),
  durationSec: real(),
  gcsPath: text().notNull(),
  createdAt: createdAt(),
});
