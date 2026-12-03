import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { LOCAL_WORKSPACE_ID, createDb, runMigrations, seed } from '@replicut/db';
import type { AssetDto, CreateUploadResponse, MusicTrackDto, Problem } from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { FakeGcsStorage } from '../src/storage/fake-gcs.js';
import { makeMediaFixtures, type MediaFixtures } from './media-fixtures.js';

const BUCKET = 'replicut-uploads';
const base = `/v1/workspaces/${LOCAL_WORKSPACE_ID}`;

let pgContainer: StartedPostgreSqlContainer;
let gcsContainer: StartedTestContainer;
let handle: ReturnType<typeof createDb>;
let storage: FakeGcsStorage;
let storageUrl: string;
let app: FastifyInstance;
let media: MediaFixtures;

beforeAll(async () => {
  [pgContainer, gcsContainer] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new GenericContainer('fsouza/fake-gcs-server:1.52')
      .withCommand(['-scheme=http', '-port=4443', '-backend=memory'])
      .withExposedPorts(4443)
      .withWaitStrategy(Wait.forListeningPorts())
      .start(),
  ]);
  media = makeMediaFixtures();
  storageUrl = `http://${gcsContainer.getHost()}:${gcsContainer.getMappedPort(4443)}`;
  storage = new FakeGcsStorage({ internalUrl: storageUrl, publicUrl: storageUrl });
  await storage.ensureBucket(BUCKET);
  handle = createDb(pgContainer.getConnectionUri(), 2);
  await runMigrations(handle.db);
  await seed(handle.db);
  app = buildApp({
    pingDb: async () => {},
    uploads: { db: handle.db, storage, uploadsBucket: BUCKET },
  });
});

afterAll(async () => {
  await app?.close();
  await handle?.pool.end();
  await Promise.all([pgContainer?.stop(), gcsContainer?.stop()]);
  if (media) rmSync(media.dir, { recursive: true, force: true });
});

const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

async function createUpload(
  kind: 'reference' | 'source' | 'music',
  file: string,
  mime = 'video/mp4',
) {
  const bytes = readFileSync(file).length;
  const res = await app.inject({
    method: 'POST',
    url: `${base}/uploads`,
    payload: { kind, filename: 'clip.MP4', bytes, mime, attestation: true },
  });
  expect(res.statusCode).toBe(201);
  return res.json<CreateUploadResponse>();
}

/** Browser side: PUT the bytes straight to storage, optionally in two resumable chunks. */
async function putBytes(uploadUrl: string, file: string, chunks = 1): Promise<void> {
  const data = readFileSync(file);
  if (chunks === 1) {
    const res = await fetch(uploadUrl, { method: 'PUT', body: data });
    expect(res.ok).toBe(true);
    return;
  }
  // GCS resumable chunks (except the last) must be multiples of 256 KiB; fake-gcs accepts any size.
  const split = Math.floor(data.length / 2);
  const first = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-range': `bytes 0-${split - 1}/*` },
    body: data.subarray(0, split),
  });
  expect(first.status).toBe(308);
  const last = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-range': `bytes ${split}-${data.length - 1}/${data.length}` },
    body: data.subarray(split),
  });
  expect(last.ok).toBe(true);
}

const complete = (assetId: string) =>
  app.inject({ method: 'POST', url: `${base}/assets/${assetId}/complete` });

async function uploadAndComplete(kind: 'reference' | 'source', file: string) {
  const { assetId, uploadUrl } = await createUpload(kind, file);
  await putBytes(uploadUrl, file);
  return { assetId, res: await complete(assetId) };
}

