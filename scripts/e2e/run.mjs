#!/usr/bin/env node
/**
 * KnowFlow AI — E2E orchestrator.
 *
 * One command runs the whole real-browser suite against an isolated instance:
 *
 *   1. loads repo-root .env when present (explicit env vars win);
 *   2. resets the dedicated E2E database (name must contain "e2e"/"test") and
 *      runs migrations + idempotent seeds (LOCAL_EMBEDDING_ENABLED=false);
 *   3. starts a test-only mock AI provider on 127.0.0.1 (scripts/e2e/mock-ai-server.mjs);
 *   4. starts the API on 127.0.0.1:$E2E_PORT with SERVE_WEB=true, serving the
 *      built PWA from apps/web/dist, with an isolated DATA_DIR;
 *   5. runs Playwright (tests/e2e/playwright.config.ts) and stops everything.
 *
 * The app itself never knows about the mock: it is configured through the
 * normal model-config API as an openai-compatible local (isExternal=false)
 * provider. No production code imports anything from scripts/e2e.
 *
 * Usage:
 *   node scripts/e2e/run.mjs [--build] [--no-reset] [--keep-data] [--] [playwright args]
 *
 * Flags:
 *   --build      force `pnpm --filter @knowflow/web build` first
 *   --no-reset   do not reset/re-seed the E2E DB (debugging; tests may conflict)
 *   --keep-data  keep tests/e2e/.tmp/data between runs
 *   -- <args>    forwarded to `playwright test` (e.g. -- --grep "search")
 *
 * Environment:
 *   E2E_DATABASE_URL  E2E DB URL. Default: derived from DATABASE_URL by replacing
 *                     the database name with knowflow_e2e (dedicated DB, required).
 *   E2E_PORT          API/web port (default 8791; never 8787/5173/3080).
 *   E2E_MOCK_AI_PORT  mock provider port (default 8792).
 *   E2E_MOCK_AI=0     do not start the mock provider (RAG mock tests skip).
 *   E2E_SKIP_BUILD=1  fail instead of building when apps/web/dist is missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tmpDir = join(repoRoot, 'tests/e2e/.tmp');
const dataDir = join(tmpDir, 'data');
const authDir = join(tmpDir, 'auth');
const apiLog = join(tmpDir, 'api.log');
const runLog = join(tmpDir, 'run.log');
const mockLog = join(tmpDir, 'mock-ai.log');

const rawArgs = process.argv.slice(2);
const sep = rawArgs.indexOf('--');
const passthrough = sep >= 0 ? rawArgs.slice(sep + 1) : [];
const flags = new Set(sep >= 0 ? rawArgs.slice(0, sep) : rawArgs);
const build = flags.has('--build');
const noReset = flags.has('--no-reset');
const keepData = flags.has('--keep-data');
const skipBuild = process.env.E2E_SKIP_BUILD === '1';

// Node >= 20.12: load the repo-root .env if present. Existing env wins.
try {
  if (existsSync(join(repoRoot, '.env'))) process.loadEnvFile(join(repoRoot, '.env'));
} catch (error) {
  console.warn(`[e2e] could not load .env: ${error instanceof Error ? error.message : String(error)}`);
}

mkdirSync(tmpDir, { recursive: true });
mkdirSync(authDir, { recursive: true });
rmSync(join(tmpDir, 'diagnostics'), { recursive: true, force: true });
rmSync(join(tmpDir, 'test-results'), { recursive: true, force: true });
rmSync(join(tmpDir, 'playwright-report'), { recursive: true, force: true });
writeFileSync(runLog, '');

function log(message) {
  const line = `[e2e] ${message}`;
  console.log(line);
  try {
    writeFileSync(runLog, `${new Date().toISOString()} ${line}\n`, { flag: 'a' });
  } catch {
    // Logging must never break the run.
  }
}

function fail(message) {
  console.error(`\n[e2e] ERROR: ${message}`);
  process.exitCode = 1;
}

/** Derive the dedicated E2E database URL. Never falls back to the dev DB. */
function resolveE2eDatabaseUrl() {
  if (process.env.E2E_DATABASE_URL) return process.env.E2E_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!base) {
    throw new Error('E2E_DATABASE_URL (or DATABASE_URL) is required; set it to the dedicated knowflow_e2e database');
  }
  const url = new URL(base);
  const current = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (/e2e/i.test(current)) return url.toString();
  url.pathname = '/knowflow_e2e';
  return url.toString();
}

const port = Number(process.env.E2E_PORT || 8791);
const mockPort = Number(process.env.E2E_MOCK_AI_PORT || 8792);
const baseUrl = `http://127.0.0.1:${port}`;
const mockUrl = `http://127.0.0.1:${mockPort}/v1`;

function portIsFree(p) {
  return new Promise((resolvePort) => {
    const server = net.createServer();
    server.once('error', () => resolvePort(false));
    server.once('listening', () => server.close(() => resolvePort(true)));
    server.listen(p, '127.0.0.1');
  });
}

