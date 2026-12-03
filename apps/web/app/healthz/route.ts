export const dynamic = 'force-dynamic';

/** Liveness for the web container, with the deployed build (the deploy waits for its own). */
export function GET() {
  return Response.json({
    status: 'ok',
    service: 'web',
    version: process.env['APP_VERSION'] ?? 'dev',
  });
}