describe('upload flow', () => {
  it('uploads straight to storage, then validates and fingerprints the video', async () => {
    const { assetId, uploadUrl, expiresAt } = await createUpload('source', media.source);
    // The api hands out a storage URL; the bytes never pass through the api.
    expect(new URL(uploadUrl).origin).toBe(storageUrl);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    await putBytes(uploadUrl, media.source);
    const stored = Buffer.from(
      await new Response(
        await storage.read({ bucket: BUCKET, key: `${LOCAL_WORKSPACE_ID}/${assetId}.mp4` }),
      ).arrayBuffer(),
    );
    expect(sha(stored)).toBe(sha(readFileSync(media.source)));

    const res = await complete(assetId);
    expect(res.statusCode).toBe(200);
    const asset = res.json<AssetDto>();
    expect(asset).toMatchObject({
      id: assetId,
      kind: 'source',
      status: 'ready',
      width: 64,
      height: 64,
      fps: 10,
      sha256: sha(readFileSync(media.source)),
      rejectionCode: null,
    });
    expect(asset.durationSec).toBeCloseTo(2, 1);
    expect(asset.phash).toMatch(/^[0-9a-f]{48}$/);
    expect(asset.attestedAt).not.toBeNull();

    // GET returns a read URL that serves the same bytes.
    const got = (
      await app.inject({ method: 'GET', url: `${base}/assets/${assetId}` })
    ).json<AssetDto>();
    expect(got.status).toBe('ready');
    expect(got.readUrl).toBeDefined();
    const download = await fetch(String(got.readUrl));
    expect(sha(Buffer.from(await download.arrayBuffer()))).toBe(asset.sha256);
  });

  it('accepts an upload sent as resumable chunks', async () => {
    const { assetId, uploadUrl } = await createUpload('source', media.source);
    await putBytes(uploadUrl, media.source, 2);
    expect((await complete(assetId)).json<AssetDto>().status).toBe('ready');
  });

  it('refuses to complete before the bytes have arrived', async () => {
    const { assetId } = await createUpload('source', media.source);
    const res = await complete(assetId);
    expect(res.statusCode).toBe(409);
    expect(res.json<Problem>().code).toBe('UPLOAD_INCOMPLETE');
    const got = (
      await app.inject({ method: 'GET', url: `${base}/assets/${assetId}` })
    ).json<AssetDto>();
    expect(got.status).toBe('pending_upload');
  });

  it('gives the same reference uploaded twice the same fingerprints', async () => {
    const a = (await uploadAndComplete('reference', media.source)).res.json<AssetDto>();
    const b = (await uploadAndComplete('reference', media.source)).res.json<AssetDto>();
    expect(a.id).not.toBe(b.id);
    expect(b.sha256).toBe(a.sha256);
    expect(b.phash).toBe(a.phash);
  });

  it('is idempotent: completing a ready asset again returns it unchanged', async () => {
    const { assetId, res } = await uploadAndComplete('source', media.source);
    const again = await complete(assetId);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(res.json());
  });
});

describe('ffprobe validation', () => {
  it.each([
    ['a source over 3 minutes', 'source', 'longSource', 'SOURCE_TOO_LONG'],
    ['a reference over 90 seconds', 'reference', 'longReference', 'REFERENCE_TOO_LONG'],
    ['an audio-only file', 'source', 'audioOnly', 'NO_VIDEO_STREAM'],
    ['a truncated file', 'source', 'truncated', 'CORRUPT_FILE'],
  ] as const)('rejects %s with %s', async (_name, kind, fixture, code) => {
    const { assetId, res } = await uploadAndComplete(kind, media[fixture]);
    expect(res.statusCode).toBe(422);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json<Problem>()).toMatchObject({ status: 422, code });

    const got = (
      await app.inject({ method: 'GET', url: `${base}/assets/${assetId}` })
    ).json<AssetDto>();
    expect(got).toMatchObject({ status: 'rejected', rejectionCode: code });
    expect(got.readUrl).toBeUndefined();
  });
});

