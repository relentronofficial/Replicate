import type { Database } from './client.js';
import { aiModels, users, workspaces } from './schema.js';

/** The single local user and workspace of the lean MVP (no sign-up; see CLAUDE.md). */
export const LOCAL_USER_ID = '01936b2a-0000-7000-8000-000000000001';
export const LOCAL_WORKSPACE_ID = '01936b2a-0000-7000-8000-000000000002';

/**
 * Model router defaults (PRD 7.2). These IDs are starting points only: confirm current IDs on
 * openrouter.ai/models when the AI layer is built (roadmap task 9); rows are editable in the DB.
 */
export const DEFAULT_AI_MODELS = [
  { role: 'vision', priority: 1, modelId: 'google/gemini-2.5-flash' },
  { role: 'vision', priority: 2, modelId: 'openai/gpt-4o-mini' },
  { role: 'reasoning', priority: 1, modelId: 'anthropic/claude-sonnet-4.5' },
  { role: 'reasoning', priority: 2, modelId: 'google/gemini-2.5-pro' },
  { role: 'fast', priority: 1, modelId: 'google/gemini-2.5-flash' },
  { role: 'fast', priority: 2, modelId: 'qwen/qwen-2.5-72b-instruct' },
  { role: 'judge', priority: 1, modelId: 'openai/gpt-4o' },
] as const;

/**
 * Inserts the local user, workspace and model router rows. Idempotent: existing rows are left as
 * they are, so edits made in the DB survive a re-seed.
 *
 * Music tracks are not seeded: the licensed library is still an open question (PRD 16.2).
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
