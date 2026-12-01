import { describe, expect, it } from 'vitest';
import {
  AiError,
  AiService,
  FixtureProvider,
  ModelRouter,
  PromptRegistry,
  labelContent,
} from '../src/index.js';
import { ContentLabels } from '../src/tasks.js';
import { FakeClock, content, routes, validLabels } from './helpers.js';

const prompts = new PromptRegistry();

function service(provider: FixtureProvider, opts: { budgetUsd?: number } = {}) {
  const clock = new FakeClock();
  return new AiService({
    provider,
    router: new ModelRouter(routes, { clock }),
    prompts,
    clock,
    ...opts,
  });
}

const lastText = (provider: FixtureProvider, i: number) => {
  const msg = provider.requests[i]!.messages.at(-1)!;
  return typeof msg.content === 'string' ? msg.content : '';
};

describe('AiService', () => {
  it('retries once with the validation errors, then falls back to the next model', async () => {
    const provider = new FixtureProvider([
      { content: 'not json at all' },
      { content: '{"beats": "nope"}' },
      { content: validLabels, tokensIn: 812, tokensOut: 64, costUsd: 0.0021 },
    ]);
    const ai = service(provider);
    const result = await labelContent(ai, content);

    expect(provider.requests.map((r) => r.model)).toEqual(['fast/one', 'fast/one', 'fast/two']);
    expect(lastText(provider, 1)).toContain('failed validation');
    expect(lastText(provider, 1)).toContain('reply is not valid JSON');
    expect(lastText(provider, 2)).not.toContain('failed validation'); // fresh start on the new model
    expect(result.beats).toHaveLength(1);
    expect(result.keyPhrases).toEqual(['3 mistakes']);

    expect(ai.calls.map((c) => [c.modelId, c.ok])).toEqual([
      ['fast/one', false],
      ['fast/one', false],
      ['fast/two', true],
    ]);
    expect(ai.calls[2]).toMatchObject({
      role: 'fast',
      promptRef: 'content-beats@1',
      tokensIn: 812,
      tokensOut: 64,
      costUsd: 0.0021,
      error: null,
    });
    expect(ai.calls.every((c) => c.latencyMs >= 0)).toBe(true);
    expect(ai.calls[1]!.error).toMatch(/^invalid output: beats/);
  });

  it('moves straight to the next model on a provider error', async () => {
    const provider = new FixtureProvider([{ error: 'HTTP 503' }, { content: validLabels }]);
    const ai = service(provider);
    await labelContent(ai, content);
    expect(provider.requests.map((r) => r.model)).toEqual(['fast/one', 'fast/two']);
    expect(ai.calls[0]).toMatchObject({ ok: false, error: 'Error: HTTP 503', tokensIn: null });
  });

  it('retries when the extra validator rejects the reply', async () => {
    const outside = JSON.stringify({
      beats: [{ beat: 'hook', s: 0, e: 99, text: 'x', score: 0.5 }],
      keyPhrases: [],
    });
    const provider = new FixtureProvider([{ content: outside }, { content: validLabels }]);
    const ai = service(provider);
    await labelContent(ai, content);
    expect(lastText(provider, 1)).toContain('after the video');
  });

  it('throws AI_EXHAUSTED with the call log when every model fails', async () => {
    const provider = new FixtureProvider(() => ({ content: '{}' }));
    const ai = service(provider);
    const err = await labelContent(ai, content).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe('AI_EXHAUSTED');
    expect((err as AiError).calls).toHaveLength(4); // 2 models x 2 attempts
  });

  it('stops at the spend budget', async () => {
    const provider = new FixtureProvider(() => ({ content: '{}', costUsd: 0.2 }));
    const ai = service(provider, { budgetUsd: 0.3 });
    const err = await ai
      .run({
        promptId: 'content-beats',
        schema: ContentLabels,
        vars: { duration: '1', transcript: 'x' },
      })
      .catch((e: unknown) => e);
    expect((err as AiError).code).toBe('AI_BUDGET_EXCEEDED');
    expect(provider.requests).toHaveLength(2);
  });
});
