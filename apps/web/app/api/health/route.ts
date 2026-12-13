export const dynamic = 'force-dynamic';

/** Liveness check for the uptime monitor (step 01 section 4.8). It reveals nothing about configuration. */
export function GET(): Response {
  return Response.json({ status: 'ok', service: 'web' }, { headers: { 'cache-control': 'no-store' } });
}