function runNodeScript(label, scriptPath, env, extraArgs = []) {
  log(`${label}: node ${scriptPath}`);
  const result = spawnSync(process.execPath, [scriptPath, ...extraArgs], {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status ?? result.signal ?? 'unknown'}); see output above`);
  }
}

async function waitForHttp(url, { timeoutMs = 120_000, label = 'server', child } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`${label} exited early with code ${child.exitCode}; see log`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not become ready at ${url} (${lastError})`);
}

function tail(file, lines = 60) {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '(no log)';
  }
}

let api = null;
let mock = null;
let apiFd = null;
let mockFd = null;
let cleanedUp = false;

function stopChild(child, name) {
  if (!child || child.exitCode !== null || child.killed) return;
  log(`stopping ${name} (pid ${child.pid})`);
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 8000);
  timer.unref?.();
}

function closeFds() {
  try {
    if (apiFd !== null) closeSync(apiFd);
    if (mockFd !== null) closeSync(mockFd);
  } catch {
    // ignore
  }
}

async function stopChildAndWait(child, name) {
  if (!child || child.exitCode !== null) return;
  log(`stopping ${name} (pid ${child.pid})`);
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  const exited = await Promise.race([
    new Promise((resolveExit) => child.once('exit', () => resolveExit(true))),
    new Promise((resolveExit) => setTimeout(() => resolveExit(false), 8000)),
  ]);
  if (!exited && child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

/** Best-effort synchronous cleanup for signals / process exit. */
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  stopChild(api, 'api');
  stopChild(mock, 'mock-ai');
  closeFds();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log(`${signal} received`);
    cleanup();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}
process.on('exit', () => cleanup());

async function main() {
  if (flags.has('--help') || flags.has('-h')) {
    console.log('Usage: node scripts/e2e/run.mjs [--build] [--no-reset] [--keep-data] [--] [playwright args]');
    return;
  }

  const databaseUrl = resolveE2eDatabaseUrl();
  const dbName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''));
  if (!/e2e|test/i.test(dbName)) {
    throw new Error(`refusing to use database "${dbName}": E2E requires a dedicated database whose name contains "e2e" or "test"`);
  }

  // Ephemeral fallbacks when .env is absent (CI); never printed.
  const encryptionKey = process.env.APP_ENCRYPTION_KEY || randomBytes(32).toString('base64');
  const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString('hex');

  log(`repo=${repoRoot}`);
  log(`database=${dbName}@${new URL(databaseUrl).host} (dedicated E2E database)`);
  log(`api/web=${baseUrl} mock-ai=${mockUrl}`);

  // Ports must be free so we don't accidentally test a stale server.
  if (!(await portIsFree(port))) {
    throw new Error(`port ${port} is already in use; stop the process or set E2E_PORT to another port`);
  }

  // ---- 1. web build ---------------------------------------------------------
  const distIndex = join(repoRoot, 'apps/web/dist/index.html');
  if (build || !existsSync(distIndex)) {
    if (skipBuild) throw new Error('apps/web/dist/index.html is missing and E2E_SKIP_BUILD=1');
    log('building web (pnpm --filter @knowflow/web build)');
    const result = spawnSync('pnpm', ['--filter', '@knowflow/web', 'build'], { cwd: repoRoot, stdio: 'inherit' });
    if (result.status !== 0) throw new Error('web build failed');
  } else {
    log('using existing apps/web/dist (pass --build to rebuild)');
  }

  // ---- 2. reset + migrate/seed the E2E database ------------------------------
  const dbEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    APP_ENCRYPTION_KEY: encryptionKey,
    SESSION_SECRET: sessionSecret,
    LOCAL_EMBEDDING_ENABLED: 'false',
  };
  delete dbEnv.ALLOW_DB_RESET;
  if (!noReset) {
    runNodeScript('reset E2E database', 'packages/database/src/reset.ts', {
      ...dbEnv,
      ALLOW_DB_RESET: 'true',
    });
    runNodeScript('migrate + seed E2E database', 'packages/database/src/seed.ts', dbEnv);
  } else {
    log('skipping DB reset (--no-reset)');
  }

  // ---- 3. test-only mock AI provider -----------------------------------------
  let mockEnabled = process.env.E2E_MOCK_AI !== '0';
  const mockScript = join(repoRoot, 'scripts/e2e/mock-ai-server.mjs');
  if (mockEnabled && !existsSync(mockScript)) {
    log('mock-ai-server.mjs not found; RAG mock tests will be skipped');
    mockEnabled = false;
  }
  if (mockEnabled) {
    if (!(await portIsFree(mockPort))) {
      throw new Error(`mock AI port ${mockPort} is already in use; set E2E_MOCK_AI_PORT`);
    }
    mockFd = openSync(mockLog, 'w');
    mock = spawn(process.execPath, [mockScript, '--port', String(mockPort)], {
      cwd: repoRoot,
      env: { ...process.env, NODE_ENV: 'test' },
      stdio: ['ignore', mockFd, mockFd],
    });
    await waitForHttp(`http://127.0.0.1:${mockPort}/health`, { timeoutMs: 15_000, label: 'mock AI', child: mock });
    log('mock AI provider ready');
  } else {
    log('mock AI provider disabled');
  }

  // ---- 4. isolated data dir + API server -------------------------------------
  if (!keepData) rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  rmSync(authDir, { recursive: true, force: true });
  mkdirSync(authDir, { recursive: true });

  const apiEnv = {
    ...process.env,
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: String(port),
    SERVE_WEB: 'true',
    WEB_DIST_DIR: join(repoRoot, 'apps/web/dist'),
    WEB_ORIGIN: baseUrl,
    DATABASE_URL: databaseUrl,
    DATA_DIR: dataDir,
    APP_ENCRYPTION_KEY: encryptionKey,
    SESSION_SECRET: sessionSecret,
    SETUP_TOKEN: '',
    RATE_LIMIT_DISABLED: 'true',
    LOCAL_EMBEDDING_ENABLED: 'false',
    AUTO_MIGRATE: 'true',
    WORKER_ENABLED: 'true',
    LOG_LEVEL: process.env.E2E_LOG_LEVEL || 'info',
    E2E_PORT: String(port),
    E2E_MOCK_AI_URL: mockEnabled ? mockUrl : '',
  };
  delete apiEnv.ALLOW_DB_RESET;
  delete apiEnv.E2E_DATABASE_URL;

  apiFd = openSync(apiLog, 'w');
  api = spawn(process.execPath, ['apps/api/src/server.ts'], {
    cwd: repoRoot,
    env: apiEnv,
    stdio: ['ignore', apiFd, apiFd],
  });
  log(`starting API (log: tests/e2e/.tmp/api.log)`);
  await waitForHttp(`${baseUrl}/api/health`, { timeoutMs: 120_000, label: 'API', child: api });
  log('API health OK');

  // ---- 5. Playwright ----------------------------------------------------------
  const cli = join(repoRoot, 'node_modules/@playwright/test/cli.js');
  if (!existsSync(cli)) throw new Error('Playwright is not installed (node_modules/@playwright/test/cli.js missing)');
  const playEnv = {
    ...process.env,
    E2E_BASE_URL: baseUrl,
    E2E_MOCK_AI_URL: mockEnabled ? mockUrl : '',
    E2E_PORT: String(port),
    E2E_AUTH_STATE: join(authDir, 'owner.json'),
    E2E_RUN_LOG: runLog,
    PW_TEST_HTML_REPORT_OPEN: 'never',
  };
  const playArgs = ['test', '-c', 'tests/e2e/playwright.config.ts', ...passthrough];
  log(`playwright ${playArgs.join(' ')}`);

  const exitCode = await new Promise((resolveExit) => {
    const child = spawn(process.execPath, [cli, ...playArgs], { cwd: repoRoot, env: playEnv, stdio: 'inherit' });
    child.on('exit', (code, signal) => {
      resolveExit(code ?? (signal ? 1 : 0));
    });
    child.on('error', (error) => {
      console.error(`[e2e] failed to start Playwright: ${error.message}`);
      resolveExit(1);
    });
  });

  if (exitCode !== 0) {
    console.error('\n[e2e] API log tail:');
    console.error(tail(apiLog, 40));
    if (mockEnabled) {
      console.error('[e2e] mock AI log tail:');
      console.error(tail(mockLog, 20));
    }
  }
  summarizeBrowserDiagnostics();
  log(`done: playwright exit=${exitCode}`);
  process.exitCode = exitCode;
}

