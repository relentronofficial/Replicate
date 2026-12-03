/** Provider-neutral chat types: just what Replicut sends and reads. */

export type ContentPart =
  | { type: 'text'; text: string }
  /** A data: URL (base64 JPEG) or an https URL the provider can fetch. */
  | { type: 'image_url'; image_url: { url: string } }
  /** A data: URL (base64 MP4) for models that watch video with its audio. */
  | { type: 'video_url'; video_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** JSON Schema the reply must follow (sent as response_format where supported). */
  jsonSchema: { name: string; schema: Record<string, unknown> };
  temperature: number;
  timeoutMs: number;
}

export interface ChatResponse {
  content: string;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Spend reported by the provider (OpenRouter usage accounting), USD. */
  costUsd: number | null;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  /** e.g. "1:1", "9:16". */
  aspectRatio: string;
  timeoutMs: number;
}

export interface ImageResponse {
  /** data: URL of the generated image (PNG or JPEG). */
  dataUrl: string;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
}

export interface ChatProvider {
  complete(request: ChatRequest): Promise<ChatResponse>;
  /** Image generation; providers without it cannot serve the `image` role. */
  image?(request: ImageRequest): Promise<ImageResponse>;
}

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };
