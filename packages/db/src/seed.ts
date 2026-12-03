import type { Database } from './client.js';
import { aiModels, users, workspaces } from './schema.js';

/** The single local user and workspace of the lean MVP (no sign-up; see CLAUDE.md). */
export const LOCAL_USER_ID = '01936b2a-0000-7000-8000-000000000001';
export const LOCAL_WORKSPACE_ID = '01936b2a-0000-7000-8000-000000000002';

/**
 * Model router defaults (PRD 7.2), checked against the OpenRouter catalogue on 2026-12-01 (the
 * Model evaluation workflow's catalog job lists it). Rows stay editable in the DB.
 */
export const DEFAULT_AI_MODELS = [
  // Watches the whole reference with audio (engine 1). Picked by the decomposition eval.
  { role: 'video', priority: 1, modelId: 'google/gemini-3.1-pro-preview' },
  { role: 'video', priority: 2, modelId: 'google/gemini-3.8-flash' },
  { role: 'video', priority: 3, modelId: 'qwen/qwen3.8-max-prime' },
  // Draws stickers and illustrations without watermarks (engine 4).
  { role: 'image', priority: 1, modelId: 'google/gemini-3-pro-image' },
  { role: 'image', priority: 2, modelId: 'google/gemini-3.1-flash-image' },
  // Composes background music in the reference's style (engine 7): 30 s clips, then full songs.
  { role: 'music', priority: 1, modelId: 'google/lyria-3-clip-preview' },
  { role: 'music', priority: 2, modelId: 'google/lyria-3-pro-preview' },
  { role: 'vision', priority: 1, modelId: 'google/gemini-3.8-flash' },
  { role: 'vision', priority: 2, modelId: 'anthropic/claude-haiku-5.5' },
  { role: 'reasoning', priority: 1, modelId: 'anthropic/claude-sonnet-5.5' },
  { role: 'reasoning', priority: 2, modelId: 'openai/gpt-6.1-terra' },
  { role: 'fast', priority: 1, modelId: 'google/gemini-3.5-flash-lite' },
  { role: 'fast', priority: 2, modelId: 'anthropic/claude-haiku-5.5' },
  // A different vendor from the reasoning model (PRD 7.2).
  { role: 'judge', priority: 1, modelId: 'openai/gpt-6.1-terra' },
] as const;

/**
 * Inserts the local user, workspace and model router rows. Idempotent: existing rows are left as
 * they are, so edits made in the DB survive a re-seed.
 *
 * Music tracks are not seeded: the library holds the creator's uploads and generated tracks.
 */
export async function seed(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({ id: LOCAL_USER_ID, email: 'local@replicut.dev', name: 'Local user' })
      .onConflictDoNothing();
    await tx
      .insert(workspaces)
      .values({ id: LOCAL_WORKSPACE_ID, name: 'Local', slug: 'local', ownerId: LOCAL_USER_ID })
      .onConflictDoNothing();
    await tx
      .insert(aiModels)
      .values(DEFAULT_AI_MODELS.map((m) => ({ ...m })))
      .onConflictDoNothing();
  });
}
