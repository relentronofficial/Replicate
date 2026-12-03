import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { UPLOAD_LIMITS, type ProblemCode, type UploadKind } from '@replicut/schemas';

const run = promisify(execFile);

/** The subset of `ffprobe -print_format json -show_format -show_streams` that we read. */
export interface ProbeResult {
  format?: { duration?: string };
  streams?: {
    codec_type?: string;
    width?: number;
    height?: number;
    avg_frame_rate?: string;
    duration?: string;
    disposition?: { attached_pic?: number };
    channels?: number;
  }[];
}

export interface MediaMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
}

export type MediaCheck =
  { ok: true; metadata: MediaMetadata } | { ok: false; code: ProblemCode; detail: string };

export class ProbeFailed extends Error {}

/** Runs ffprobe on a file path or URL. Rejects with ProbeFailed if ffprobe cannot read it. */
export async function ffprobe(input: string): Promise<ProbeResult> {
  try {
    const { stdout } = await run(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input],
      { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
    );
    return JSON.parse(stdout) as ProbeResult;
  } catch (err) {
    // ffprobe's stderr can include the URL; keep only a short reason.
    const stderr = (err as { stderr?: string }).stderr ?? '';
    throw new ProbeFailed(stderr.split('\n').find((l) => l.trim()) ?? 'ffprobe failed');
  }
}

/** Parses an ffprobe rate like "30000/1001" or "30/1". */
export function parseRate(rate: string | undefined): number {
  if (!rate) return Number.NaN;
  const [num, den] = rate.split('/').map(Number);
  if (num === undefined || !Number.isFinite(num)) return Number.NaN;
  if (den === undefined) return num;
  return den === 0 ? Number.NaN : num / den;
}

/** Rules for a music upload: an audio stream of a known length, at most 10 minutes. */
export function checkAudio(
  probe: ProbeResult,
): { ok: true; durationSec: number } | { ok: false; code: ProblemCode; detail: string } {
  const audio = probe.streams?.find((s) => s.codec_type === 'audio');
  if (!audio) return { ok: false, code: 'NO_AUDIO_STREAM', detail: 'The file has no sound.' };
  const durationSec = Number(probe.format?.duration ?? audio.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { ok: false, code: 'CORRUPT_FILE', detail: 'The audio could not be read.' };
  }
  if (durationSec > UPLOAD_LIMITS.maxMusicSec) {
    return {
      ok: false,
      code: 'MUSIC_TOO_LONG',
      detail: `The track is ${durationSec.toFixed(0)} s; the limit is ${UPLOAD_LIMITS.maxMusicSec} s.`,
    };
  }
  return { ok: true, durationSec };
}

/** Applies the upload rules of PRD UP-2 to an ffprobe result. Pure, so it is easy to test. */
export function checkMedia(kind: UploadKind, probe: ProbeResult): MediaCheck {
  // Cover art in audio files shows up as a one-frame "video" stream; it does not count.
  const video = probe.streams?.find(
    (s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1,
  );
  if (!video) {
    return { ok: false, code: 'NO_VIDEO_STREAM', detail: 'The file has no video stream.' };
  }
  const durationSec = Number(probe.format?.duration ?? video.duration);
  const fps = parseRate(video.avg_frame_rate);
  if (
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    !video.width ||
    !video.height ||
    !Number.isFinite(fps) ||
    fps <= 0
  ) {
    return { ok: false, code: 'CORRUPT_FILE', detail: 'The video could not be read.' };
  }
  const limit = kind === 'reference' ? UPLOAD_LIMITS.maxReferenceSec : UPLOAD_LIMITS.maxSourceSec;
  if (durationSec > limit) {
    return {
      ok: false,
      code: kind === 'reference' ? 'REFERENCE_TOO_LONG' : 'SOURCE_TOO_LONG',
      detail: `The ${kind} video is ${durationSec.toFixed(1)} s; the limit is ${limit} s.`,
    };
  }
  return {
    ok: true,
    metadata: { durationSec, width: video.width, height: video.height, fps },
  };
}
