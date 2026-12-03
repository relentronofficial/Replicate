import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

const upstream = () => process.env['API_INTERNAL_URL'] ?? 'http://localhost:4000';

/**
 * Same-origin proxy from the browser to the api. Streams bodies both ways, so Server-Sent Events
 * pass straight through. Media never comes this way: uploads go directly to storage.
 */
async function proxy(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await ctx.params;
  const url = `${upstream()}/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  const headers: Record<string, string> = {};
  for (const name of ['content-type', 'accept', 'last-event-id']) {
    const value = req.headers.get(name);
    if (value) headers[name] = value;
  }
  const res = await fetch(url, {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
    cache: 'no-store',
    signal: req.signal,
  });
  const out = new Headers();
  for (const name of ['content-type', 'cache-control']) {
    const value = res.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(res.body, { status: res.status, headers: out });
}

export { proxy as GET, proxy as POST, proxy as PATCH };
