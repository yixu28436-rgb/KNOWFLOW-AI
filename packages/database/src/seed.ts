/**
 * Idempotent seed logic: 27 preset collections + built-in local embedding
 * model row + default settings.
 *
 * CLI: `node src/seed.ts` (runs pending migrations first, then seeds).
 * The API also calls `seedDatabase()` on boot so fresh installs are ready.
 */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import type { PoolClient } from 'pg'
import { LOCAL_EMBEDDING_MODEL, PRESET_COLLECTIONS } from '@knowflow/shared'
import { createPool, queryOne, withTransaction } from './db.ts'
import type { DbPool } from './db.ts'
import { loadRootEnv } from './env.ts'
import { BUILTIN_EMBEDDING_MODEL_ID, collectionSeedId } from './ids.ts'
import { runMigrations } from './migrate.ts'

export type SeedResult = {
  collectionsInserted: number
  builtinEmbeddingModelId: string | null
  totalPresetCollections: number
}

export type SeedOptions = {
  /** Seed the built-in local embedding model row when it has not been seeded before. */
  localEmbeddingEnabled?: boolean
}

/** Insert the 5 + 22 preset collections using stable UUIDs; existing rows are untouched. */
export async function seedPresets(client: PoolClient | DbPool): Promise<number> {
  let inserted = 0
  let topOrder = 0
  for (const top of PRESET_COLLECTIONS) {
    topOrder += 1
    const topId = collectionSeedId(top.name)
    const topResult = await client.query(
      `INSERT INTO collections (id, name, parent_id, description, is_system, sort_order)
       VALUES ($1, $2, NULL, '', true, $3)
       ON CONFLICT DO NOTHING`,
      [topId, top.name, topOrder],
    )
    inserted += topResult.rowCount ?? 0
    let childOrder = 0
    for (const child of top.children) {
      childOrder += 1
      const childId = collectionSeedId(`${top.name}/${child}`)
      const childResult = await client.query(
        `INSERT INTO collections (id, name, parent_id, description, is_system, sort_order)
         VALUES ($1, $2, $3, '', true, $4)
         ON CONFLICT DO NOTHING`,
        [childId, child, topId, childOrder],
      )
      inserted += childResult.rowCount ?? 0
    }
  }
  return inserted
}

/**
 * Seed the built-in local embedding model exactly once. A flag in app_settings
 * records that seeding happened, so a user who deletes the built-in model does
 * not get it resurrected on the next boot. If another embedding model is
 * already the default, the built-in row is created as non-default.
 */
export async function ensureBuiltinEmbeddingModel(
  client: PoolClient | DbPool,
  options: SeedOptions = {},
): Promise<string | null> {
  const enabled = options.localEmbeddingEnabled !== false
  const seeded = await queryOne<{ value: unknown }>(client, `SELECT value FROM app_settings WHERE key = 'builtin_embedding_seeded'`)
  if (seeded) return null
  if (!enabled) return null

  const existing = await queryOne<{ id: string }>(client, 'SELECT id FROM model_configs WHERE id = $1', [BUILTIN_EMBEDDING_MODEL_ID])
  if (!existing) {
    await client.query(
      `INSERT INTO model_configs (id, role, provider, label, base_url, model, is_external, enabled, is_default, is_builtin, params)
       VALUES ($1, 'embedding', 'local', $2, NULL, $3, false, true,
               NOT EXISTS (SELECT 1 FROM model_configs WHERE role = 'embedding' AND is_default),
               true, '{}'::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [BUILTIN_EMBEDDING_MODEL_ID, LOCAL_EMBEDDING_MODEL.label, LOCAL_EMBEDDING_MODEL.model],
    )
  }
  await client.query(
    `INSERT INTO app_settings (key, value) VALUES ('builtin_embedding_seeded', 'true'::jsonb)
     ON CONFLICT (key) DO NOTHING`,
  )
  return existing ? null : BUILTIN_EMBEDDING_MODEL_ID
}

/** Insert default app settings if absent (external AI consent defaults to off). */
export async function seedDefaultSettings(client: PoolClient | DbPool): Promise<void> {
  await client.query(
    `INSERT INTO app_settings (key, value) VALUES
       ('external_ai_consent', 'false'::jsonb),
       ('external_ai_consent_at', 'null'::jsonb),
       ('backup_config', '{"enabled":false,"intervalHours":24,"retentionCount":7,"lastAutoBackupAt":null}'::jsonb)
     ON CONFLICT (key) DO NOTHING`,
  )
}

/** Seed presets + default settings + built-in model in one transaction. */
export async function seedDatabase(pool: DbPool, options: SeedOptions = {}): Promise<SeedResult> {
  return withTransaction(pool, async (client) => {
    const collectionsInserted = await seedPresets(client)
    await seedDefaultSettings(client)
    const builtinEmbeddingModelId = await ensureBuiltinEmbeddingModel(client, options)
    return {
      collectionsInserted,
      builtinEmbeddingModelId,
      totalPresetCollections: PRESET_COLLECTIONS.reduce((sum, top) => sum + 1 + top.children.length, 0),
    }
  })
}

export type InitializeDatabaseOptions = SeedOptions & {
  log?: (message: string) => void
}

/** Run migrations, then seed. Used by the seed CLI and API boot. */
export async function initializeDatabase(databaseUrl: string, options: InitializeDatabaseOptions = {}): Promise<SeedResult & { applied: string[] }> {
  const migrated = await runMigrations(databaseUrl, { log: options.log })
  const pool = createPool(databaseUrl, { max: 2, applicationName: 'knowflow-seed' })
  try {
    const seeded = await seedDatabase(pool, options)
    return { ...seeded, applied: migrated.applied }
  } finally {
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
  const localEmbeddingEnabled = process.env.LOCAL_EMBEDDING_ENABLED !== 'false'
  const result = await initializeDatabase(databaseUrl, {
    localEmbeddingEnabled,
    log: (message) => console.log(`[seed] ${message}`),
  })
  console.log(
    `[seed] 完成：预置分类 ${result.totalPresetCollections} 个（本次新增 ${result.collectionsInserted} 个），` +
      `内置 Embedding 模型 ${result.builtinEmbeddingModelId ? '已写入' : '无需写入'}`,
  )
}

const invokedPath = process.argv[1]
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  main().catch((error: unknown) => {
    console.error(`[seed] 失败: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
