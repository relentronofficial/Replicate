import type {
  ChatProvider,
  ChatRequest,
  ChatResponse,
  ImageRequest,
  ImageResponse,
  MusicRequest,
  MusicResponse,
} from '../types.js';

/** A 1x1 green PNG: what fixture image models draw. */
export const FIXTURE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** A recorded reply, or an error the provider throws instead. */
export type FixtureReply = (Partial<ChatResponse> & { content?: string }) | { error: string };

/**
 * Replays recorded replies in order and keeps every request, for tests (no network). A function
 * can choose the reply from the request.
 */
export class FixtureProvider implements ChatProvider {
  readonly requests: ChatRequest[] = [];
  private readonly replies: FixtureReply[];

  constructor(replies: FixtureReply[] | ((request: ChatRequest) => FixtureReply)) {
    this.replies = Array.isArray(replies) ? [...replies] : [];
    if (!Array.isArray(replies)) this.pick = replies;
  }

  private pick: ((request: ChatRequest) => FixtureReply) | undefined;

  async complete(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push(structuredClone(request));
    const reply = this.pick ? this.pick(request) : this.replies.shift();
    if (!reply) throw new Error('FixtureProvider: no recorded reply left');
    if ('error' in reply) throw new Error(reply.error);
    return {
      content: reply.content ?? '',
      tokensIn: reply.tokensIn ?? 100,
      tokensOut: reply.tokensOut ?? 50,
      costUsd: reply.costUsd ?? 0.0001,
    };
  }

  readonly imageRequests: ImageRequest[] = [];
  /** Set to make image generation fail (for fallback tests). */
  imageError: string | null = null;

  async image(request: ImageRequest): Promise<ImageResponse> {
    this.imageRequests.push({ ...request });
    if (this.imageError) throw new Error(this.imageError);
    return { dataUrl: FIXTURE_PNG, tokensIn: 20, tokensOut: 1300, costUsd: 0.004 };
  }

  readonly musicRequests: MusicRequest[] = [];
  /** Audio the fixture music model returns (set by tests); null makes music generation fail. */
  musicAudio: Buffer | null = null;

  async music(request: MusicRequest): Promise<MusicResponse> {
    this.musicRequests.push({ ...request });
    if (!this.musicAudio) throw new Error('fixture: no music');
    return { audio: this.musicAudio, format: null, costUsd: 0.04 };
  }
}
