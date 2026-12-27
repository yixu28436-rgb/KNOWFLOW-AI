/**
 * Guarded reset for TEST / E2E databases only.
 *
 * Truncates every application table except `schema_migrations` (schema and
 * extensions stay in place — the `knowflow` role cannot recreate pgvector).
 * Never point this at a development or production database.
 *
 * CLI: ALLOW_DB_RESET=true DATABASE_URL=.../knowflow_e2e node src/reset.ts
 * Guard: ALLOW_DB_RESET must be exactly "true" and the DB name must contain
 * "test" or "e2e" (case-insensitive). `schema_migrations` is preserved so
 * `migrate.ts` only applies new migrations afterwards.
 */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createPool, queryRows } from './db.ts'
import type { DbPool } from './db.ts'
import { loadRootEnv } from './env.ts'

export const RESET_GUARD_ENV = 'ALLOW_DB_RESET'

export function assertResetAllowed(databaseUrl: string, allowFlag: string | undefined): string {
  if (allowFlag !== 'true') {
    throw new Error(`拒绝重置：必须显式设置 ${RESET_GUARD_ENV}=true（仅用于测试/E2E 数据库）`)
  }
  let databaseName: string
  try {
    databaseName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''))
  } catch {
    throw new Error('拒绝重置：DATABASE_URL 无法解析')
  }
  if (!/test|e2e/i.test(databaseName)) {
    throw new Error(`拒绝重置：数据库名 "${databaseName}" 不包含 test/e2e，只允许重置测试数据库`)
  }
  return databaseName
}

/** Truncate all application tables (except schema_migrations) with CASCADE. */
export async function resetTestDatabase(pool: DbPool, databaseUrl: string, allowFlag: string | undefined): Promise<{ databaseName: string; tables: string[] }> {
  const databaseName = assertResetAllowed(databaseUrl, allowFlag)
  const rows = await queryRows<{ tablename: string }>(
    pool,
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`,
  )
  const tables = rows.map((row) => row.tablename)
  if (tables.length === 0) return { databaseName, tables }
  const quoted = tables.map((name) => `"${name.replace(/"/g, '""')}"`).join(', ')
  await pool.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`)
  return { databaseName, tables }
}

async function main(): Promise<void> {
  loadRootEnv()
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) {
    console.error('缺少 DATABASE_URL 环境变量')
    process.exitCode = 1
    return
  }
  try {
    // Validate before connecting.
    assertResetAllowed(databaseUrl, process.env[RESET_GUARD_ENV])
    const pool = createPool(databaseUrl, { max: 1, applicationName: 'knowflow-reset' })
    try {
      const result = await resetTestDatabase(pool, databaseUrl, process.env[RESET_GUARD_ENV])
      console.log(`[reset] 已清空测试数据库 ${result.databaseName} 的 ${result.tables.length} 张表（保留 schema_migrations 与扩展）`)
    } finally {
      await pool.end()
    }
  } catch (error) {
    console.error(`[reset] 失败: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

const invokedPath = process.argv[1]
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  void main()
}
