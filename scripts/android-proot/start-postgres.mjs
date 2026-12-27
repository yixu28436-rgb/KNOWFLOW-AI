#!/usr/bin/env node
/**
 * Local-only helper for this DSH Android/proot environment.
 *
 * PostgreSQL cannot run here without two workarounds:
 *   1. tawcroot reports uid 0 and cannot chown, so PostgreSQL refuses to start;
 *   2. seccomp blocks System V IPC, so the tiny shmget interlock fails.
 *
 * This script compiles a small LD_PRELOAD shim (pgproot-compat.c), initializes
 * the local cluster if needed, starts PostgreSQL 16 on 127.0.0.1, and ensures
 * the application role/databases/extensions exist. It is NOT used by Docker,
 * CI, or normal Linux/macOS installs. It requires gcc and the Ubuntu
 * postgresql-16 + postgresql-16-pgvector packages.
 *
 * Usage: node scripts/android-proot/start-postgres.mjs
 * Stop:  node scripts/android-proot/stop-postgres.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const envPath = resolve(repoRoot, '.env')
if (existsSync(envPath)) {
  try { process.loadEnvFile(envPath) } catch { /* ignore */ }
}

const pgBin = '/usr/lib/postgresql/16/bin'
const dataDir = process.env.ANDROID_PG_DATA || '/var/lib/postgresql/16/main'
const compatDir = '/tmp/kf-pgcompat'
const compatSo = resolve(compatDir, 'pgproot-compat.so')
const pgLog = '/tmp/knowflow-postgres.log'
const dbUrl = new URL(process.env.DATABASE_URL || 'postgresql://knowflow:knowflow@127.0.0.1:5432/knowflow')
const port = dbUrl.port || '5432'
const role = decodeURIComponent(dbUrl.username || 'knowflow')
const password = decodeURIComponent(dbUrl.password || 'knowflow')
const dbName = dbUrl.pathname.replace(/^\//, '') || 'knowflow'
const testDbUrl = process.env.TEST_DATABASE_URL ? new URL(process.env.TEST_DATABASE_URL) : null
const testDbName = testDbUrl ? testDbUrl.pathname.replace(/^\//, '') : null

function runVisible(cmd, args, extra = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: process.env, ...extra })
  if (r.error) throw r.error
  if (r.status !== 0) {
    console.error(`Command failed (${r.status}): ${cmd} ${args.join(' ')}`)
    process.exit(1)
  }
}
function capture(cmd, args, input) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: process.env, input })
  if (r.error) throw r.error
  return r
}

if (process.platform !== 'linux') {
  console.error('This helper only supports the Android proot Linux environment.')
  process.exit(1)
}
if (!existsSync(resolve(pgBin, 'postgres'))) {
  console.error(`PostgreSQL 16 binaries not found at ${pgBin}. Install postgresql-16 and postgresql-16-pgvector first.`)
  process.exit(1)
}
const gcc = spawnSync('gcc', ['--version'], { encoding: 'utf8' })
if (gcc.status !== 0) {
  console.error('gcc is required to build the local PostgreSQL compatibility shim (apt-get install build-essential).')
  process.exit(1)
}

// 1. Build the local compatibility shim (outside the repository).
mkdirSync(compatDir, { recursive: true })
const src = resolve(here, 'pgproot-compat.c')
if (!existsSync(compatSo) || statSync(src).mtimeMs > statSync(compatSo).mtimeMs) {
  runVisible('gcc', ['-O2', '-shared', '-fPIC', '-o', compatSo, src, '-ldl'])
}
process.env.LD_PRELOAD = compatSo

// 2. Start the server if it is not already accepting connections.
const ready = capture('pg_isready', ['-h', '127.0.0.1', '-p', port])
if (ready.status !== 0) {
  if (!existsSync(resolve(dataDir, 'PG_VERSION'))) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    console.log(`Initializing PostgreSQL cluster at ${dataDir} ...`)
    // The shim reports uid 100 (postgres) and maps stat owners; tawcroot cannot chown.
    runVisible(resolve(pgBin, 'initdb'), [
      '-D', dataDir,
      '--auth-local=trust',
      '--auth-host=scram-sha-256',
      '--no-instructions',
    ])
  }
  console.log(`Starting PostgreSQL on 127.0.0.1:${port} ...`)
  runVisible(resolve(pgBin, 'pg_ctl'), [
    '-D', dataDir,
    '-l', pgLog,
    '-o', `-p ${port} -k /tmp -c listen_addresses=127.0.0.1`,
    'start',
  ])
  const after = capture('pg_isready', ['-h', '127.0.0.1', '-p', port])
  if (after.status !== 0) {
    console.error('PostgreSQL did not become ready. Check', pgLog)
    process.exit(1)
  }
} else {
  console.log(`PostgreSQL is already running on 127.0.0.1:${port}.`)
}

// 3. Ensure role, databases and extensions exist (local socket trust as postgres).
const q = (s) => `'${s.replaceAll("'", "''")}'`
const ensureSql = `
\\set ON_ERROR_STOP on
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', ${q(role)}, ${q(password)})
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${q(role)})\\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', ${q(role)}, ${q(password)})\\gexec
SELECT format('CREATE DATABASE %I OWNER %I', ${q(dbName)}, ${q(role)})
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${q(dbName)})\\gexec
`
const ensure = capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', 'postgres'], ensureSql)
if (ensure.status !== 0) {
  console.error('Could not create/update the application role or database:')
  console.error(ensure.stderr)
  process.exit(1)
}

const allDbs = [dbName]
if (testDbName) allDbs.push(testDbName)
for (const db of allDbs) {
  if (db === dbName || db === testDbName) {
    const exists = capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', 'postgres', '-Atc', `select 1 from pg_database where datname = ${q(db)}`])
    if (exists.status !== 0 || exists.stdout.trim() !== '1') {
      const create = capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', 'postgres', '-c', `CREATE DATABASE ${db} OWNER ${role};`])
      if (create.status !== 0) { console.error(create.stderr); process.exit(1) }
    }
    const ext = capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', db, '-c', 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;'])
    if (ext.status !== 0) { console.error(`Could not enable extensions in ${db}:`, ext.stderr); process.exit(1) }
    const owner = capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', 'postgres', '-Atc', `select pg_get_userbyid(datdba) from pg_database where datname = ${q(db)}`])
    if (owner.status === 0 && owner.stdout.trim() !== role) {
      capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', 'postgres', '-c', `ALTER DATABASE ${db} OWNER TO ${role};`])
    }
  }
}

const check = capture('psql', ['-h', '/tmp', '-p', port, '-U', 'postgres', '-d', dbName, '-Atc', 'select current_database();'])
if (check.status !== 0) {
  console.error('PostgreSQL did not become ready. Check', pgLog)
  process.exit(1)
}
console.log(`PostgreSQL ready: database ${dbName} (log: ${pgLog})`)
console.log('This is a development workaround for Android proot only. Docker/production uses normal PostgreSQL.')
