/**
 * Compares video models on one reference (engine 1). Prints structure only: per model, whether it
 * worked, cost, latency, event count and events per technique; never on-screen text,
 * descriptions or speech (the demo's logs are public).
 *
 *   node dist/eval-decompose.js <reference-url> <model> [model...]
 */
import { AiService, ModelRouter, OpenRouterProvider, PromptRegistry } from '@replicut/ai';
import { techniqueCounts } from '@replicut/schemas';
import { decompose } from './decompose.js';

const [url, ...models] = process.argv.slice(2);
const apiKey = process.env['OPENROUTER_API_KEY'];
if (!url || models.length === 0 || !apiKey) {
  console.error(
    'usage: eval-decompose <reference-url> <model> [model...] (OPENROUTER_API_KEY set)',
  );
  process.exit(2);
}
const provider = new OpenRouterProvider({ apiKey });
const prompts = new PromptRegistry();

for (const model of models) {
  const ai = new AiService({
    provider,
    router: new ModelRouter([{ role: 'video', priority: 1, modelId: model }]),
    prompts,
    budgetUsd: 1,
  });
  const started = Date.now();
  try {
    const t = await decompose(ai, url);
    const layers = new Set(t.events.map((e) => e.layer));
    console.log(
      JSON.stringify({
        model,
        ok: true,
        seconds: Math.round((Date.now() - started) / 1000),
        costUsd: Number(ai.spentUsd.toFixed(4)),
        attempts: ai.calls.length,
        events: t.events.length,
        withText: t.events.filter((e) => e.text).length,
        withTrigger: t.events.filter((e) => e.trigger).length,
        needsUserFootage: t.events.filter((e) => e.needsUserFootage).length,
        layers: [...layers].sort(),
        techniques: Object.fromEntries(techniqueCounts(t).map((c) => [c.technique, c.count])),
        lastAt: t.events.at(-1)?.at ?? null,
      }),
    );
  } catch (err) {
    console.log(
      JSON.stringify({
        model,
        ok: false,
        seconds: Math.round((Date.now() - started) / 1000),
        costUsd: Number(ai.spentUsd.toFixed(4)),
        // Validation messages name fields and times only.
        errors: ai.calls.map((c) => (c.error ?? '').slice(0, 160)),
        error: String(err).slice(0, 160),
      }),
    );
  }
}
