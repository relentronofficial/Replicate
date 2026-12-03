import { AiError, type AiService } from '@replicut/ai';
import {
  planDurationSec,
  type EditPlan,
  type PlanInput,
  type PlanTrack,
  type ReferenceTimeline,
  type StyleDNA,
} from '@replicut/schemas';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

type PlanMusic = NonNullable<EditPlan['music']>;

export interface GeneratedMusic {
  audioBase64: string;
  durationSec: number;
  modelId: string;
  title: string;
}

/** Track id the plan uses for a composed track until the dispatcher stores it in the library. */
export const GENERATED_TRACK_ID = 'generated';

/**
 * Music level under the voice, dB, from the reference's measurement (music is loudness-levelled
 * by the renderer, so this is the gap to the voice). Kept between -24 and -8 so the voice stays
 * clear and the music stays audible.
 */
export function musicGainDb(style: StyleDNA): number {
  const level = style.music !== 'unknown' ? style.music.levelDb : undefined;
  return Math.round(Math.min(-8, Math.max(-24, level ?? -14)) * 10) / 10;
}

/** True when the reference has background music to match. */
export function referenceHasMusic(style: StyleDNA, timeline: ReferenceTimeline | null): boolean {
  return style.music !== 'unknown' || Boolean(timeline?.music);
}

/** The library track closest in tempo, preferring tracks long enough for the Reel. */
export function closestTrack(
  library: PlanTrack[],
  bpm: number | null,
  seconds: number,
): PlanTrack | null {
  const score = (t: PlanTrack) =>
    (bpm && t.bpm ? Math.abs(t.bpm - bpm) : 50) + ((t.durationSec ?? 0) >= seconds ? 0 : 20);
  return [...library].sort((a, b) => score(a) - score(b))[0] ?? null;
}

/** Decodes whatever the music model sent into AAC (M4A); raw PCM is read as 48 kHz stereo. */
export async function toM4a(audio: Buffer): Promise<{ m4a: Buffer; durationSec: number }> {
  const dir = await mkdtemp(join(tmpdir(), 'music-'));
  try {
    const input = join(dir, 'in');
    const output = join(dir, 'out.m4a');
    await writeFile(input, audio);
    const encode = (from: string[]) =>
      run('ffmpeg', [
        '-v',
        'error',
        '-y',
        ...from,
        '-vn',
        '-ac',
        '2',
        '-ar',
        '48000',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        output,
      ]);
    try {
      await encode(['-i', input]);
    } catch {
      await encode(['-f', 's16le', '-ar', '48000', '-ac', '2', '-i', input]);
    }
    const probe = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      output,
    ]);
    const durationSec = Number(probe.stdout.trim());
    if (!Number.isFinite(durationSec) || durationSec < 1) throw new Error('music too short');
    return { m4a: await readFile(output), durationSec };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Engine 7: the Reel's music for the project's choice.
 * - `track`: the chosen library track (from the reference's position in the song when it is the
 *   same song);
 * - `match`: when the reference has music, an original track composed in its tempo, key, energy
 *   and style; if composing fails, the library track closest in tempo; no music otherwise;
 * - `instagram` / `none`: no music in the file.
 * The level under the voice follows the reference; the music always ducks under speech.
 */
export async function chooseMusic(
  input: PlanInput,
  plan: EditPlan,
  style: StyleDNA,
  timeline: ReferenceTimeline | null,
  ai: AiService | null,
): Promise<{ music: PlanMusic | undefined; generated: GeneratedMusic | null }> {
  const base = { gainDb: musicGainDb(style), duck: true, beatAlign: false };
  const { mode, track, library } = input.music;
  if (mode === 'track' && track) {
    return {
      music: { ...base, trackId: track.id, startSec: track.offsetSec ?? 0 },
      generated: null,
    };
  }
  if (mode !== 'match' || !referenceHasMusic(style, timeline)) {
    return { music: undefined, generated: null };
  }
  const seconds = planDurationSec(plan);
  const measured = style.music !== 'unknown' ? style.music : null;
  if (ai) {
    const wanted = Math.min(180, Math.ceil(seconds) + 2);
    try {
      const reply = await ai.music(
        'music-bed',
        {
          bpm: measured ? String(Math.round(measured.bpm)) : 'about 100',
          key: measured?.key ?? 'any key',
          energy: measured?.energy ?? 'medium',
          mood: measured && measured.mood !== 'unknown' ? measured.mood : 'uplifting',
          style: timeline?.music?.style ?? 'modern, clean background music for a talking video',
          seconds: String(wanted),
        },
        // 30 s clip models cannot cover a longer Reel; the track loops otherwise.
        (model) => wanted <= 30 || !model.includes('clip'),
      );
      const { m4a, durationSec } = await toM4a(reply.audio);
      const tempo = measured ? `${Math.round(measured.bpm)} BPM` : 'original';
      return {
        music: { ...base, trackId: GENERATED_TRACK_ID, startSec: 0 },
        generated: {
          audioBase64: m4a.toString('base64'),
          durationSec,
          modelId: reply.modelId,
          title: `Original track, ${tempo}${measured?.key ? `, ${measured.key}` : ''}`,
        },
      };
    } catch (err) {
      if (!(err instanceof AiError)) console.error('music failed', String(err).slice(0, 200));
    }
  }
  const pick = closestTrack(library, measured?.bpm ?? null, seconds);
  return {
    music: pick ? { ...base, trackId: pick.id, startSec: 0 } : undefined,
    generated: null,
  };
}
