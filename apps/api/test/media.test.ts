import { describe, expect, it } from 'vitest';
import { dHash } from '../src/media/fingerprint.js';
import { checkAudio, checkMedia, parseRate, type ProbeResult } from '../src/media/probe.js';

const video = (durationSec: number, extra: object = {}): ProbeResult => ({
  format: { duration: String(durationSec) },
  streams: [
    { codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30000/1001', ...extra },
    { codec_type: 'audio' },
  ],
});

describe('checkMedia', () => {
  it('accepts a source up to 180 s and reports its metadata', () => {
    expect(checkMedia('source', video(180))).toEqual({
      ok: true,
      metadata: { durationSec: 180, width: 1080, height: 1920, fps: 30000 / 1001 },
    });
  });

  it('rejects a source over 3 minutes', () => {
    expect(checkMedia('source', video(180.5))).toMatchObject({
      ok: false,
      code: 'SOURCE_TOO_LONG',
    });
  });

  it('rejects a reference over 90 s, but not a source of the same length', () => {
    expect(checkMedia('reference', video(91))).toMatchObject({
      ok: false,
      code: 'REFERENCE_TOO_LONG',
    });
    expect(checkMedia('source', video(91)).ok).toBe(true);
  });

  it('rejects a file with no video stream', () => {
    const audioOnly: ProbeResult = {
      format: { duration: '3' },
      streams: [{ codec_type: 'audio' }],
    };
    expect(checkMedia('source', audioOnly)).toMatchObject({ ok: false, code: 'NO_VIDEO_STREAM' });
  });

  it('does not count cover art as a video stream', () => {
    const withCover: ProbeResult = {
      format: { duration: '3' },
      streams: [
        { codec_type: 'audio' },
        { codec_type: 'video', width: 600, height: 600, disposition: { attached_pic: 1 } },
      ],
    };
    expect(checkMedia('source', withCover)).toMatchObject({ ok: false, code: 'NO_VIDEO_STREAM' });
  });

  it.each([
    [
      'no duration',
      {
        format: {},
        streams: [{ codec_type: 'video', width: 1, height: 1, avg_frame_rate: '30/1' }],
      },
    ],
    ['zero size', video(10, { width: 0 })],
    ['no frame rate', video(10, { avg_frame_rate: '0/0' })],
  ])('rejects an unreadable video (%s) as corrupt', (_name, probe) => {
    expect(checkMedia('source', probe as ProbeResult)).toMatchObject({
      ok: false,
      code: 'CORRUPT_FILE',
    });
  });
});

describe('parseRate', () => {
  it.each([
    ['30/1', 30],
    ['30000/1001', 30000 / 1001],
    ['25', 25],
  ])('parses %s', (rate, expected) => {
    expect(parseRate(rate)).toBeCloseTo(expected);
  });

  it.each([undefined, '0/0', 'abc'])('returns NaN for %s', (rate) => {
    expect(parseRate(rate)).toBeNaN();
  });
});

describe('dHash', () => {
  it('sets a bit where a pixel is brighter than its right neighbour', () => {
    const descending = new Uint8Array(72).map((_, i) => 255 - (i % 9) * 10);
    const ascending = new Uint8Array(72).map((_, i) => (i % 9) * 10);
    expect(dHash(descending)).toBe('ffffffffffffffff');
    expect(dHash(ascending)).toBe('0000000000000000');
  });

  it('rejects frames that are not 9x8', () => {
    expect(() => dHash(new Uint8Array(64))).toThrow();
  });
});

describe('checkAudio (music uploads)', () => {
  const audio = (duration: string): ProbeResult => ({
    streams: [{ codec_type: 'audio' }],
    format: { duration },
  });
  it('accepts a track up to 10 minutes', () => {
    expect(checkAudio(audio('183.5'))).toEqual({ ok: true, durationSec: 183.5 });
  });
  it('refuses a file without sound, an unreadable one and one over 10 minutes', () => {
    expect(
      checkAudio({ streams: [{ codec_type: 'video' }], format: { duration: '5' } }),
    ).toMatchObject({
      ok: false,
      code: 'NO_AUDIO_STREAM',
    });
    expect(checkAudio(audio('N/A'))).toMatchObject({ ok: false, code: 'CORRUPT_FILE' });
    expect(checkAudio(audio('601'))).toMatchObject({ ok: false, code: 'MUSIC_TOO_LONG' });
  });
});
