import type { AiCallLog, AiRole } from '@replicut/schemas';
import { z } from 'zod';
import { render, type Prompt, type PromptRegistry } from './prompts.js';
import type { ModelRouter } from './router.js';
import {
  systemClock,
  type ChatMessage,
  type ChatProvider,
  type Clock,
  type ContentPart,
} from './types.js';

export type AiErrorCode = 'AI_EXHAUSTED' | 'AI_BUDGET_EXCEEDED' | 'NO_MODEL';

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly calls: AiCallLog[],
  ) {
    super(message);
  }
}

export interface RunOptions<T> {
  promptId: string;
  schema: z.ZodType<T>;
  /** Values for the prompt's {{placeholders}}. Only media-derived data, never user PII. */
  vars: Record<string, string>;
  /** Images (data: URLs) appended to the user message, for vision prompts. */
  images?: string[];
  /** Videos (data: URLs, MP4) appended to the user message, for video prompts. */
  videos?: string[];
  /** Extra checks after the schema (e.g. the plan validator); returns error messages. */
  validate?: (value: T) => string[];
  temperature?: number;
}

export interface AiServiceOptions {
  provider: ChatProvider;
  router: ModelRouter;
  prompts: PromptRegistry;
  /** Hard stop on model spend for this service instance (one generation), USD (PRD 7.7). */
  budgetUsd?: number;
  clock?: Clock;
}

/** Timeouts per role (PRD 7.2: 60 s vision, 120 s reasoning). */
const TIMEOUT_MS: Record<AiRole, number> = {
  vision: 60_000,
  reasoning: 120_000,
  fast: 60_000,
  judge: 60_000,
  video: 240_000,
  image: 120_000,
  music: 240_000,
};

/** Strips Markdown code fences some models put around JSON. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  return JSON.parse((fenced?.[1] ?? text).trim());
}

/**
 * Runs prompts with structured output (PRD 7.2): validate with Zod (and `validate`); on failure
 * retry the same model once with the errors appended; then fall back to the next model. Every
 * attempt is logged for `ai_calls`.
 */
export class AiService {
  readonly calls: AiCallLog[] = [];
  private readonly clock: Clock;

  constructor(private readonly opts: AiServiceOptions) {
    this.clock = opts.clock ?? systemClock;
  }

  get spentUsd(): number {
    return this.calls.reduce((sum, c) => sum + (c.costUsd ?? 0), 0);
  }

