#!/usr/bin/env node
/**
 * Stop the local PostgreSQL 16 cluster used by this DSH Android/proot
 * development environment. Local-only helper; docker/production is unaffected.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const envPath = resolve(here, '../../.env')
if (existsSync(envPath)) {
  try { process.loadEnvFile(envPath) } catch { /* ignore */ }
}
const dataDir = process.env.ANDROID_PG_DATA || '/var/lib/postgresql/16/main'
const compatSo = '/tmp/kf-pgcompat/pgproot-compat.so'
if (!existsSync(compatSo)) {
  console.error('Compatibility shim not built. Start PostgreSQL with start-postgres.mjs first.')
  process.exit(1)
}
const r = spawnSync('/usr/lib/postgresql/16/bin/pg_ctl', ['-D', dataDir, 'stop', '-m', 'fast'], {
  stdio: 'inherit',
  env: { ...process.env, LD_PRELOAD: compatSo },
})
process.exit(r.status ?? 1)
