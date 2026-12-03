import { assets, workspaces, type Database } from '@replicut/db';
import {
  CreateUploadRequest,
  UPLOAD_LIMITS,
  UploadKind,
  type AssetDto,
  type CreateUploadResponse,
} from '@replicut/schemas';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import { PHASH_SAMPLES, perceptualHash, sha256 } from '../media/fingerprint.js';
import { ProbeFailed, checkAudio, checkMedia, ffprobe } from '../media/probe.js';
import { ProblemError } from '../problem.js';
import { fromGsUri, toGsUri, type ObjectStorage } from '../storage/object-storage.js';

export interface UploadDeps {
  db: Database;
  storage: ObjectStorage;
  uploadsBucket: string;
}

const UPLOAD_URL_TTL_SEC = 15 * 60;
const READ_URL_TTL_SEC = 10 * 60;

const WorkspaceParams = z.object({ wid: z.uuid() });
const AssetParams = z.object({ wid: z.uuid(), id: z.uuid() });

type AssetRow = typeof assets.$inferSelect;

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw ProblemError.fromZod(result.error);
  return result.data;
}

/** Path params that are not UUIDs can never match a row: answer 404, not 422. */
function parseParams<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ProblemError(404, 'NOT_FOUND');
  return result.data;
}

/** Keeps a short lowercase extension from the user's filename; the name itself is not stored. */
function extensionOf(filename: string): string {
  return /\.[a-z0-9]{1,5}$/i.exec(filename)?.[0].toLowerCase() ?? '';
}