  async run<T>(options: RunOptions<T>): Promise<{ data: T; calls: AiCallLog[] }> {
    const prompt = this.opts.prompts.get(options.promptId);
    const jsonSchema = z.toJSONSchema(options.schema, { unrepresentable: 'any' }) as Record<
      string,
      unknown
    >;
    const vars = { ...options.vars, schema: JSON.stringify(jsonSchema) };
    const base = this.messages(prompt, vars, options.images ?? [], options.videos ?? []);
    const models = this.opts.router.candidates(prompt.role);
    const mine: AiCallLog[] = [];
    if (models.length === 0) {
      throw new AiError('NO_MODEL', `No model available for role ${prompt.role}.`, mine);
    }

    for (const model of models) {
      let messages = base;
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (this.opts.budgetUsd !== undefined && this.spentUsd >= this.opts.budgetUsd) {
          throw new AiError(
            'AI_BUDGET_EXCEEDED',
            `Model spend reached ${this.opts.budgetUsd} USD.`,
            mine,
          );
        }
        const started = this.clock.now();
        let content: string;
        let log: AiCallLog;
        try {
          const res = await this.opts.provider.complete({
            model,
            messages,
            jsonSchema: { name: prompt.id.replaceAll('-', '_'), schema: jsonSchema },
            temperature: options.temperature ?? 0.2,
            timeoutMs: TIMEOUT_MS[prompt.role],
          });
          content = res.content;
          log = {
            role: prompt.role,
            modelId: model,
            promptRef: prompt.ref,
            tokensIn: res.tokensIn,
            tokensOut: res.tokensOut,
            costUsd: res.costUsd,
            latencyMs: Math.max(0, Math.round(this.clock.now() - started)),
            ok: true,
            error: null,
          };
        } catch (err) {
          // Provider error (timeout, 5xx, refused): no same-model retry, go to the next model.
          this.record(mine, {
            role: prompt.role,
            modelId: model,
            promptRef: prompt.ref,
            tokensIn: null,
            tokensOut: null,
            costUsd: null,
            latencyMs: Math.max(0, Math.round(this.clock.now() - started)),
            ok: false,
            error: String(err).slice(0, 300),
          });
          this.opts.router.recordFailure(model);
          break;
        }

        const errors = this.check(content, options);
        if (errors.length === 0) {
          this.record(mine, log);
          this.opts.router.recordSuccess(model);
          return { data: options.schema.parse(extractJson(content)), calls: mine };
        }
        this.record(mine, {
          ...log,
          ok: false,
          error: `invalid output: ${errors.join('; ')}`.slice(0, 300),
        });
        this.opts.router.recordFailure(model);
        messages = [
          ...base,
          { role: 'assistant', content },
          {
            role: 'user',
            content:
              'Your previous reply failed validation:\n' +
              errors.map((e) => `- ${e}`).join('\n') +
              '\nReturn the corrected JSON only.',
          },
        ];
      }
    }
    throw new AiError('AI_EXHAUSTED', `All models failed for ${prompt.ref}.`, mine);
  }

  /**
   * Draws an image with the `image` role's models in priority order (no same-model retry: a
   * failed image is not fixed by repeating the prompt). Logged like every other call.
   */
  async image(
    promptId: string,
    vars: Record<string, string>,
    aspectRatio: string,
  ): Promise<string> {
    const prompt = this.opts.prompts.get(promptId);
    const text = `${render(prompt.system, vars)}\n\n${render(prompt.user, vars)}`;
    const models = this.opts.router.candidates(prompt.role);
    const mine: AiCallLog[] = [];
    if (!this.opts.provider.image || models.length === 0) {
      throw new AiError('NO_MODEL', `No model available for role ${prompt.role}.`, mine);
    }
    for (const model of models) {
      if (this.opts.budgetUsd !== undefined && this.spentUsd >= this.opts.budgetUsd) {
        throw new AiError(
          'AI_BUDGET_EXCEEDED',
          `Model spend reached ${this.opts.budgetUsd} USD.`,
          mine,
        );
      }
      const started = this.clock.now();
      const base = { role: prompt.role, modelId: model, promptRef: prompt.ref };
      try {
        const res = await this.opts.provider.image({
          model,
          prompt: text,
          aspectRatio,
          timeoutMs: TIMEOUT_MS[prompt.role],
        });
        this.record(mine, {
          ...base,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          costUsd: res.costUsd,
          latencyMs: Math.max(0, Math.round(this.clock.now() - started)),
          ok: true,
          error: null,
        });
        this.opts.router.recordSuccess(model);
        return res.dataUrl;
      } catch (err) {
        this.record(mine, {
          ...base,
          tokensIn: null,
          tokensOut: null,
          costUsd: null,
          latencyMs: Math.max(0, Math.round(this.clock.now() - started)),
          ok: false,
          error: String(err).slice(0, 300),
        });
        this.opts.router.recordFailure(model);
      }
    }
    throw new AiError('AI_EXHAUSTED', `All models failed for ${prompt.ref}.`, mine);
  }

  /**
   * Composes music with the `music` models in order (budget, logging and fallback as for
   * images). `accept` skips models that cannot serve this request (e.g. 30 s clip models for a
   * longer Reel).
   */
  async music(
    promptId: string,
    vars: Record<string, string>,
    accept: (modelId: string) => boolean = () => true,
  ): Promise<{ audio: Buffer; format: string | null; modelId: string }> {
    const prompt = this.opts.prompts.get(promptId);
    const text = `${render(prompt.system, vars)}\n\n${render(prompt.user, vars)}`;
    const models = this.opts.router.candidates(prompt.role).filter(accept);
    const mine: AiCallLog[] = [];
    if (!this.opts.provider.music || models.length === 0) {
      throw new AiError('NO_MODEL', `No model available for role ${prompt.role}.`, mine);
    }
    for (const model of models) {
      if (this.opts.budgetUsd !== undefined && this.spentUsd >= this.opts.budgetUsd) {
        throw new AiError(
          'AI_BUDGET_EXCEEDED',
          `Model spend reached ${this.opts.budgetUsd} USD.`,
          mine,
        );
      }
      const started = this.clock.now();
      const base = { role: prompt.role, modelId: model, promptRef: prompt.ref };
      try {
        const res = await this.opts.provider.music({
          model,
          prompt: text,
          timeoutMs: TIMEOUT_MS[prompt.role],
        });
        this.record(mine, {
          ...base,
          tokensIn: null,
          tokensOut: null,
          costUsd: res.costUsd,
          latencyMs: Math.max(0, Math.round(this.clock.now() - started)),
          ok: true,
          error: null,
        });
        this.opts.router.recordSuccess(model);
        return { audio: res.audio, format: res.format, modelId: model };
      } catch (err) {
        this.record(mine, {
          ...base,
          tokensIn: null,
          tokensOut: null,
          costUsd: null,
          latencyMs: Math.max(0, Math.round(this.clock.now() - started)),
          ok: false,
          error: String(err).slice(0, 300),
        });
        this.opts.router.recordFailure(model);
      }
    }
    throw new AiError('AI_EXHAUSTED', `All models failed for ${prompt.ref}.`, mine);
  }

  private check<T>(content: string, options: RunOptions<T>): string[] {
    let json: unknown;
    try {
      json = extractJson(content);
    } catch {
      return ['reply is not valid JSON'];
    }
    const parsed = options.schema.safeParse(json);
    if (!parsed.success) {
      return parsed.error.issues
        .slice(0, 10)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    }
    return options.validate?.(parsed.data) ?? [];
  }

  private record(mine: AiCallLog[], log: AiCallLog): void {
    mine.push(log);
    this.calls.push(log);
  }

  private messages(
    prompt: Prompt,
    vars: Record<string, string>,
    images: string[],
    videos: string[],
  ): ChatMessage[] {
    const user: ContentPart[] = [{ type: 'text', text: render(prompt.user, vars) }];
    for (const url of videos) user.push({ type: 'video_url', video_url: { url } });
    for (const url of images) user.push({ type: 'image_url', image_url: { url } });
    return [
      { role: 'system', content: render(prompt.system, vars) },
      { role: 'user', content: user.length > 1 ? user : render(prompt.user, vars) },
    ];
  }
}
