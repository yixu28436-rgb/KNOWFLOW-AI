/**
 * DB-free unit tests for the database package: numbered migration discovery,
 * checksums, stable UUIDs and the test-reset guard. Schema/migration behavior
 * against a live test database is covered by apps/api/test/integration/schema.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  BUILTIN_EMBEDDING_MODEL_ID,
  assertResetAllowed,
  collectionSeedId,
  getSchemaVersion,
  loadMigrationFiles,
  stableUuid,
} from '../src/index.ts'
import { PRESET_COLLECTIONS } from '@knowflow/shared'

describe('migration files', () => {
  const migrations = loadMigrationFiles()

  it('discovers the numbered SQL migrations in version order', () => {
    expect(migrations.length).toBeGreaterThanOrEqual(5)
    const versions = migrations.map((migration) => migration.version)
    expect(versions).toEqual([...versions].sort())
    expect(versions[0]).toBe('0001')
    expect(versions).toContain('0005')
    for (const migration of migrations) {
      expect(migration.filename).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/)
      expect(migration.checksum).toMatch(/^[0-9a-f]{64}$/)
      expect(migration.sql.length).toBeGreaterThan(100)
    }
  })

  it('contains the required tables and key constraints in the migration SQL', () => {
    const all = migrations.map((migration) => migration.sql).join('\n')
    for (const table of [
      'users',
      'sessions',
      'documents',
      'document_chunks',
      'collections',
      'tags',
      'document_tags',
      'document_collections',
      'knowledge_cards',
      'entities',
      'relations',
      'embeddings',
      'conversations',
      'messages',
      'citations',
      'processing_jobs',
      'model_configs',
      'backup_records',
      'folders',
      'file_objects',
      'document_versions',
      'review_plans',
      'review_logs',
      'search_history',
      'audit_logs',
      'app_settings',
      'document_entity_mentions',
      'review_plan_collections',
      'sessions',
    ]) {
      expect(all, table).toContain(`CREATE TABLE ${table}`)
    }
    expect(all).toContain('CREATE UNIQUE INDEX processing_jobs_active_document_unique')
    expect(all).toContain('CREATE UNIQUE INDEX model_configs_default_per_role')
    expect(all).toContain('gin_trgm_ops')
    expect(all).toContain('vector')
    expect(all).toContain("WHERE status IN ('queued', 'running') AND document_id IS NOT NULL")
    expect(all).toContain('ON DELETE CASCADE')
  })
})

describe('preset seed definitions', () => {
  it('has 5 top-level and 22 child categories = 27', () => {
    expect(PRESET_COLLECTIONS).toHaveLength(5)
    const children = PRESET_COLLECTIONS.reduce((sum, top) => sum + top.children.length, 0)
    expect(children).toBe(22)
    const names = PRESET_COLLECTIONS.flatMap((top) => [top.name, ...top.children])
    expect(new Set(names).size).toBe(27)
    expect(names).toContain('AI Agent')
    expect(names).toContain('ETF')
    expect(names).toContain('生活与个人成长')
  })

  it('generates stable, unique UUIDs for preset rows and the builtin model', () => {
    const ids = new Set<string>()
    for (const top of PRESET_COLLECTIONS) {
      const topId = collectionSeedId(top.name)
      expect(ids.has(topId)).toBe(false)
      ids.add(topId)
      for (const child of top.children) {
        const childId = collectionSeedId(`${top.name}/${child}`)
        expect(ids.has(childId)).toBe(false)
        ids.add(childId)
      }
    }
    expect(ids.size).toBe(27)
    expect(BUILTIN_EMBEDDING_MODEL_ID).toBe(stableUuid('model:local-embedding'))
    expect(BUILTIN_EMBEDDING_MODEL_ID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('reset guard', () => {
  it('fails closed unless explicitly allowed on a test/e2e database', () => {
    expect(() => assertResetAllowed('postgresql://u:p@h:5432/knowflow', 'true')).toThrow()
    expect(() => assertResetAllowed('postgresql://u:p@h:5432/knowflow_test', 'false')).toThrow()
    expect(() => assertResetAllowed('not a url', 'true')).toThrow()
    expect(assertResetAllowed('postgresql://u:p@h:5432/KnowFlow_Test', 'true')).toBe('KnowFlow_Test')
  })
})

describe('schema version helper', () => {
  it('is exported for backup manifest / restore validation', () => {
    expect(typeof getSchemaVersion).toBe('function')
  })
})
