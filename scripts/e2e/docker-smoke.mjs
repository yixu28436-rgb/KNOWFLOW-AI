#!/usr/bin/env node
/**
 * Deployment smoke test for a running KnowFlow AI stack (Docker Compose / any
 * nginx-fronted deployment). Exercises the real public entry point:
 *
 *   nginx / -> SPA + security headers + SPA fallback
 *   /api/health -> 200 + database ok
 *   CSRF-protected first-run setup (uses SETUP_TOKEN from .env when required)
 *   authenticated upload -> processing -> original download -> backup download
 *
 * Usage:
 *   node scripts/e2e/docker-smoke.mjs
 * Env:
 *   SMOKE_BASE_URL   default http://127.0.0.1:8080
 *   SETUP_TOKEN      first-run token (falls back to repo-root .env)
 *   SMOKE_USERNAME / SMOKE_PASSWORD  used only if the instance is already set up
 *
 * It never prints secrets. Designed for a fresh CI stack; on an initialized
 * instance it logs in with SMOKE_USERNAME/SMOKE_PASSWORD instead.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');

// Load repo-root .env only for the setup token (env vars already set win).
try {
  if (existsSync(resolve(repoRoot, '.env'))) process.loadEnvFile(resolve(repoRoot, '.env'));
} catch {
  // A malformed .env should not crash the smoke test; explicit env still works.
}

const SETUP_TOKEN = (process.env.SETUP_TOKEN || '').trim();
const SMOKE_USERNAME = process.env.SMOKE_USERNAME || 'e2e-owner';
const SMOKE_PASSWORD = process.env.SMOKE_PASSWORD || 'e2e-owner-password-123';

const cookies = new Map();
let csrfToken = '';
const checks = [];

function ok(condition, label, detail = '') {
  checks.push({ label, pass: Boolean(condition), detail });
  if (condition) {
    console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return Boolean(condition);
}

function rememberCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function cookieHeader() {
  return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function request(method, path, { json, form, raw = false, headers = {}, sendOrigin = true } = {}) {
  const h = { Accept: 'application/json', ...headers };
  if (cookies.size > 0) h.Cookie = cookieHeader();
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (mutating && csrfToken && !('X-CSRF-Token' in headers)) h['X-CSRF-Token'] = csrfToken;
  if (mutating && sendOrigin) h.Origin = BASE;
  let body;
  if (json !== undefined) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form !== undefined) {
    body = form;
  }
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body, redirect: 'manual' });
  rememberCookies(res);
  if (raw) {
    const buffer = Buffer.from(await res.arrayBuffer());
    return { res, buffer };
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { res, data, text };
}

function expectStatus(result, allowed, label) {
  const allowedList = Array.isArray(allowed) ? allowed : [allowed];
  return ok(allowedList.includes(result.res.status), label, `HTTP ${result.res.status}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(fn, { timeoutMs = 90_000, intervalMs = 1000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${last === undefined ? '' : ` (last: ${JSON.stringify(last)})`}`);
}

async function main() {
  console.log(`KnowFlow AI deployment smoke test → ${BASE}\n`);

  // ---- 1. public health through nginx ---------------------------------------
  const health = await request('GET', '/api/health');
  ok(
    health.res.status === 200 && health.data?.status === 'ok' && health.data?.database === 'ok',
    'GET /api/health via nginx',
    `HTTP ${health.res.status} status=${health.data?.status} db=${health.data?.database}`,
  );

  // ---- 2. web shell + security headers + SPA fallback -----------------------
  const home = await request('GET', '/', { raw: false, headers: { Accept: 'text/html' } });
  ok(home.res.status === 200 && /<div id="root">/.test(home.text ?? ''), 'GET / serves the app shell', `HTTP ${home.res.status}`);
  const csp = home.res.headers.get('content-security-policy') ?? '';
  ok(csp.includes("default-src 'self'") && csp.includes("script-src 'self'"), 'CSP header present on app shell', csp.slice(0, 60) + '…');
  ok(home.res.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff');
  ok(home.res.headers.get('x-frame-options') === 'SAMEORIGIN', 'X-Frame-Options: SAMEORIGIN');
  ok(!/cdn\.|googleapis|jsdelivr|unpkg/i.test(home.text ?? ''), 'no external CDN references in index.html');

  const deep = await request('GET', '/library', { headers: { Accept: 'text/html' } });
  ok(
    deep.res.status === 200 && /<div id="root">/.test(deep.text ?? ''),
    'SPA fallback works for /library',
    `HTTP ${deep.res.status} content-type=${deep.res.headers.get('content-type')}`,
  );

  // Authentication runs before routing, so an unauthenticated unknown /api path
  // must be rejected with the normal 401 envelope; the 404 check is done after
  // login below (information disclosure is avoided either way).
  const mayMissingApi = await request('GET', '/api/this-route-does-not-exist');
  ok(
    mayMissingApi.res.status === 401 && mayMissingApi.data?.error?.code === 'UNAUTHENTICATED',
    'unauthenticated unknown API route → JSON 401',
    `HTTP ${mayMissingApi.res.status}`,
  );

  const postgresReachable = await request('GET', '/api/system/health');
  ok(postgresReachable.res.status === 401, 'unauthenticated /api/system/health → 401', `HTTP ${postgresReachable.res.status}`);

  // ---- 3. auth status + first-run setup / login ------------------------------
  const status = await request('GET', '/api/auth/status');
  ok(status.res.status === 200, 'GET /api/auth/status', `HTTP ${status.res.status}`);
  csrfToken = status.data?.csrfToken || '';
  ok(typeof csrfToken === 'string' && csrfToken.length > 0, 'csrf token issued');
  ok(cookies.has('kf_csrf'), 'kf_csrf cookie set');
  csrfToken = status.data?.csrfToken || csrfToken;

  let user = null;
  if (status.data?.setupRequired) {
    ok(status.data?.setupAllowed !== false, 'first-run setup is allowed', `setupTokenRequired=${status.data?.setupTokenRequired}`);
    if (status.data?.setupTokenRequired && !SETUP_TOKEN) {
      throw new Error('setup token required but SETUP_TOKEN is not set (export it or make sure repo .env has SETUP_TOKEN)');
    }
    const setup = await request('POST', '/api/auth/setup', {
      json: {
        username: SMOKE_USERNAME,
        password: SMOKE_PASSWORD,
        ...(status.data?.setupTokenRequired ? { setupToken: SETUP_TOKEN } : {}),
      },
    });
    expectStatus(setup, 200, 'POST /api/auth/setup');
    user = setup.data?.user;
    csrfToken = setup.data?.csrfToken || csrfToken;
    ok(user?.username === SMOKE_USERNAME, 'owner account created', `username=${user?.username}`);
    ok(cookies.has('kf_session'), 'kf_session cookie set');
  } else {
    const login = await request('POST', '/api/auth/login', { json: { username: SMOKE_USERNAME, password: SMOKE_PASSWORD } });
    expectStatus(login, 200, 'POST /api/auth/login (instance already initialized)');
    user = login.data?.user;
    csrfToken = login.data?.csrfToken || csrfToken;
    ok(Boolean(user?.id), 'logged in as existing owner', `username=${user?.username}`);
  }

  // CSRF must be enforced on mutations.
  const noCsrf = await request('POST', '/api/folders', { json: { name: 'smoke-no-csrf' }, headers: { 'X-CSRF-Token': '' }, sendOrigin: false });
  ok(noCsrf.res.status === 403, 'mutation without CSRF header is rejected', `HTTP ${noCsrf.res.status} code=${noCsrf.data?.error?.code}`);

  // Authenticated unknown API route must be a JSON 404 (not an SPA HTML page).
  const missingApi = await request('GET', '/api/this-route-does-not-exist');
  ok(
    missingApi.res.status === 404 && missingApi.data?.error?.code === 'NOT_FOUND',
    'authenticated unknown API route → JSON 404',
    `HTTP ${missingApi.res.status}`,
  );

  // ---- 4. upload → ingest → download -----------------------------------------
  const marker = `KnowFlowDockerSmoke-${Date.now()}`;
  const uploadContent = `# Docker smoke test\n\n${marker}\n\nThis synthetic document verifies upload, ingestion, search and download in the deployed stack.\n`;
  const form = new FormData();
  form.append('files', new File([uploadContent], 'docker-smoke.md', { type: 'text/markdown' }));
  const upload = await request('POST', '/api/documents/upload', { form });
  expectStatus(upload, 200, 'POST /api/documents/upload');
  const uploadedDoc = upload.data?.uploaded?.[0];
  ok(Boolean(uploadedDoc?.id), 'document created', uploadedDoc ? `${uploadedDoc.originalFilename} (${uploadedDoc.processingStatus})` : JSON.stringify(upload.data?.failed ?? upload.data));
  ok(upload.data?.failed?.length === 0, 'no upload failures');
  if (!uploadedDoc?.id) throw new Error('upload did not return a document id');

  const docId = uploadedDoc.id;
  const processed = await poll(
    async () => {
      const r = await request('GET', `/api/documents/${docId}`);
      if (r.res.status !== 200) return false;
      const st = r.data?.processingStatus;
      return ['ready', 'partial', 'failed'].includes(st) ? r.data : false;
    },
    { timeoutMs: 120_000, intervalMs: 1000, label: 'document ingest' },
  );
  ok(processed.processingStatus === 'ready', 'ingest finished ready', `status=${processed.processingStatus} chunks=${processed.chunkCount}`);
  ok(processed.aiStatus === 'not_configured', 'AI status = not_configured (no model configured)', `aiStatus=${processed.aiStatus}`);

  // backup/re-ingest? no. Verify original bytes are served unchanged.
  const file = await request('GET', `/api/documents/${docId}/file`, { raw: true });
  ok(file.res.status === 200 && file.buffer.toString('utf8') === uploadContent, 'original file downloads unchanged', `HTTP ${file.res.status} ${file.buffer.length}B`);
  ok(file.res.headers.get('x-content-type-options') === 'nosniff', 'download has nosniff header');

  // Search (keyword) should find the unique marker.
  const search = await request('GET', `/api/search?q=${encodeURIComponent(marker)}&mode=keyword`);
  ok(search.res.status === 200 && (search.data?.results?.length ?? 0) > 0, 'keyword search finds uploaded content', `results=${search.data?.results?.length}`);
  ok(search.data?.results?.[0]?.documentId === docId, 'search result points at the uploaded document');

  // Unauthenticated access to document bytes must fail.
  const savedCookies = new Map(cookies);
  cookies.clear();
  const anonFile = await request('GET', `/api/documents/${docId}/file`, { raw: true });
  ok(anonFile.res.status === 401, 'original file requires authentication', `HTTP ${anonFile.res.status}`);
  for (const [k, v] of savedCookies) cookies.set(k, v);

  // ---- 5. backup create + download -------------------------------------------
  const backup = await request('POST', '/api/backups', { json: { note: 'docker smoke test' } });
  expectStatus(backup, [200, 201], 'POST /api/backups');
  let record = backup.data?.id ? backup.data : backup.data?.backup ?? null;
  ok(Boolean(record?.id), 'backup record returned', record ? `status=${record.status}` : JSON.stringify(backup.data));
  if (record?.id) {
    if (record.status !== 'completed') {
      record = await poll(
        async () => {
          const list = await request('GET', '/api/backups');
          const found = list.data?.items?.find((b) => b.id === record.id);
          return found && found.status !== 'running' ? found : false;
        },
        { timeoutMs: 60_000, intervalMs: 1000, label: 'backup completion' },
      );
    }
    ok(record.status === 'completed', 'backup completed', `status=${record.status}`);
    const download = await request('GET', `/api/backups/${record.id}/download`, { raw: true });
    const isGzip = download.buffer.length > 2 && download.buffer[0] === 0x1f && download.buffer[1] === 0x8b;
    ok(download.res.status === 200 && isGzip, 'backup downloads as tar.gz', `HTTP ${download.res.status} ${download.buffer.length}B gzip=${isGzip}`);
  }

  // ---- 6. settings / jobs sanity ---------------------------------------------
  const settings = await request('GET', '/api/settings');
  ok(settings.res.status === 200 && settings.data?.externalAiConsent === false, 'external AI consent defaults to false', `HTTP ${settings.res.status}`);
  const jobs = await request('GET', '/api/jobs');
  ok(jobs.res.status === 200 && Array.isArray(jobs.data?.items) && jobs.data.items.length > 0, 'job queue visible', `jobs=${jobs.data?.items?.length}`);

  const failed = checks.filter((c) => !c.pass);
  console.log(`\n${failed.length === 0 ? 'SMOKE PASS' : `SMOKE FAIL (${failed.length}/${checks.length})`}: ${checks.length - failed.length}/${checks.length} checks passed.`);
  if (failed.length > 0) {
    for (const f of failed) console.error(`  failed: ${f.label} — ${f.detail}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`\nSMOKE ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
