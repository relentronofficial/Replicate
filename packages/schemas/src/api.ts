import { z } from 'zod';

/**
 * API DTOs (PRD 9). Shared by the api (request validation, responses) and the web app.
 * Not exported to JSON Schema: the Python workers do not call these endpoints.
 */

/** Upload limits (PRD UP-1, UP-2). */
export const UPLOAD_LIMITS = {
  maxBytes: 500 * 1024 * 1024,
  maxSourceSec: 180,
  maxReferenceSec: 90,
  /** Music library tracks. */
  maxMusicSec: 600,
} as const;

/** Kinds of media a user uploads: the two videos, and `music`: an audio file (or a video whose sound is used) for the music library. */
export const UploadKind = z.enum(['reference', 'source', 'music']);
export type UploadKind = z.infer<typeof UploadKind>;

/** Stable machine-readable error codes (PRD 9.1). */
export const ProblemCode = z.enum([
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'FILE_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'UPLOAD_INCOMPLETE',
  'SOURCE_TOO_LONG',
  'REFERENCE_TOO_LONG',
  'NO_VIDEO_STREAM',
  'NO_AUDIO_STREAM',
  'MUSIC_TOO_LONG',
  'CORRUPT_FILE',
  'INVALID_STATE',
  'INTERNAL_ERROR',
]);
export type ProblemCode = z.infer<typeof ProblemCode>;

/** RFC 9457 problem details with Replicut's `code` extension. */
export const Problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: ProblemCode,
  detail: z.string().optional(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
export type Problem = z.infer<typeof Problem>;

export const CreateUploadRequest = z.strictObject({
  kind: UploadKind,
  filename: z.string().min(1).max(255),
  bytes: z.number().int().positive(),
  mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, 'expected a MIME type'),
  /** User confirms they own or have rights to the media (PRD LEG-1). Must be true. */
  attestation: z.literal(true),
});
export type CreateUploadRequest = z.infer<typeof CreateUploadRequest>;

export const CreateUploadResponse = z.object({
  assetId: z.uuid(),
  /** Resumable upload session URL: PUT the bytes (optionally in Content-Range chunks) here. */
  uploadUrl: z.url(),
  expiresAt: z.iso.datetime(),
});
export type CreateUploadResponse = z.infer<typeof CreateUploadResponse>;

export const AssetStatus = z.enum(['pending_upload', 'uploaded', 'ready', 'rejected']);

export const AssetDto = z.object({
  id: z.uuid(),
  kind: z.enum(['reference', 'source', 'music', 'logo', 'render', 'thumbnail', 'lut']),
  status: AssetStatus,
  bytes: z.number().int().nullable(),
  durationSec: z.number().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  fps: z.number().nullable(),
  sha256: z.string().nullable(),
  phash: z.string().nullable(),
  rejectionCode: ProblemCode.nullable(),
  attestedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** Short-lived read URL; present only when the asset is ready. */
  readUrl: z.url().optional(),
});
export type AssetDto = z.infer<typeof AssetDto>;
