import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeGcsStorage } from '../src/storage/fake-gcs.js';

afterEach(() => vi.unstubAllGlobals());

describe('FakeGcsStorage public URLs', () => {
  const storage = new FakeGcsStorage({
    internalUrl: 'http://storage:4443',
    publicUrl: 'https://demo.example/storage/',
  });

  it('rewrites the upload session onto a public base with a path prefix', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', {
            status: 200,
            headers: {
              location:
                'http://storage:4443/upload/storage/v1/b/uploads/o?uploadType=resumable&name=a%2Fb.mp4&upload_id=xyz',
            },
          }),
      ),
    );
    const { uploadUrl } = await storage.createResumableUpload(
      { bucket: 'uploads', key: 'a/b.mp4' },
      { contentType: 'video/mp4', ttlSec: 60 },
    );
    expect(uploadUrl).toBe(
      'https://demo.example/storage/upload/storage/v1/b/uploads/o?uploadType=resumable&name=a%2Fb.mp4&upload_id=xyz',
    );
  });

  it('does not double a prefix that the storage server already added', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', {
            status: 200,
            headers: {
              location:
                'https://demo.example/storage/upload/storage/v1/b/uploads/o?uploadType=resumable&upload_id=1',
            },
          }),
      ),
    );
    const { uploadUrl } = await storage.createResumableUpload(
      { bucket: 'uploads', key: 'x' },
      { contentType: 'video/mp4', ttlSec: 60 },
    );
    expect(uploadUrl).toBe(
      'https://demo.example/storage/upload/storage/v1/b/uploads/o?uploadType=resumable&upload_id=1',
    );
  });

  it('builds read URLs under the prefix', async () => {
    expect(await storage.createReadUrl({ bucket: 'renders', key: 'w/g.mp4' })).toBe(
      'https://demo.example/storage/storage/v1/b/renders/o/w%2Fg.mp4?alt=media',
    );
  });
});
