import type { ObjectRef, ObjectStorage, ResumableUpload } from './object-storage.js';

export interface FakeGcsOptions {
  /** Base URL reachable from the api, e.g. http://storage:4443. */
  internalUrl: string;
  /** Base URL reachable from the browser, e.g. http://localhost:4443. */
  publicUrl: string;
}

/**
 * ObjectStorage on the GCS JSON API as served by fake-gcs-server.
 *
 * fake-gcs-server does not check signatures or expiry, so URLs here are plain and `expiresAt` is
 * advisory. The real Cloud Storage adapter must sign them (PRD 9.2: 15 min upload, 10 min read).
 */
export class FakeGcsStorage implements ObjectStorage {
  constructor(private readonly opts: FakeGcsOptions) {
    this.opts = { ...opts, publicUrl: opts.publicUrl.replace(/\/$/, '') };
  }

  private objectUrl(base: string, ref: ObjectRef): string {
    return `${base}/storage/v1/b/${encodeURIComponent(ref.bucket)}/o/${encodeURIComponent(ref.key)}`;
  }

  async ensureBucket(bucket: string): Promise<void> {
    const res = await fetch(`${this.opts.internalUrl}/storage/v1/b?project=local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: bucket }),
    });
    if (!res.ok && res.status !== 409) {
      throw new Error(`create bucket ${bucket}: HTTP ${res.status}`);
    }
  }

  async createResumableUpload(
    ref: ObjectRef,
    opts: { contentType: string; bytes?: number; ttlSec: number },
  ): Promise<ResumableUpload> {
    const url = new URL(
      `${this.opts.internalUrl}/upload/storage/v1/b/${encodeURIComponent(ref.bucket)}/o`,
    );
    url.searchParams.set('uploadType', 'resumable');
    url.searchParams.set('name', ref.key);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-upload-content-type': opts.contentType,
        ...(opts.bytes === undefined ? {} : { 'x-upload-content-length': String(opts.bytes) }),
      },
      body: JSON.stringify({ name: ref.key, contentType: opts.contentType }),
    });
    const location = res.headers.get('location');
    if (!res.ok || !location) {
      throw new Error(`start resumable upload: HTTP ${res.status}`);
    }
    // The session URL must be reachable from the browser, not only from inside the stack. The
    // public base may carry a path prefix (e.g. https://host/storage behind a reverse proxy).
    // fake-gcs-server may already prefix the path with its -external-url path; keep only the
    // part from /upload/storage/v1/ on, so the prefix is never doubled.
    const session = new URL(location);
    const at = session.pathname.indexOf('/upload/storage/v1/');
    const path = at >= 0 ? session.pathname.slice(at) : session.pathname;
    return {
      uploadUrl: `${this.opts.publicUrl}${path}${session.search}`,
      expiresAt: new Date(Date.now() + opts.ttlSec * 1000),
    };
  }

  async size(ref: ObjectRef): Promise<number | null> {
    const res = await fetch(this.objectUrl(this.opts.internalUrl, ref));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`stat object: HTTP ${res.status}`);
    const meta = (await res.json()) as { size?: string };
    return meta.size === undefined ? null : Number(meta.size);
  }

  internalReadUrl(ref: ObjectRef): string {
    return `${this.objectUrl(this.opts.internalUrl, ref)}?alt=media`;
  }

  async createReadUrl(ref: ObjectRef): Promise<string> {
    return `${this.objectUrl(this.opts.publicUrl, ref)}?alt=media`;
  }

  async put(ref: ObjectRef, body: Uint8Array | string, contentType: string): Promise<void> {
    const url = new URL(
      `${this.opts.internalUrl}/upload/storage/v1/b/${encodeURIComponent(ref.bucket)}/o`,
    );
    url.searchParams.set('uploadType', 'media');
    url.searchParams.set('name', ref.key);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body,
    });
    if (!res.ok) throw new Error(`put object: HTTP ${res.status}`);
  }

  async read(ref: ObjectRef): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch(this.internalReadUrl(ref));
    if (!res.ok || !res.body) throw new Error(`read object: HTTP ${res.status}`);
    return res.body;
  }
}
