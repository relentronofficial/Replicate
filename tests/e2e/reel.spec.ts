import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const dir = mkdtempSync(join(tmpdir(), 'replicut-e2e-'));

/** A short clip made with ffmpeg on the test machine. */
function clip(name: string, seconds: number, pattern: string): string {
  const path = join(dir, name);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `${pattern}=s=640x360:r=30:d=${seconds}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=300:duration=${seconds}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    path,
  ]);
  return path;
}

function probe(path: string) {
  return JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      path,
    ]).toString(),
  ) as { streams: { codec_type: string; codec_name: string; width?: number; height?: number }[] };
}

test('upload a reference and a source, create a Reel, wait, download a 1080x1920 H.264 MP4', async ({
  page,
}) => {
  const reference = clip('reference.mp4', 8, 'testsrc2');
  const source = clip('source.mp4', 12, 'smptebars');

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Replicut' })).toBeVisible();
  const files = page.locator('input[type="file"]');
  await files.nth(0).setInputFiles(reference); // ① Reference
  await files.nth(1).setInputFiles(source); // ② Your video
  await expect(page.getByText('reference.mp4')).toBeVisible();
  await expect(page.getByText('source.mp4')).toBeVisible();

  const create = page.getByRole('button', { name: /Create My Reel/ });
  await expect(create).toBeDisabled(); // rights not confirmed yet
  await page.getByLabel(/I own my video/).check();
  await create.click();

  // Processing screen: live steps over SSE, then the Reel.
  await page.waitForURL(/\/generations\/[0-9a-f-]+$/, { timeout: 120_000 });
  await expect(page.getByRole('heading', { name: 'Making your Reel…' })).toBeVisible();
  // Source analysis always runs (the reference's may be cached from an earlier run).
  await expect(page.getByText('Finding faces').first()).toBeVisible({ timeout: 180_000 });
  await expect(page.getByRole('heading', { name: 'Your Reel is ready' })).toBeVisible({
    timeout: 8 * 60_000,
  });

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download' }).click();
  const download = await downloadPromise;
  const saved = join(dir, 'reel.mp4');
  await download.saveAs(saved);

  const video = probe(saved).streams.find((s) => s.codec_type === 'video');
  expect(video).toMatchObject({ codec_name: 'h264', width: 1080, height: 1920 });
  writeFileSync(join(dir, 'ok'), 'ok');
});
