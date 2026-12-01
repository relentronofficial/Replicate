import OpenAI from 'openai';
import type { ChatProvider, ChatRequest, ChatResponse } from '../types.js';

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
    const completion = await this.client.chat.completions.create(
      body as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
      { timeout: request.timeoutMs },
    );
    const usage = completion.usage as (OpenAI.CompletionUsage & { cost?: number }) | undefined;
    return {
      content: completion.choices[0]?.message.content ?? '',
      tokensIn: usage?.prompt_tokens ?? null,
      tokensOut: usage?.completion_tokens ?? null,
      costUsd: typeof usage?.cost === 'number' ? usage.cost : null,
    };
  }
}
