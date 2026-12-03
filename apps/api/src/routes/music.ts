import { assets, musicTracks, workspaces, type Database } from '@replicut/db';
import { CreateMusicTrackRequest, type MusicTrackDto } from '@replicut/schemas';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ProblemError } from '../problem.js';
import { fromGsUri, type ObjectStorage } from '../storage/object-storage.js';

export interface MusicDeps {
  db: Database;
  storage: ObjectStorage;
}

const PREVIEW_URL_TTL_SEC = 10 * 60;
type TrackRow = typeof musicTracks.$inferSelect;

/**
 * Engine 7: the workspace's music library. It holds the creator's own uploads (they confirm the
 * rights when uploading, PRD LEG-1) and tracks composed for their Reels. Nothing here comes from
 * a reference video.
 */
export function registerMusicRoutes(app: FastifyInstance, deps: MusicDeps): void {
  const { db, storage } = deps;

  const params = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => {
    const r = schema.safeParse(value);
    if (!r.success) throw new ProblemError(404, 'NOT_FOUND');
    return r.data;
  };

  async function toDto(row: TrackRow): Promise<MusicTrackDto> {
    return {
      id: row.id,
      title: row.title,
      artist: row.artist,
      source: row.source,
      licence: row.licence,
      durationSec: row.durationSec,
      bpm: row.bpm,
      createdAt: row.createdAt.toISOString(),
      previewUrl: await storage.createReadUrl(fromGsUri(row.gcsPath), PREVIEW_URL_TTL_SEC),
    };
  }

  app.get('/v1/workspaces/:wid/music-tracks', async (req) => {
    const { wid } = params(z.object({ wid: z.uuid() }), req.params);
    const rows = await db
      .select()
      .from(musicTracks)
      .where(eq(musicTracks.workspaceId, wid))
      .orderBy(desc(musicTracks.createdAt))
      .limit(100);
    return Promise.all(rows.map(toDto));
  });

  app.post('/v1/workspaces/:wid/music-tracks', async (req, reply) => {
    const { wid } = params(z.object({ wid: z.uuid() }), req.params);
    const body = CreateMusicTrackRequest.safeParse(req.body);
    if (!body.success) throw ProblemError.fromZod(body.error);
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, wid));
    if (!ws) throw new ProblemError(404, 'NOT_FOUND', 'Workspace not found.');
    const [asset] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.workspaceId, wid), eq(assets.id, body.data.assetId)));
    if (!asset || asset.kind !== 'music') {
      throw new ProblemError(404, 'NOT_FOUND', 'Music upload not found.');
    }
    if (asset.status !== 'ready') {
      throw new ProblemError(409, 'INVALID_STATE', 'Finish the upload first.');
    }
    const [row] = await db
      .insert(musicTracks)
      .values({
        workspaceId: wid,
        source: 'upload',
        title: body.data.title,
        artist: body.data.artist ?? null,
        licence: 'Uploaded by the creator, who confirmed they have the rights to use it.',
        durationSec: asset.durationSec,
        gcsPath: asset.gcsPath,
      })
      .returning();
    if (!row) throw new Error('insert music track returned no row');
    return reply.code(201).send(await toDto(row));
  });
}
