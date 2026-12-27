#!/usr/bin/env node
/**
 * KnowFlow AI API container healthcheck.
 *
 * Runs inside the API image (Node 24, no curl needed). Exits 0 only when
 * /api/health returns HTTP 200 with { status: "ok", database: "ok" };
 * exits 1 otherwise. Kept dependency-free; never prints secrets.
 */
const port = process.env.PORT || '8787';
const url = `http://127.0.0.1:${port}/api/health`;

try {
  const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
  const body = await res.json().catch(() => null);
  if (res.ok && body?.status === 'ok' && body?.database === 'ok') {
    process.exit(0);
  }
  console.error(
    `unhealthy: HTTP ${res.status} status=${String(body?.status)} database=${String(body?.database)}`,
  );
} catch (error) {
  console.error(`unhealthy: ${error instanceof Error ? error.message : String(error)}`);
}
process.exit(1);
