/**
 * Numbered SQL migration runner.
 *
 * - Migrations are plain `NNNN_name.sql` files in ../migrations, applied in
 *   ascending version order, one transaction each.
 * - A session advisory lock serialises concurrent runners (API boot, CLI, CI).
 * - Applied checksums are recorded; modifying an applied migration is an error.
 * - CLI: `node src/migrate.ts` (loads root .env when present, env vars win).
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { PoolClient } from 'pg'
import { createPool, queryOne, queryRows } from './db.ts'
import type { DbPool } from './db.ts'
import { loadRootEnv } from './env.ts'

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url))
export const MIGRATION_LOCK_KEY = 'knowflow:migrate'

export type MigrationFile = {
  version: string
  name: string
  filename: string
  sql: string
  checksum: string
}

export type AppliedMigration = {
  version: string
  name: string
  checksum: string
  appliedAt: string
}

/** Read and checksum the numbered SQL migration files in version order. */
export function loadMigrationFiles(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((name) => /^\d+_[A-Za-z0-9_]+\.sql$/.test(name))
    .sort()
  const migrations: MigrationFile[] = []
  const seen = new Set<string>()
  for (const filename of files) {
    const match = /^(\d+)_([A-Za-z0-9_]+)\.sql$/.exec(filename)
    if (!match) continue
    const version = (match[1] ?? '').padStart(4, '0')
    const name = match[2] ?? ''
    if (seen.has(version)) {
      throw new Error(`迁移版本号重复: ${version} (${filename})`)
    }
    seen.add(version)
    const sql = readFileSync(resolve(dir, filename), 'utf8')
    const checksum = createHash('sha256').update(sql, 'utf8').digest('hex')
    migrations.push({ version, name, filename, sql, checksum })
  }
  return migrations
}

async function ensureMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `)
}

export async function getAppliedMigrations(db: DbPool | PoolClient): Promise<AppliedMigration[]> {
  const rows = await queryRows<{ version: string; name: string; checksum: string; applied_at: Date | string }>(
    db,
    'SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version',
  )
  return rows.map((row) => ({
    version: row.version,
    name: row.name,
    checksum: row.checksum,
    appliedAt: new Date(row.applied_at).toISOString(),
  }))
}

/** Latest applied migration version (e.g. "0005"), or null on an empty DB. */
export async function getSchemaVersion(db: DbPool | PoolClient): Promise<string | null> {
  const row = await queryOne<{ version: string }>(db, 'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1')
  return row?.version ?? null
}

export type RunMigrationsOptions = {
  /** Directory containing numbered SQL files (defaults to packages/database/migrations). */
  dir?: string
  log?: (message: string) => void
}

export type RunMigrationsResult = {
  applied: string[]
  skipped: string[]
  schemaVersion: string | null
}

/**
 * Apply all pending migrations. Safe to call repeatedly and concurrently
 * (advisory lock). Throws when an already-applied migration file changed.
 */
export async function runMigrations(databaseUrl: string, options: RunMigrationsOptions = {}): Promise<RunMigrationsResult> {
  const migrations = loadMigrationFiles(options.dir)
  const pool = createPool(databaseUrl, { max: 2, applicationName: 'knowflow-migrate' })
  const client = await pool.connect()
  const applied: string[] = []
  const skipped: string[] = []
  let locked = false
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK_KEY])
    locked = true
    await ensureMigrationsTable(client)
    const existing = await getAppliedMigrations(client)
    const byVersion = new Map(existing.map((m) => [m.version, m]))
    for (const migration of migrations) {
      const already = byVersion.get(migration.version)
      if (already) {
        if (already.checksum !== migration.checksum) {
          throw new Error(
            `已应用的迁移 ${migration.filename} 内容发生变化（校验和不一致）；已发布的迁移不可修改，请新增迁移。`,
          )
        }
        skipped.push(migration.version)
        continue
      }
      const started = Date.now()
      try {
        await client.query('BEGIN')
        await client.query(migration.sql)
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, migration.checksum],
        )
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`迁移 ${migration.filename} 执行失败: ${message}`)
      }
      applied.push(migration.version)
      options.log?.(`applied ${migration.filename} in ${Date.now() - started}ms`)
    }
    const schemaVersion = await getSchemaVersion(client)
    return { applied, skipped, schemaVersion }
  } finally {
    if (locked) {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK_KEY]).catch(() => undefined)
    }
    client.release()
    await pool.end()
  }
}

async function main(): Promise<void> {
  loadRootEnv()
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) {
    console.error('缺少 DATABASE_URL 环境变量')
    process.exitCode = 1
    return
  }
  const result = await runMigrations(databaseUrl, { log: (message) => console.log(`[migrate] ${message}`) })
  console.log(
    `[migrate] 完成：新应用 ${result.applied.length} 个迁移，已存在 ${result.skipped.length} 个，schema 版本 ${result.schemaVersion ?? '无'}`,
  )
}

const invokedPath = process.argv[1]
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  main().catch((error: unknown) => {
    console.error(`[migrate] 失败: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
