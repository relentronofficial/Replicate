import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EditPlan } from '@replicut/schemas';

type Overlay = NonNullable<EditPlan['overlays']>[number];

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Pre-built Remotion bundle (Docker image), else bundled from source on first use. */
const PREBUILT = join(ROOT, 'remotion-bundle');
export const FONTS = join(ROOT, 'fonts');

let bundled: Promise<string> | null = null;

/** The Remotion bundle's serve location: built once per process (webpack takes seconds). */
export function remotionBundle(): Promise<string> {
  if (existsSync(join(PREBUILT, 'index.html'))) return Promise.resolve(PREBUILT);
  bundled ??= import('@remotion/bundler').then(({ bundle }) =>
    bundle({ entryPoint: join(ROOT, 'remotion', 'index.ts'), publicDir: FONTS }),
  );
  return bundled;
}

/** Chromium for Remotion: REMOTION_BROWSER when set (local/sandbox), else Remotion's own. */
const browserExecutable = () => process.env['REMOTION_BROWSER'] || null;

/**
 * Renders each title overlay as a transparent ProRes 4444 clip (only the frames it is on screen,
 * so motion graphics cost seconds, not a full-length Chromium render). Returns the clip paths,
 * in the order of `overlays`.
 */
export async function renderTitles(overlays: Overlay[], dir: string): Promise<string[]> {
  if (overlays.length === 0) return [];
  const { openBrowser, renderMedia, selectComposition } = await import('@remotion/renderer');
  const serveUrl = await remotionBundle();
  await mkdir(dir, { recursive: true });
  const out: string[] = [];
  // One browser for all titles of this Reel.
  const browser = await openBrowser('chrome', {
    browserExecutable: browserExecutable(),
    chromiumOptions: { gl: 'swangle' },
  });
  try {
    for (const [k, o] of overlays.entries()) {
      const inputProps = {
        text: o.text,
        ...(o.accent ? { accent: o.accent } : {}),
        look: o.look,
        color: o.color,
        durationSec: o.until - o.at,
        variant: k,
      };
      const composition = await selectComposition({
        serveUrl,
        id: 'Title',
        inputProps,
        puppeteerInstance: browser,
      });
      const path = join(dir, `title-${k}.mov`);
      await renderMedia({
        serveUrl,
        composition,
        inputProps,
        codec: 'prores',
        proResProfile: '4444',
        imageFormat: 'png',
        pixelFormat: 'yuva444p10le',
        outputLocation: path,
        puppeteerInstance: browser,
        logLevel: 'error',
      });
      out.push(path);
    }
  } finally {
    await browser.close({ silent: true });
  }
  return out;
}
