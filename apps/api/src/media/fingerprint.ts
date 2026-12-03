import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** SHA-256 hex digest of a byte stream (exact-duplicate fingerprint, PRD UP-3). */
export async function sha256(stream: ReadableStream<Uint8Array>): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/**
 * Difference hash of one 9×8 grayscale frame: bit = pixel brighter than its right neighbour.
 * Returns 16 hex characters (64 bits).
 */
export function dHash(frame: Uint8Array): string {
  if (frame.length !== 72) {
    throw new Error(`expected a 9x8 grayscale frame (72 bytes), got ${frame.length}`);
  }
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = frame[y * 9 + x] ?? 0;
      const right = frame[y * 9 + x + 1] ?? 0;
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

/** Points in the video (as fractions of its duration) that the perceptual hash samples. */
export const PHASH_SAMPLES = [0.25, 0.5, 0.75] as const;

/**
 * Perceptual hash: dHash of frames at 25/50/75% of the duration, concatenated (48 hex chars).
 * Survives re-encoding and resizing, unlike SHA-256.
 */
export async function perceptualHash(input: string, durationSec: number): Promise<string> {
  const hashes: string[] = [];
  for (const at of PHASH_SAMPLES) {
    const { stdout } = await run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        (durationSec * at).toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        'scale=9:8:flags=area,format=gray',
        '-f',
        'rawvideo',
        '-',
      ],
      { encoding: 'buffer', timeout: 60_000 },
    );
    hashes.push(dHash(new Uint8Array(stdout)));
  }
  return hashes.join('');
}
