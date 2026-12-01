/**
 * Object storage behind an interface (CLAUDE.md: local stand-ins for GCP services). The local
 * implementation talks to fake-gcs-server; a Cloud Storage adapter with V4 signed URLs replaces it
 * when cloud infrastructure lands.
 */
export interface ObjectRef {
  bucket: string;
  key: string;
}

export interface ResumableUpload {
  /** URL the browser PUTs the bytes to (whole file, or Content-Range chunks to resume). */
  uploadUrl: string;
  expiresAt: Date;
}

export interface ObjectStorage {
  /** Creates the bucket if it does not exist. */
  ensureBucket(bucket: string): Promise<void>;
  /** Starts a resumable upload session; the api never sees the bytes (PRD UP-1). */
  createResumableUpload(
    ref: ObjectRef,
    opts: { contentType: string; bytes?: number; ttlSec: number },
  ): Promise<ResumableUpload>;
  /** Size in bytes, or null when the object does not exist (e.g. upload not finished). */
  size(ref: ObjectRef): Promise<number | null>;
  /** URL that services inside the stack (ffprobe, workers) can read the object from. */
  internalReadUrl(ref: ObjectRef): string;
  /** Short-lived URL a browser can read the object from. */
  createReadUrl(ref: ObjectRef, ttlSec: number): Promise<string>;
  /** Streams the object's bytes. */
  read(ref: ObjectRef): Promise<ReadableStream<Uint8Array>>;
  /** Writes a small object in one request (frames, LUTs); media goes through resumable uploads. */
  put(ref: ObjectRef, body: Uint8Array | string, contentType: string): Promise<void>;
}

export function toGsUri(ref: ObjectRef): string {
  return `gs://${ref.bucket}/${ref.key}`;
}

export function fromGsUri(uri: string): ObjectRef {
  const match = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri);
  if (!match?.[1] || !match[2]) {
    throw new Error(`not a gs:// URI: ${uri}`);
  }
  return { bucket: match[1], key: match[2] };
}
