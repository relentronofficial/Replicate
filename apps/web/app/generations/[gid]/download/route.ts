import { WORKSPACE_ID } from '../../../../lib/config';

export const dynamic = 'force-dynamic';

/**
 * Same-origin download of a finished Reel. Browsers ignore `download` on cross-origin links, and
 * fake-gcs-server cannot sign URLs with Content-Disposition (Cloud Storage can), so the web app
 * streams the file with an attachment header.
 */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ gid: string }> },
): Promise<Response> {
  const { gid } = await ctx.params;
  const api = process.env['API_INTERNAL_URL'] ?? 'http://localhost:4000';
  const res = await fetch(
    `${api}/v1/workspaces/${WORKSPACE_ID}/generations/${encodeURIComponent(gid)}/download`,
    {
      method: 'POST',
      cache: 'no-store',
    },
  );
  if (!res.ok)
    return new Response(res.body, {
      status: res.status,
      headers: { 'content-type': 'application/problem+json' },
    });
  const { url } = (await res.json()) as { url: string };
  // The read URL is for browsers; inside the stack, storage has another address.
  const publicBase = process.env['STORAGE_PUBLIC_URL'];
  const internalBase = process.env['STORAGE_INTERNAL_URL'];
  const fetchUrl =
    publicBase && internalBase && url.startsWith(publicBase)
      ? internalBase + url.slice(publicBase.length)
      : url;
  const file = await fetch(fetchUrl, { cache: 'no-store' });
  if (!file.ok || !file.body) return new Response('Reel not found', { status: 502 });
  const headers = new Headers({
    'content-type': 'video/mp4',
    'content-disposition': `attachment; filename="replicut-${gid.slice(0, 8)}.mp4"`,
  });
  const length = file.headers.get('content-length');
  if (length) headers.set('content-length', length);
  return new Response(file.body, { headers });
}