/** Print and record the browser console/pageerror totals collected by helpers/test.ts. */
function summarizeBrowserDiagnostics() {
  const file = join(tmpDir, 'diagnostics/browser.jsonl');
  if (!existsSync(file)) {
    log('browser diagnostics: no records collected');
    return;
  }
  let records = [];
  try {
    records = readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    log('browser diagnostics: could not parse records');
    return;
  }
  const pageErrors = records.reduce((sum, r) => sum + (r.pageErrors?.length ?? 0), 0);
  const consoleErrors = records.reduce((sum, r) => sum + (r.consoleErrors?.length ?? 0), 0);
  const failed = records.filter((r) => r.status !== 'passed' && r.status !== 'skipped').length;
  const summary = `browser diagnostics: ${records.length} tests recorded, ${pageErrors} uncaught page error(s), ${consoleErrors} console error message(s), ${failed} not-passed`;
  log(summary);
  if (pageErrors > 0) {
    for (const r of records) {
      for (const e of r.pageErrors ?? []) console.error(`[e2e] pageerror in ${r.file} › ${r.title}: ${String(e).split('\n')[0]}`);
    }
  }
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  console.error('\n[e2e] API log tail:');
  console.error(tail(apiLog, 40));
  process.exitCode = 1;
} finally {
  cleanedUp = true;
  await stopChildAndWait(api, 'api');
  await stopChildAndWait(mock, 'mock-ai');
  closeFds();
}