export function registerUploadRoutes(app: FastifyInstance, deps: UploadDeps): void {
  const { db, storage, uploadsBucket } = deps;

  async function requireWorkspace(wid: string): Promise<void> {
    const [ws] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, wid));
    if (!ws) throw new ProblemError(404, 'NOT_FOUND', 'Workspace not found.');
  }

  async function requireAsset(wid: string, id: string): Promise<AssetRow> {
    const [row] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.workspaceId, wid), eq(assets.id, id)));
    if (!row) throw new ProblemError(404, 'NOT_FOUND', 'Asset not found.');
    return row;
  }

  async function toDto(row: AssetRow): Promise<AssetDto> {
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      bytes: row.bytes,
      durationSec: row.durationSec,
      width: row.width,
      height: row.height,
      fps: row.fps,
      sha256: row.sha256,
      phash: row.phash,
      rejectionCode: (row.rejectionCode as AssetDto['rejectionCode']) ?? null,
      attestedAt: row.attestedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      ...(row.status === 'ready'
        ? { readUrl: await storage.createReadUrl(fromGsUri(row.gcsPath), READ_URL_TTL_SEC) }
        : {}),
    };
  }

  async function reject(row: AssetRow, code: AssetDto['rejectionCode'] & string, detail: string) {
    await db
      .update(assets)
      .set({ status: 'rejected', rejectionCode: code })
      .where(eq(assets.id, row.id));
    return new ProblemError(422, code, detail);
  }

  /** PRD 9.2: create an asset and a resumable upload URL. */
  app.post('/v1/workspaces/:wid/uploads', async (req, reply) => {
    const { wid } = parseParams(WorkspaceParams, req.params);
    const body = parse(CreateUploadRequest, req.body);
    await requireWorkspace(wid);
    if (body.bytes > UPLOAD_LIMITS.maxBytes) {
      throw new ProblemError(
        413,
        'FILE_TOO_LARGE',
        `Files are limited to ${UPLOAD_LIMITS.maxBytes} bytes.`,
      );
    }
    const music = body.kind === 'music';
    if (!body.mime.startsWith('video/') && !(music && body.mime.startsWith('audio/'))) {
      throw new ProblemError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        music ? 'Upload an audio file.' : 'Upload a video file.',
      );
    }

    const id = uuidv7();
    const ref = { bucket: uploadsBucket, key: `${wid}/${id}${extensionOf(body.filename)}` };
    const upload = await storage.createResumableUpload(ref, {
      contentType: body.mime,
      bytes: body.bytes,
      ttlSec: UPLOAD_URL_TTL_SEC,
    });
    await db.insert(assets).values({
      id,
      workspaceId: wid,
      kind: body.kind,
      gcsPath: toGsUri(ref),
      bytes: body.bytes,
      status: 'pending_upload',
      attestedAt: new Date(),
    });

    const response: CreateUploadResponse = {
      assetId: id,
      uploadUrl: upload.uploadUrl,
      expiresAt: upload.expiresAt.toISOString(),
    };
    return reply.code(201).send(response);
  });

  /** PRD 9.2: mark the upload done and validate it with ffprobe (PRD UP-2, UP-3). */
  app.post('/v1/workspaces/:wid/assets/:id/complete', async (req) => {
    const { wid, id } = parseParams(AssetParams, req.params);
    let row = await requireAsset(wid, id);
    const kind = UploadKind.safeParse(row.kind);
    if (!kind.success) {
      throw new ProblemError(
        409,
        'INVALID_STATE',
        'Only uploaded references, sources and music can be completed.',
      );
    }
    // Idempotent: completing again returns the earlier outcome.
    if (row.status === 'ready') return toDto(row);
    if (row.status === 'rejected') {
      throw new ProblemError(
        422,
        (row.rejectionCode ?? 'CORRUPT_FILE') as never,
        'This upload was rejected.',
      );
    }

    const ref = fromGsUri(row.gcsPath);
    const stored = await storage.size(ref);
    if (stored === null || stored !== row.bytes) {
      throw new ProblemError(
        409,
        'UPLOAD_INCOMPLETE',
        stored === null
          ? 'No bytes have been uploaded yet.'
          : `Received ${stored} of ${row.bytes} bytes; finish the upload first.`,
      );
    }
    await db.update(assets).set({ status: 'uploaded' }).where(eq(assets.id, id));

    const input = storage.internalReadUrl(ref);
    if (kind.data === 'music') {
      let audio;
      try {
        audio = checkAudio(await ffprobe(input));
      } catch (err) {
        if (err instanceof ProbeFailed)
          throw await reject(row, 'CORRUPT_FILE', 'The audio could not be read.');
        throw err;
      }
      if (!audio.ok) throw await reject(row, audio.code, audio.detail);
      const digest = await sha256(await storage.read(ref));
      [row] = (await db
        .update(assets)
        .set({
          status: 'ready',
          durationSec: audio.durationSec,
          sha256: digest,
          rejectionCode: null,
        })
        .where(eq(assets.id, id))
        .returning()) as [AssetRow];
      return toDto(row);
    }
    let check;
    try {
      check = checkMedia(kind.data, await ffprobe(input));
    } catch (err) {
      if (err instanceof ProbeFailed)
        throw await reject(row, 'CORRUPT_FILE', 'The video could not be read.');
      throw err;
    }
    if (!check.ok) throw await reject(row, check.code, check.detail);

    let phash: string;
    try {
      phash = await perceptualHash(input, check.metadata.durationSec);
    } catch {
      throw await reject(
        row,
        'CORRUPT_FILE',
        `Frames at ${PHASH_SAMPLES.join(', ')} of the video could not be decoded.`,
      );
    }
    const digest = await sha256(await storage.read(ref));

    [row] = (await db
      .update(assets)
      .set({ status: 'ready', ...check.metadata, sha256: digest, phash, rejectionCode: null })
      .where(eq(assets.id, id))
      .returning()) as [AssetRow];
    return toDto(row);
  });

  /** PRD 9.2: status, metadata and a short-lived read URL. */
  app.get('/v1/workspaces/:wid/assets/:id', async (req) => {
    const { wid, id } = parseParams(AssetParams, req.params);
    return toDto(await requireAsset(wid, id));
  });
}
