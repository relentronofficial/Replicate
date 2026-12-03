import type { GenerationDto } from '@replicut/schemas';
import { vi } from 'vitest';
import type { Api } from '../lib/api';
import type { EventStream } from '../components/Processing';

/** An EventSource the test drives by hand. */
export class FakeStream implements EventStream {
  listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const l of this.listeners.get(type) ?? [])
      l(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  fail() {
    this.onerror?.(new Event('error'));
  }
}

export const GID = '0193aaaa-0000-7000-8000-000000000001';
export const PID = '0193aaaa-0000-7000-8000-000000000002';

export const generation = (over: Partial<GenerationDto> = {}): GenerationDto => ({
  id: GID,
  projectId: PID,
  version: 1,
  status: 'analyzing',
  step: null,
  pct: 0,
  referenceBreakdown: null,
  errorCode: null,
  aiCostUsd: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  startedAt: null,
  completedAt: null,
  music: { choice: { mode: 'match' }, track: null, reference: null },
  ...over,
});

export function fakeApi(over: Partial<Api> = {}): Api {
  return {
    createUpload: vi.fn(),
    completeUpload: vi.fn(),
    createProject: vi.fn(),
    updateProject: vi.fn(),
    listMusic: vi.fn(async () => []),
    addMusic: vi.fn(),
    createGeneration: vi.fn(async () =>
      generation({ id: '0193aaaa-0000-7000-8000-000000000099', status: 'queued' }),
    ),
    getGeneration: vi.fn(async () => generation()),
    download: vi.fn(async () => ({
      url: 'http://storage.test/reel.mp4',
      expiresAt: '2026-12-01T00:10:00.000Z',
      bytes: 10,
    })),
    listProjects: vi.fn(async () => []),
    eventsUrl: (id: string) => `/api/events/${id}`,
    ...over,
  } as Api;
}
