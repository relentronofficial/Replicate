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

/** The Remotion composition and props for an overlay (technique library, engine 2). */
export function compositionFor(
  o: Overlay,
  k: number,
  images: Record<string, string> = {},
): { id: string; props: Record<string, unknown> } {
  const durationSec = o.until - o.at;
  switch (o.type) {
    case 'title':
      return {
        id: 'Title',
        props: {
          text: o.text,
          ...(o.accent ? { accent: o.accent } : {}),
          look: o.look,
          color: o.color,
          durationSec,
          variant: k,
          ...(o.animation ? { animation: o.animation } : {}),
          ...(o.position ? { position: o.position } : {}),
          ...(o.accentColor ? { accentColor: o.accentColor } : {}),
        },
      };
    case 'stamp':
      return { id: 'Stamp', props: { text: o.text, color: o.color, durationSec } };
    case 'particles':
      return { id: 'Particles', props: { color: o.color, durationSec } };
    case 'follow':
      return { id: 'Follow', props: { handle: o.handle, durationSec } };
    case 'sticker': {
      const src = images[o.assetId];
      if (!src) throw new Error(`sticker image ${o.assetId} is missing`);
      return {
        id: 'Sticker',
        props: {
          src,
          position: o.position,
          size: o.size,
          animation: o.animation,
          durationSec,
          variant: k,
        },
      };
    }
  }
}

/**
 * Renders each overlay as a transparent ProRes 4444 clip (only the frames it is on screen, so
 * motion graphics cost seconds, not a full-length Chromium render). Returns the clip paths, in
 * the order of `overlays`.
 */
export async function renderTitles(
  overlays: Overlay[],
  dir: string,
  assetUrls: Record<string, string> = {},
): Promise<string[]> {
  if (overlays.length === 0) return [];
  // Generated images go into the props as data: URLs (Chromium needs no network access).
  const images: Record<string, string> = {};
  for (const o of overlays) {
    if (o.type !== 'sticker' || images[o.assetId]) continue;
    const url = assetUrls[o.assetId];
    if (!url) continue;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`sticker download failed: HTTP ${res.status}`);
    images[o.assetId] =
      `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  }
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
      const { id, props: inputProps } = compositionFor(o, k, images);
      const composition = await selectComposition({
        serveUrl,
        id,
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
