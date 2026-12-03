import OpenAI from 'openai';
import type {
  ChatProvider,
  ChatRequest,
  ChatResponse,
  ImageRequest,
  ImageResponse,
} from '../types.js';

export interface OpenRouterOptions {
  apiKey: string;
  baseURL?: string;
  /** Sent as HTTP-Referer and X-Title (OpenRouter app attribution, PRD 7.2). */
  appUrl?: string;
  appName?: string;
  /** For tests: a fetch that never touches the network. */
  fetch?: typeof fetch;
}

/** OpenRouter through the OpenAI-compatible SDK (PRD 7.2). */
export class OpenRouterProvider implements ChatProvider {
  private readonly client: OpenAI;

  constructor(opts: OpenRouterOptions) {
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      baseURL: opts.baseURL ?? 'https://openrouter.ai/api/v1',
      defaultHeaders: {
        'HTTP-Referer': opts.appUrl ?? 'https://replicut.ai',
        'X-Title': opts.appName ?? 'Replicut',
      },
      maxRetries: 0, // AiService owns retries and fallbacks
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    const body = {
      model: request.model,
      messages: request.messages,
      temperature: request.temperature,
      response_format: {
        type: 'json_schema',
        // Not strict: our schemas have optional fields; every reply is validated with Zod anyway.
        json_schema: {
          name: request.jsonSchema.name,
          strict: false,
          schema: request.jsonSchema.schema,
        },
      },
      // OpenRouter extensions: usage accounting (cost) and no providers that train on data.
      usage: { include: true },
      provider: { data_collection: 'deny' },
    };
    const send = (b: object) =>
      this.client.chat.completions.create(
        b as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
        { timeout: request.timeoutMs },
      );
    let completion: OpenAI.Chat.ChatCompletion;
    try {
      completion = await send(body);
    } catch (err) {
      // Some providers (Gemini) reject parts of a JSON Schema they do not support. The prompt
      // carries the schema too and every reply is validated, so plain JSON mode is enough.
      if (!(err instanceof OpenAI.APIError) || err.status !== 400) throw withDetail(err);
      try {
        completion = await send({ ...body, response_format: { type: 'json_object' } });
      } catch (again) {
        throw withDetail(again);
      }
    }
    const usage = completion.usage as (OpenAI.CompletionUsage & { cost?: number }) | undefined;
    return {
      content: completion.choices[0]?.message.content ?? '',
      tokensIn: usage?.prompt_tokens ?? null,
      tokensOut: usage?.completion_tokens ?? null,
      costUsd: typeof usage?.cost === 'number' ? usage.cost : null,
    };
  }

  /** Image models answer chat completions with `modalities: ["image", "text"]`. */
  async image(request: ImageRequest): Promise<ImageResponse> {
    const body = {
      model: request.model,
      messages: [{ role: 'user', content: request.prompt }],
      modalities: ['image', 'text'],
      image_config: { aspect_ratio: request.aspectRatio },
      usage: { include: true },
      provider: { data_collection: 'deny' },
    };
    const completion = await this.client.chat.completions.create(
      body as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
      { timeout: request.timeoutMs },
    );
    // OpenRouter extension: generated images on the message.
    const message = completion.choices[0]?.message as
      { images?: { image_url?: { url?: string } }[] } | undefined;
    const dataUrl = message?.images?.[0]?.image_url?.url;
    if (!dataUrl?.startsWith('data:image/')) throw new Error('image model returned no image');
    const usage = completion.usage as (OpenAI.CompletionUsage & { cost?: number }) | undefined;
    return {
      dataUrl,
      tokensIn: usage?.prompt_tokens ?? null,
      tokensOut: usage?.completion_tokens ?? null,
      costUsd: typeof usage?.cost === 'number' ? usage.cost : null,
    };
  }
}

/**
 * Adds the upstream provider's own error text (OpenRouter puts it in `metadata.raw`) to an API
 * error, so a rejected request says why. Provider errors carry no prompt or user content.
 */
export function withDetail(err: unknown): unknown {
  if (!(err instanceof OpenAI.APIError)) return err;
  const body = err.error as { metadata?: { raw?: unknown; provider_name?: unknown } } | undefined;
  const raw = body?.metadata?.raw;
  if (raw === undefined) return err;
  const text = (typeof raw === 'string' ? raw : JSON.stringify(raw)).replace(/\s+/g, ' ');
  err.message = `${err.message} (${String(body?.metadata?.provider_name ?? 'provider')}: ${text.slice(0, 200)})`;
  return err;
}
