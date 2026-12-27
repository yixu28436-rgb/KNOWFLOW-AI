#!/usr/bin/env node
/**
 * Backup disaster-recovery (DR) test — self-contained, no Playwright needed.
 *
 * Proves that a backup downloaded from a running KnowFlow instance can be
 * restored into a FRESH database + EMPTY data directory with the CLI, without
 * any API session, and that the restored instance serves the original data:
 *
 *   1. reset the dedicated E2E database; start an API on an isolated port
 *   2. first-run setup → upload a document → folder/tag/collection → model
 *      with an encrypted dummy API key → create backup → download archive
 *   3. stop the API; reset the DB; use a brand-new DATA_DIR
 *   4. tampered archive must be rejected without modifying the target
 *   5. `node apps/api/src/cli/restore-backup.ts <archive> --confirm`
 *   6. start a new API on the restored DB/DATA_DIR; login with the ORIGINAL
 *      credentials; document bytes, search, folder/tag/collection and the
 *      encrypted model key are all back
 *   7. restart with a DIFFERENT APP_ENCRYPTION_KEY: the app still starts and
 *      serves data; the model reports hasApiKey=false + keyUnusable=true
 *
 * Uses only synthetic fixtures (tests/e2e/fixtures) and a throwaway database
 * whose name must contain "e2e" or "test". Never point E2E_DATABASE_URL at a
 * real database.
 *
 * Usage: node scripts/e2e/backup-dr.mjs
 * Env: E2E_DATABASE_URL (or DATABASE_URL → knowflow_e2e), APP_ENCRYPTION_KEY,
 *      SESSION_SECRET, E2E_DR_PORT (default 8794).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixturesDir = join(repoRoot, 'tests/e2e/fixtures');
const tmpDir = join(repoRoot, 'tests/e2e/.tmp');
const logFile = join(tmpDir, 'backup-dr.log');
const apiLog = join(tmpDir, 'backup-dr-api.log');
const dataDir = join(tmpDir, 'dr-data');
const restoredDataDir = join(tmpDir, 'dr-restored-data');
const archivePath = join(tmpDir, 'dr-backup.tar.gz');
const tamperedPath = join(tmpDir, 'dr-backup-tampered.tar.gz');
const port = Number(process.env.E2E_DR_PORT || 8794);
const base = `http://127.0.0.1:${port}`;
const OWNER = { username: process.env.E2E_DR_USERNAME || 'dr-owner', password: process.env.E2E_DR_PASSWORD || 'dr-owner-password-123' };

try {
  if (existsSync(join(repoRoot, '.env'))) process.loadEnvFile(join(repoRoot, '.env'));
} catch {
  // explicit env still works
}

mkdirSync(tmpDir, { recursive: true });
writeFileSync(logFile, '');
mkdirSync(join(tmpDir, 'dr'), { recursive: true });

const results = [];
function log(message) {
  console.log(`[dr] ${message}`);
  writeFileSync(logFile, `${new Date().toISOString()} ${message}\n`, { flag: 'a' });
}
function check(condition, label, detail = '') {
  results.push({ label, pass: Boolean(condition) });
  console.log(`  ${condition ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  return Boolean(condition);
}
function assert(condition, label, detail = '') {
  if (!check(condition, label, detail)) throw new Error(`assertion failed: ${label}${detail ? ` (${detail})` : ''}`);
}

function setupEnv() {
  let databaseUrl = process.env.E2E_DATABASE_URL;
  if (!databaseUrl) {
    const baseDb = process.env.DATABASE_URL;
    if (!baseDb) throw new Error('E2E_DATABASE_URL (or DATABASE_URL) is required');
    const url = new URL(baseDb);
    if (!/e2e/i.test(url.pathname)) url.pathname = '/knowflow_e2e';
    databaseUrl = url.toString();
  }
  const dbName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''));
  if (!/e2e|test/i.test(dbName)) throw new Error(`refusing database "${dbName}": DR test needs a dedicated e2e/test database`);
  return {
    databaseUrl,
    dbName,
    encryptionKey: process.env.APP_ENCRYPTION_KEY || randomBytes(32).toString('base64'),
    sessionSecret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'),
  };
}

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.cookies = new Map();
    this.csrfToken = '';
  }
  async request(method, path, { json, form, raw = false, headers = {}, csrf = true, origin = true } = {}) {
    const h = { Accept: 'application/json', ...headers };
    if (this.cookies.size > 0) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (mutating && csrf && this.csrfToken) h['X-CSRF-Token'] = this.csrfToken;
    if (mutating && origin) h.Origin = this.baseUrl;
    let body;
    if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form !== undefined) body = form;
    const res = await fetch(`${this.baseUrl}${path}`, { method, headers: h, body, redirect: 'manual' });
    for (const rawCookie of res.headers.getSetCookie?.() ?? []) {
      const pair = rawCookie.split(';')[0] ?? '';
      const eq = pair.indexOf('=');
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    if (raw) return { res, buffer: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { res, data, text };
  }
  async json(method, path, options = {}) {
    const { res, data, text } = await this.request(method, path, options);
    if (!res.ok) throw new Error(`${method} ${path} → HTTP ${res.status}: ${text.slice(0, 300)}`);
    return data;
  }
  async refreshCsrf() {
    const { res, data } = await this.request('GET', '/api/auth/status');
    if (!res.ok) throw new Error(`auth status → HTTP ${res.status}`);
    this.csrfToken = data.csrfToken || '';
    return data;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, { timeoutMs = 120_000, label = 'API', child } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`${label} exited early (code ${child.exitCode}); see ${apiLog}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(400);
  }
  throw new Error(`${label} not ready at ${url} (${last})`);
}

function stopProcess(child, name) {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null) return resolveStop();
    log(`stopping ${name} (pid ${child.pid})`);
    child.once('exit', () => resolveStop());
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 8000);
    timer.unref?.();
  });
}

let api = null;
let apiFd = null;

function baseEnv(cfg) {
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: String(port),
    SERVE_WEB: 'false',
    WEB_ORIGIN: base,
    DATABASE_URL: cfg.databaseUrl,
    APP_ENCRYPTION_KEY: cfg.encryptionKey,
    SESSION_SECRET: cfg.sessionSecret,
    SETUP_TOKEN: '',
    RATE_LIMIT_DISABLED: 'true',
    LOCAL_EMBEDDING_ENABLED: 'false',
    AUTO_MIGRATE: 'true',
    WORKER_ENABLED: 'true',
    LOG_LEVEL: 'warn',
  };
  delete env.ALLOW_DB_RESET;
  delete env.E2E_DATABASE_URL;
  return env;
}

async function startApi(cfg, dataDirectory, label) {
  const env = baseEnv(cfg);
  env.DATA_DIR = dataDirectory;
  apiFd = (await import('node:fs')).openSync(apiLog, 'a');
  api = spawn(process.execPath, ['apps/api/src/server.ts'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', apiFd, apiFd],
  });
  log(`starting API (${label}) on ${base}`);
  await waitForHttp(`${base}/api/health`, { timeoutMs: 120_000, label: `API (${label})`, child: api });
}

async function stopApi() {
  await stopProcess(api, 'api');
  api = null;
}

function resetDatabase(cfg) {
  const env = baseEnv(cfg);
  env.DATA_DIR = dataDir;
  env.ALLOW_DB_RESET = 'true';
  log('resetting E2E database (reset.ts)');
  const reset = spawnSync(process.execPath, ['packages/database/src/reset.ts'], { cwd: repoRoot, env, encoding: 'utf8' });
  if (reset.status !== 0) throw new Error(`reset failed: ${reset.stderr || reset.stdout}`);
  const seedEnv = baseEnv(cfg);
  delete seedEnv.ALLOW_DB_RESET;
  seedEnv.DATA_DIR = dataDir;
  log('migrating + seeding E2E database (seed.ts)');
  const seed = spawnSync(process.execPath, ['packages/database/src/seed.ts'], { cwd: repoRoot, env: seedEnv, encoding: 'utf8' });
  if (seed.status !== 0) throw new Error(`seed failed: ${seed.stderr || seed.stdout}`);
}

function runRestoreCli(cfg, archive, dataDirectory) {
  const env = baseEnv(cfg);
  env.DATA_DIR = dataDirectory;
  log(`restore CLI: ${archive}`);
  const result = spawnSync(process.execPath, ['apps/api/src/cli/restore-backup.ts', archive, '--confirm'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: 180_000,
  });
  let summary = null;
  try {
    summary = JSON.parse((result.stdout || '').trim().slice((result.stdout || '').indexOf('{')));
  } catch {
    summary = null;
  }
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', summary };
}

async function countUsers(cfg) {
  const requireFromDb = createRequire(join(repoRoot, 'packages/database/package.json'));
  const pg = requireFromDb('pg');
  const client = new pg.Client({ connectionString: cfg.databaseUrl });
  await client.connect();
  try {
    const result = await client.query('SELECT count(*)::int AS n FROM users');
    return result.rows[0].n;
  } finally {
    await client.end();
  }
}

async function waitForDocument(client, docId, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await client.json('GET', `/api/documents/${encodeURIComponent(docId)}`);
    if (['ready', 'partial', 'failed'].includes(last.processingStatus)) return last;
    await sleep(500);
  }
  throw new Error(`document ${docId} did not finish processing; last=${last?.processingStatus}`);
}

async function main() {
  const cfg = setupEnv();
  const manifest = JSON.parse(readFileSync(join(fixturesDir, 'manifest.json'), 'utf8'));
  const rag = manifest.valid.find((f) => f.key === 'rag');
  const originalContent = readFileSync(join(fixturesDir, rag.file));
  log(`database=${cfg.dbName} port=${port}`);

  // Clean working dirs and create the initial instance.
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(restoredDataDir, { recursive: true, force: true });
  rmSync(archivePath, { force: true });
  rmSync(tamperedPath, { force: true });
  rmSync(apiLog, { force: true });
  mkdirSync(dataDir, { recursive: true });

  resetDatabase(cfg);
  await startApi(cfg, dataDir, 'original');
  let client = new Client(base);
  await client.refreshCsrf();

  // First-run setup + data.
  const setup = await client.json('POST', '/api/auth/setup', { json: OWNER });
  assert(Boolean(setup.user?.id), 'first-run setup created owner');
  await client.refreshCsrf();

  const form = new FormData();
  form.append('files', new File([originalContent], 'rag-knowledge.md', { type: 'text/markdown' }));
  const uploaded = await client.json('POST', '/api/documents/upload', { form });
  const docId = uploaded.uploaded?.[0]?.id;
  assert(Boolean(docId), 'RAG fixture uploaded', `duplicates=${uploaded.duplicates?.length ?? 0}`);
  const processed = await waitForDocument(client, docId);
  assert(processed.processingStatus === 'ready', 'document processed ready', `chunks=${processed.chunkCount}`);

  const folder = await client.json('POST', '/api/folders', { json: { name: 'DR 资料库' } });
  const tag = await client.json('POST', '/api/tags', { json: { name: 'DR标签' } });
  const collections = await client.json('GET', '/api/collections');
  const collection = collections.items.find((c) => c.name === '人工智能');
  assert(Boolean(collection), 'preset collection 人工智能 exists');
  await client.json('PATCH', `/api/documents/${docId}`, {
    json: { folderId: folder.id, tagIds: [tag.id], collectionIds: [collection.id] },
  });

  // A model with an encrypted (dummy) API key must survive the backup.
  const model = await client.json('POST', '/api/models', {
    json: {
      role: 'chat',
      provider: 'openai-compatible',
      label: 'DR 加密密钥模型',
      baseUrl: 'http://127.0.0.1:8792/v1',
      model: 'dr-model',
      apiKey: 'dr-dummy-key-not-real',
      isExternal: false,
    },
  });
  assert(model.hasApiKey === true && model.isExternal === false, 'model with encrypted dummy key created');

  // Create + download the backup.
  const backup = await client.json('POST', '/api/backups', { json: { note: 'DR E2E backup' } });
  assert(Boolean(backup.id), 'backup record created', `status=${backup.status}`);
  let record = backup;
  if (record.status !== 'completed') {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const list = await client.json('GET', '/api/backups');
      record = list.items.find((b) => b.id === backup.id);
      if (record && record.status !== 'running') break;
      await sleep(800);
    }
  }
  assert(record.status === 'completed', 'backup completed', `filename=${record.filename}`);
  const download = await client.request('GET', `/api/backups/${backup.id}/download`, { raw: true });
  assert(download.res.status === 200, 'backup download HTTP 200', `bytes=${download.buffer.length}`);
  assert(download.buffer[0] === 0x1f && download.buffer[1] === 0x8b, 'downloaded file is gzip/tar.gz');
  writeFileSync(archivePath, download.buffer);
  const digest = createHash('sha256').update(download.buffer).digest('hex');
  if (typeof record.sha256 === 'string' && record.sha256.length === 64) {
    assert(record.sha256 === digest, 'archive sha256 matches backup record', digest.slice(0, 12));
  }

  // Stop the API, wipe the target DB and use a fresh data dir.
  await stopApi();
  resetDatabase(cfg);
  assert((await countUsers(cfg)) === 0, 'target database wiped before restore');

  // Tampered archive must be rejected and leave the target untouched.
  const tampered = Buffer.from(download.buffer);
  tampered[Math.floor(tampered.length / 2)] ^= 0xff;
  writeFileSync(tamperedPath, tampered);
  mkdirSync(restoredDataDir, { recursive: true });
  const tamperedRun = runRestoreCli(cfg, tamperedPath, restoredDataDir);
  check(tamperedRun.status !== 0, 'tampered archive rejected by restore CLI', `exit=${tamperedRun.status}`);
  assert((await countUsers(cfg)) === 0, 'tampered archive did not modify the target database');

  // Valid restore from the downloaded archive into the fresh instance.
  const restoreRun = runRestoreCli(cfg, archivePath, restoredDataDir);
  if (restoreRun.status !== 0) {
    console.error(restoreRun.stdout);
    console.error(restoreRun.stderr);
  }
  assert(restoreRun.status === 0, 'restore CLI exited 0');
  assert(restoreRun.summary?.ok === true, 'restore CLI reported ok:true');
  assert(Boolean(restoreRun.summary?.preRestoreBackupId), 'pre-restore backup created', `id=${restoreRun.summary?.preRestoreBackupId}`);
  assert(restoreRun.summary?.restoredFrom?.backupId === backup.id, 'restored from the expected backup');

  // Start a new API on the restored DB + empty-at-start data dir.
  await startApi(cfg, restoredDataDir, 'restored');
  client = new Client(base);
  await client.refreshCsrf();
  const status = await client.json('GET', '/api/auth/status');
  assert(status.setupRequired === false && status.authenticated === false, 'restored instance requires login (sessions not restored)');
  const login = await client.json('POST', '/api/auth/login', { json: OWNER });
  assert(Boolean(login.user?.id), 'login with ORIGINAL owner credentials works');
  await client.refreshCsrf();

  // The list `q` only searches title/filename/summary, not chunk content, so
  // find the restored document by id in the full list.
  const docs = await client.json('GET', '/api/documents?pageSize=100');
  const restoredDoc = docs.items.find((d) => d.id === docId);
  assert(Boolean(restoredDoc), 'restored document is listed');
  assert(restoredDoc.folderName === 'DR 资料库', 'folder relation restored', `folder=${restoredDoc.folderName}`);
  assert(restoredDoc.tags.some((t) => t.name === 'DR标签'), 'tag relation restored');
  assert(restoredDoc.collections.some((c) => c.name === '人工智能' && c.confirmed === true), 'confirmed collection restored');

  const file = await client.request('GET', `/api/documents/${docId}/file`, { raw: true });
  assert(file.res.status === 200 && Buffer.compare(file.buffer, originalContent) === 0, 'original object bytes restored into fresh DATA_DIR', `${file.buffer.length}B`);

  const search = await client.json('GET', `/api/search?q=${encodeURIComponent(rag.token)}&mode=keyword`);
  assert(search.results.length >= 1 && search.results[0].documentId === docId, 'keyword search works after restore', `results=${search.results.length}`);

  const models = await client.json('GET', '/api/models');
  const restoredModel = models.items.find((m) => m.id === model.id);
  assert(Boolean(restoredModel), 'model config restored');
  assert(restoredModel.hasApiKey === true && restoredModel.keyUnusable === false, 'encrypted API key decrypts with the same master key');

  // Different master key: data still readable, key marked unusable (no crash).
  await stopApi();
  const otherKeyCfg = { ...cfg, encryptionKey: randomBytes(32).toString('base64') };
  await startApi(otherKeyCfg, restoredDataDir, 'restored-different-key');
  client = new Client(base);
  await client.refreshCsrf();
  await client.json('POST', '/api/auth/login', { json: OWNER });
  await client.refreshCsrf();
  const modelsOtherKey = await client.json('GET', '/api/models');
  const unusable = modelsOtherKey.items.find((m) => m.id === model.id);
  assert(Boolean(unusable), 'model config present with a different APP_ENCRYPTION_KEY');
  assert(unusable.hasApiKey === false && unusable.keyUnusable === true, 'API key marked unusable (not returned, no crash)');
  const health = await client.json('GET', '/api/health');
  assert(health.status === 'ok' && health.database === 'ok', 'instance healthy with a different key');
  const docsOtherKey = await client.json('GET', '/api/documents?pageSize=100');
  assert(docsOtherKey.items.some((d) => d.id === docId), 'documents still available with a different key');

  await stopApi();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${failed.length === 0 ? 'BACKUP DR PASS' : `BACKUP DR FAIL (${failed.length}/${results.length})`}: ${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    for (const f of failed) console.error(`  failed: ${f.label}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error(`\nBACKUP DR ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
  try {
    if (existsSync(apiLog)) console.error('API log tail:\n' + readFileSync(apiLog, 'utf8').split('\n').slice(-25).join('\n'));
  } catch {
    // ignore
  }
} finally {
  await stopProcess(api, 'api');
  try {
    if (apiFd !== null) (await import('node:fs')).closeSync(apiFd);
  } catch {
    // ignore
  }
}
