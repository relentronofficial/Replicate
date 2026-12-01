export const dynamic = 'force-dynamic';

/** Liveness for the web container. */
export function GET() {
  return Response.json({ status: 'ok', service: 'web' });
}