describe('upload request validation', () => {
  const valid = {
    kind: 'source',
    filename: 'a.mp4',
    bytes: 1000,
    mime: 'video/mp4',
    attestation: true,
  };
  const post = (payload: object, wid = LOCAL_WORKSPACE_ID) =>
    app.inject({ method: 'POST', url: `/v1/workspaces/${wid}/uploads`, payload });

  it.each([
    ['without attestation', { ...valid, attestation: undefined }],
    ['with attestation false', { ...valid, attestation: false }],
    ['with an unknown kind', { ...valid, kind: 'sticker' }],
    ['with zero bytes', { ...valid, bytes: 0 }],
  ])('rejects a request %s with 422', async (_name, payload) => {
    const res = await post(payload);
    expect(res.statusCode).toBe(422);
    expect(res.json<Problem>()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('rejects files over 500 MB with 413', async () => {
    const res = await post({ ...valid, bytes: 500 * 1024 * 1024 + 1 });
    expect(res.statusCode).toBe(413);
    expect(res.json<Problem>().code).toBe('FILE_TOO_LARGE');
  });

  it('rejects non-video files with 415', async () => {
    const res = await post({ ...valid, mime: 'image/png' });
    expect(res.statusCode).toBe(415);
    expect(res.json<Problem>().code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it.each(['0193aaaa-0000-7000-8000-000000000999', 'not-a-uuid'])(
    'answers 404 for workspace %s',
    async (wid) => {
      const res = await post(valid, wid);
      expect(res.statusCode).toBe(404);
      expect(res.json<Problem>().code).toBe('NOT_FOUND');
    },
  );

  it('answers 404 for an unknown asset', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `${base}/assets/0193aaaa-0000-7000-8000-000000000999`,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('music library (engine 7)', () => {
  it('takes an audio upload into the library and lists it with a preview URL', async () => {
    const { assetId, uploadUrl } = await createUpload('music', media.audioOnly, 'audio/mp4');
    await putBytes(uploadUrl, media.audioOnly);
    const done = await complete(assetId);
    expect(done.statusCode).toBe(200);
    expect(done.json<AssetDto>()).toMatchObject({ kind: 'music', status: 'ready', phash: null });

    const res = await app.inject({
      method: 'POST',
      url: `${base}/music-tracks`,
      payload: { assetId, title: ' My beat ', artist: 'Me' },
    });
    expect(res.statusCode).toBe(201);
    const track = res.json<MusicTrackDto>();
    expect(track).toMatchObject({ title: 'My beat', artist: 'Me', source: 'upload' });
    expect(track.licence).toMatch(/rights/);
    expect(track.durationSec).toBeCloseTo(2, 0);

    const list = (await app.inject({ method: 'GET', url: `${base}/music-tracks` })).json<
      MusicTrackDto[]
    >();
    expect(list.map((t) => t.id)).toContain(track.id);
    const preview = await fetch(String(list.find((t) => t.id === track.id)?.previewUrl));
    expect(sha(Buffer.from(await preview.arrayBuffer()))).toBe(sha(readFileSync(media.audioOnly)));
  });

  it('accepts audio only for music, and checks the music file with ffprobe', async () => {
    const source = await app.inject({
      method: 'POST',
      url: `${base}/uploads`,
      payload: {
        kind: 'source',
        filename: 'a.m4a',
        bytes: 10,
        mime: 'audio/mp4',
        attestation: true,
      },
    });
    expect(source.statusCode).toBe(415);

    const { assetId, uploadUrl } = await createUpload('music', media.truncated, 'video/mp4');
    await putBytes(uploadUrl, media.truncated);
    const res = await complete(assetId);
    expect(res.statusCode).toBe(422);
    expect(res.json<Problem>().code).toBe('CORRUPT_FILE');
  });

  it('refuses to add an asset that is not a ready music upload', async () => {
    const { assetId } = await uploadAndComplete('source', media.source);
    const res = await app.inject({
      method: 'POST',
      url: `${base}/music-tracks`,
      payload: { assetId, title: 'x' },
    });
    expect(res.statusCode).toBe(404);
  });
});
