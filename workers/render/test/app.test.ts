import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { parseFfmpegVersion } from '../src/toolchain.js';

describe('render worker', () => {
  it('GET /healthz returns 200 with the toolchain when ffmpeg and fonts are present', async () => {
    const app = buildApp({
      probeToolchain: async () => ({ ffmpeg: '7.1.1', fonts: ['Noto Sans Tamil'] }),
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      service: 'render',
      ffmpeg: '7.1.1',
      fonts: ['Noto Sans Tamil'],
    });
  });

  it('GET /healthz returns 503 when the toolchain is incomplete', async () => {
    const app = buildApp({
      probeToolchain: () => Promise.reject(new Error('missing fonts: Noto Sans Tamil')),
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(503);
  });
});

describe('parseFfmpegVersion', () => {
  it('reads the version from ffmpeg -version output', () => {
    expect(parseFfmpegVersion('ffmpeg version 7.1.1-1+b1 Copyright (c) 2000-2025\n')).toBe(
      '7.1.1-1+b1',
    );
  });

  it('throws on unexpected output', () => {
    expect(() => parseFfmpegVersion('command not found')).toThrow();
  });
});
