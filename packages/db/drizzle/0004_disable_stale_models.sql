-- The first seeded model IDs are no longer served by OpenRouter (e.g. google/gemini-2.5-pro: 404
-- "no longer available"). Disable them where they were seeded; the seed adds the current routes.
UPDATE "ai_models" SET "enabled" = false
WHERE "model_id" IN (
  'google/gemini-2.5-flash',
  'openai/gpt-4o-mini',
  'anthropic/claude-sonnet-4.5',
  'google/gemini-2.5-pro',
  'qwen/qwen-2.5-72b-instruct',
  'openai/gpt-4o'
);
