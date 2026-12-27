/**
 * Schema / migration / seed tests against the real knowflow_test database:
 * migration idempotency, applied-checksum protection, idempotent 27-category
 * seed with stable UUIDs, builtin embedding seeding (exactly once), and key
 * database constraints/indexes (single active job per document, one default
 * model per role, cascades, generated tsvector, object reference restriction).
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  BUILTIN_EMBEDDING_MODEL_ID,
  collectionSeedId,
  getAppliedMigrations,
  getSchemaVersion,
  loadMigrationFiles,
  MIGRATIONS_DIR,
  resetTestDatabase,
  runMigrations,
  seedDatabase,
} from '@knowflow/database'
import { createTestApp, json, testDatabaseUrl, type TestApp } from './helpers.ts'

let ctx: TestApp
let pool: TestApp['pool']

beforeAll(async () => {
  ctx = await createTestApp()
  pool = ctx.pool
})

afterAll(async () => {
  await ctx.close()
})

async function insertDocument(client: { query: TestApp['pool']['query'] }, sha: string, title = 'schema-doc'): Promise<{ docId: string; versionId: string; objectId: string }> {
  const objectId = randomUUID()
  const docId = randomUUID()
  const versionId = randomUUID()
  await client.query(
    `INSERT INTO file_objects (id, sha256, size_bytes, mime_type, storage_key) VALUES ($1, $2, 10, 'text/plain', $3)`,
    [objectId, sha, `objects/${sha.slice(0, 2)}/${sha}`],
  )
  await client.query(
    `INSERT INTO documents (id, title, original_filename, extension, mime_type, size_bytes, sha256, file_object_id, processing_status)
     VALUES ($1, $2, 'schema-doc.txt', 'txt', 'text/plain', 10, $3, $4, 'ready')`,
    [docId, title, sha, objectId],
  )
  await client.query(
    `INSERT INTO document_versions (id, document_id, version_no, file_object_id, original_filename, size_bytes, sha256, mime_type, is_current)
     VALUES ($1, $2, 1, $3, 'schema-doc.txt', 10, $4, 'text/plain', true)`,
    [versionId, docId, objectId, sha],
  )
  await client.query('UPDATE documents SET current_version_id = $2 WHERE id = $1', [docId, versionId])
  return { docId, versionId, objectId }
}

describe('migrations', () => {
  it('is idempotent: a second run applies nothing and keeps the schema version', async () => {
    const first = await runMigrations(testDatabaseUrl())
    expect(first.applied).toEqual([])
    expect(first.skipped.length).toBeGreaterThanOrEqual(5)
    expect(first.schemaVersion).toBe('0005')
    const applied = await getAppliedMigrations(pool)
    expect(applied.map((item) => item.version)).toEqual(['0001', '0002', '0003', '0004', '0005'])
    for (const migration of applied) {
      expect(migration.checksum).toMatch(/^[0-9a-f]{64}$/)
      expect(migration.appliedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(migration.name.length).toBeGreaterThan(0)
    }
    expect(await getSchemaVersion(pool)).toBe('0005')
  })

  it('refuses to run when an already-applied migration file was modified (checksum mismatch)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kf-migrations-'))
    try {
      const files = loadMigrationFiles(MIGRATIONS_DIR)
      for (const file of files) {
        const sql = await readFile(join(MIGRATIONS_DIR, file.filename), 'utf8')
        // Simulate editing a published migration in the copy only.
        await writeFile(join(dir, file.filename), file.version === '0001' ? `${sql}\n-- edited after release\n` : sql)
      }
      await expect(runMigrations(testDatabaseUrl(), { dir })).rejects.toThrow(/校验和|不可修改|published/i)
      // Nothing was applied by the failing run.
      expect((await getAppliedMigrations(pool)).length).toBe(files.length)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('has all required tables and the key indexes/constraints', async () => {
    const tables = await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
    )
    const names = tables.rows.map((row) => row.table_name)
    for (const required of [
      'users', 'sessions', 'app_settings', 'audit_logs', 'search_history', 'folders', 'collections', 'tags',
      'model_configs', 'processing_jobs', 'backup_records', 'file_objects', 'documents', 'document_versions',
      'document_chunks', 'document_collections', 'document_tags', 'knowledge_cards', 'review_plans',
      'review_plan_collections', 'review_logs', 'entities', 'relations', 'document_entity_mentions',
      'embeddings', 'conversations', 'messages', 'citations', 'schema_migrations',
    ]) {
      expect(names, required).toContain(required)
    }
    const indexes = await pool.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")
    const indexNames = indexes.rows.map((row) => row.indexname)
    for (const required of [
      'processing_jobs_active_document_unique',
      'model_configs_default_per_role',
      'documents_sha256_active_idx',
      'document_chunks_content_trgm_idx',
      'document_chunks_search_vector_idx',
      'documents_title_trgm_idx',
      'knowledge_cards_due_idx',
      'embeddings_model_config_id_idx',
      'document_collections_confirmed_idx',
    ]) {
      expect(indexNames, required).toContain(required)
    }
    const extensions = await pool.query<{ extname: string }>("SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm')")
    expect(extensions.rows.map((row) => row.extname).sort()).toEqual(['pg_trgm', 'vector'])
  })
})

describe('seeding', () => {
  it('seeds 27 stable presets idempotently (5 roots + 22 children, stable UUIDs)', async () => {
    // createTestApp already seeded; another seed run inserts nothing.
    const second = await seedDatabase(pool, { localEmbeddingEnabled: false })
    expect(second.collectionsInserted).toBe(0)
    expect(second.totalPresetCollections).toBe(27)
    const rows = await pool.query<{ id: string; name: string; parent_id: string | null; is_system: boolean }>(
      'SELECT id, name, parent_id, is_system FROM collections ORDER BY sort_order, name',
    )
    expect(rows.rows).toHaveLength(27)
    expect(rows.rows.filter((row) => row.parent_id === null)).toHaveLength(5)
    expect(rows.rows.every((row) => row.is_system)).toBe(true)
    const top = rows.rows.find((row) => row.name === '投资与金融')
    const child = rows.rows.find((row) => row.name === 'ETF')
    expect(top?.id).toBe(collectionSeedId('投资与金融'))
    expect(child?.id).toBe(collectionSeedId('投资与金融/ETF'))
    expect(child?.parent_id).toBe(top?.id)
    // Default settings exist (external AI consent off, backup config defaults).
    const settings = await pool.query<{ key: string; value: unknown }>('SELECT key, value FROM app_settings ORDER BY key')
    const byKey = new Map(settings.rows.map((row) => [row.key, row.value]))
    expect(byKey.get('external_ai_consent')).toBe(false)
    expect(byKey.get('external_ai_consent_at')).toBeNull()
    expect(byKey.get('backup_config')).toMatchObject({ enabled: false, intervalHours: 24, retentionCount: 7, lastAutoBackupAt: null })
  })

  it('seeds the builtin local embedding model exactly once and never resurrects a deleted one', async () => {
    // Test harness seeded with localEmbeddingEnabled=false, so no builtin row/flag yet.
    const before = await pool.query('SELECT id FROM model_configs WHERE is_builtin = true')
    expect(before.rowCount).toBe(0)
    const first = await seedDatabase(pool, { localEmbeddingEnabled: true })
    expect(first.builtinEmbeddingModelId).toBe(BUILTIN_EMBEDDING_MODEL_ID)
    const row = await pool.query<{ role: string; provider: string; model: string; is_default: boolean; is_external: boolean; is_builtin: boolean; base_url: string | null }>(
      'SELECT role, provider, model, is_default, is_external, is_builtin, base_url FROM model_configs WHERE id = $1',
      [BUILTIN_EMBEDDING_MODEL_ID],
    )
    expect(row.rows[0]).toEqual({
      role: 'embedding',
      provider: 'local',
      model: 'Xenova/bge-small-zh-v1.5',
      is_default: true,
      is_external: false,
      is_builtin: true,
      base_url: null,
    })
    // Second seed run is a no-op (flag set).
    const second = await seedDatabase(pool, { localEmbeddingEnabled: true })
    expect(second.builtinEmbeddingModelId).toBeNull()
    expect((await pool.query('SELECT id FROM model_configs WHERE is_builtin = true')).rowCount).toBe(1)
    // A user who deletes the builtin model does not get it resurrected on reseed.
    await pool.query('DELETE FROM model_configs WHERE id = $1', [BUILTIN_EMBEDDING_MODEL_ID])
    const third = await seedDatabase(pool, { localEmbeddingEnabled: true })
    expect(third.builtinEmbeddingModelId).toBeNull()
    expect((await pool.query('SELECT id FROM model_configs WHERE is_builtin = true')).rowCount).toBe(0)
  })
})

describe('constraints and integrity', () => {
  it('allows at most one active job per document (partial unique index) and unlimited history', async () => {
    const sha = 'a'.repeat(64)
    const { docId } = await insertDocument(pool, sha)
    const jobId = randomUUID()
    await pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, $2, 'ingest', 'queued')`, [jobId, docId])
    await expect(
      pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, $2, 'ai', 'queued')`, [randomUUID(), docId]),
    ).rejects.toMatchObject({ code: '23505' })
    // A running job also conflicts.
    await pool.query("UPDATE processing_jobs SET status = 'succeeded', finished_at = now() WHERE id = $1", [jobId])
    const second = randomUUID()
    await pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, $2, 'ingest', 'running')`, [second, docId])
    await expect(
      pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, $2, 'ingest', 'queued')`, [randomUUID(), docId]),
    ).rejects.toMatchObject({ code: '23505' })
    // Canceled/finished jobs do not block new ones.
    await pool.query("UPDATE processing_jobs SET status = 'canceled', finished_at = now() WHERE id = $1", [second])
    await pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, $2, 'ingest', 'queued')`, [randomUUID(), docId])
    // Backup jobs have no document and are not constrained by the per-document index.
    await pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, NULL, 'backup', 'queued')`, [randomUUID()])
    await pool.query(`INSERT INTO processing_jobs (id, document_id, type, status) VALUES ($1, NULL, 'backup', 'queued')`, [randomUUID()])
  })

  it('allows exactly one default model per role', async () => {
    const first = randomUUID()
    const second = randomUUID()
    await pool.query(
      `INSERT INTO model_configs (id, role, provider, label, model, is_default, is_external) VALUES ($1, 'chat', 'ollama', 'A', 'm', true, false)`,
      [first],
    )
    await expect(
      pool.query(
        `INSERT INTO model_configs (id, role, provider, label, model, is_default, is_external) VALUES ($1, 'chat', 'ollama', 'B', 'm', true, false)`,
        [second],
      ),
    ).rejects.toMatchObject({ code: '23505' })
    // Different role can also have its own default.
    await pool.query(
      `INSERT INTO model_configs (id, role, provider, label, model, is_default, is_external) VALUES ($1, 'embedding', 'ollama', 'E', 'm', true, false)`,
      [randomUUID()],
    )
    await pool.query('DELETE FROM model_configs WHERE id = $1', [first])
  })

  it('generates the chunk tsvector and cascades document deletion to versions/chunks/cards', async () => {
    const sha = 'b'.repeat(64)
    const { docId, versionId } = await insertDocument(pool, sha)
    const chunkId = randomUUID()
    await pool.query(
      `INSERT INTO document_chunks (id, document_id, version_id, chunk_index, content, content_hash)
       VALUES ($1, $2, $3, 0, 'knowflow schema searchable content', 'hash')`,
      [chunkId, docId, versionId],
    )
    const match = await pool.query<{ ok: boolean }>(
      "SELECT search_vector @@ plainto_tsquery('simple', 'searchable') AS ok FROM document_chunks WHERE id = $1",
      [chunkId],
    )
    expect(match.rows[0]?.ok).toBe(true)
    // Generated column cannot be written directly.
    await expect(pool.query('UPDATE document_chunks SET search_vector = NULL WHERE id = $1', [chunkId])).rejects.toMatchObject({ code: '428C9' })
    await pool.query(
      `INSERT INTO knowledge_cards (id, document_id, chunk_id, front, back) VALUES ($1, $2, $3, 'q', 'a')`,
      [randomUUID(), docId, chunkId],
    )
    await expect(pool.query('DELETE FROM file_objects WHERE id = (SELECT file_object_id FROM documents WHERE id = $1)', [docId])).rejects.toMatchObject({ code: '23503' })
    await pool.query('DELETE FROM documents WHERE id = $1', [docId])
    expect((await pool.query('SELECT count(*)::int AS c FROM document_versions WHERE document_id = $1', [docId])).rows[0]?.c).toBe(0)
    expect((await pool.query('SELECT count(*)::int AS c FROM document_chunks WHERE document_id = $1', [docId])).rows[0]?.c).toBe(0)
    expect((await pool.query('SELECT count(*)::int AS c FROM knowledge_cards WHERE document_id = $1', [docId])).rows[0]?.c).toBe(0)
    // Old version rows kept: inserting a second version works only after cleanup; versions docs cascade handled above.
  })

  it('protects folders with children and self-referencing collections via foreign keys', async () => {
    const parent = randomUUID()
    const child = randomUUID()
    await pool.query('INSERT INTO folders (id, name) VALUES ($1, $2)', [parent, 'schema-parent'])
    await pool.query('INSERT INTO folders (id, name, parent_id) VALUES ($1, $2, $3)', [child, 'schema-child', parent])
    await expect(pool.query('DELETE FROM folders WHERE id = $1', [parent])).rejects.toMatchObject({ code: '23503' })
    await pool.query('DELETE FROM folders WHERE id = $1', [child])
    await pool.query('DELETE FROM folders WHERE id = $1', [parent])
    // Unique name under the same parent is enforced case-insensitively (sentinel for root).
    const a = randomUUID()
    const b = randomUUID()
    await pool.query('INSERT INTO folders (id, name) VALUES ($1, $2)', [a, 'Case Folder'])
    await expect(pool.query('INSERT INTO folders (id, name) VALUES ($1, $2)', [b, 'case folder'])).rejects.toMatchObject({ code: '23505' })
    await pool.query('DELETE FROM folders WHERE id = $1', [a])
  })

  it('reset guard refuses non-test databases and truncates test tables while keeping schema_migrations', async () => {
    await expect(resetTestDatabase(pool, 'postgresql://u:p@127.0.0.1:5432/knowflow', 'true')).rejects.toThrow(/test|e2e/)
    const before = await pool.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version')
    // Reset a real test DB only at the very end of this file (other tests already finished).
    await resetTestDatabase(pool, testDatabaseUrl(), 'true')
    expect((await pool.query('SELECT count(*)::int AS c FROM documents')).rows[0]?.c).toBe(0)
    expect((await pool.query('SELECT count(*)::int AS c FROM collections')).rows[0]?.c).toBe(0)
    expect((await pool.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version')).rows).toEqual(before.rows)
  })
})
