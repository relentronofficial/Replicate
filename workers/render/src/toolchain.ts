import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface Toolchain {
  /** e.g. "7.1.1-1" */
  ffmpeg: string;
  /** Font families the renderer needs that fontconfig can find. */
  fonts: string[];
}

/** Fonts the render image must ship (PRD 6.1). Only Tamil is required for the hello-world. */
export const REQUIRED_FONTS = ['Noto Sans Tamil'] as const;

/** Parses the version from the first line of `ffmpeg -version`. */
export function parseFfmpegVersion(output: string): string {
  const match = /^ffmpeg version (\S+)/m.exec(output);
  if (!match?.[1]) {
    throw new Error('could not read ffmpeg version');
  }
  return match[1];
}

/** Checks ffmpeg and the required fonts are installed; rejects if anything is missing. */
export async function probeToolchain(): Promise<Toolchain> {
  const { stdout: ffmpegOut } = await run('ffmpeg', ['-hide_banner', '-version']);
  const { stdout: fontsOut } = await run('fc-list', [':', 'family']);
  const families = new Set(fontsOut.split(/[\n,]/).map((f) => f.trim()));
  const missing = REQUIRED_FONTS.filter((f) => !families.has(f));
  if (missing.length > 0) {
    throw new Error(`missing fonts: ${missing.join(', ')}`);
  }
  return { ffmpeg: parseFfmpegVersion(ffmpegOut), fonts: [...REQUIRED_FONTS] };
}
