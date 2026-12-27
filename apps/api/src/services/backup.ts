/**
 * Application-level backup & restore.
 *
 * Archive = tar.gz containing:
 *   manifest.json  (format/version, schema migrations, counts, object checksums)
 *   data.json      (all app tables except sessions/processing_jobs/backup_records/audit_logs)
 *   objects/<sha[0:2]>/<sha256>  (original file bytes, content-addressed)
 *
 * Restore validates the manifest, schema parity and every object checksum,
 * creates a pre-restore backup, writes objects, then replaces DB rows in a
 * single transaction. Sessions and jobs are cleared (sessions are excluded from
 * backups, so the user logs in again). API keys stay encrypted under the
 * current APP_ENCRYPTION_KEY; a different master key makes them unusable
 * (hasApiKey=false, keyUnusable=true) rather than crashing.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as tar from 'tar'
import type {
  BackupConfig,
  BackupRecord,
  RestoreResponse,
} from '@knowflow/shared'
import {
  getAppliedMigrations,
  getSchemaVersion,
  queryOne,
  queryRows,
  withTransaction,
} from '@knowflow/database'
import type { DbPool, Queryable } from '@knowflow/database'
import type { StorageAdapter } from '@knowflow/storage'
import type { AppConfig } from '../config.ts'
import { AppError, conflict, notFound, safeErrorMessage } from '../errors.ts'
import { createTempDir } from '../paths.ts'
import { writeAudit } from './audit.ts'
import { getBackupConfig } from './settings.ts'
import type { RuntimeLog } from '../logger.ts'

export const BACKUP_FORMAT = 'knowflow-backup'
export const BACKUP_FORMAT_VERSION = 1
const BACKUP_LOCK_KEY = 'knowflow:backup'
const MAX_ARCHIVE_ENTRIES = 20_000
const MAX_ARCHIVE_UNCOMPRESSED = 5 * 1024 * 1024 * 1024
const EXCLUDED_TABLES = ['sessions', 'processing_jobs', 'backup_records', 'audit_logs'] as const

/** Tables restored in dependency order (documents.current_version_id is fixed up afterwards). */
export const BACKUP_TABLES = [
  'users',
  'app_settings',
  'folders',
  'collections',
  'tags',
  'entities',
  'model_configs',
  'file_objects',
  'documents',
  'document_versions',
  'document_chunks',
  'document_collections',
  'document_tags',
  'knowledge_cards',
  'review_plans',
  'review_plan_collections',
  'review_logs',
  'relations',
  'document_entity_mentions',
  'embeddings',
  'conversations',
  'messages',
  'citations',
  'search_history',
] as const

const DELETE_ORDER = [
  'citations',
  'messages',
  'conversations',
  'embeddings',
  'document_entity_mentions',
  'relations',
  'review_logs',
  'review_plan_collections',
  'review_plans',
  'knowledge_cards',
  'document_tags',
  'document_collections',
  'document_chunks',
  'document_versions',
  'documents',
  'file_objects',
  'model_configs',
  'entities',
  'tags',
  'collections',
  'folders',
  'app_settings',
  'users',
  'search_history',
] as const

export type BackupContext = {
  config: AppConfig
  pool: DbPool
  storage: StorageAdapter
  runtimeLog: RuntimeLog
}

export type RestoreContext = BackupContext & {
  pauseWorker?: () => Promise<void>
  resumeWorker?: () => void
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function listFilesRecursive(dir: string, base = ''): Promise<string[]> {
  const out: string[] = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await listFilesRecursive(join(dir, entry.name), rel)))
    else out.push(rel)
  }
  return out
}

function backupFilename(id: string, kind: 'manual' | 'auto'): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `knowflow-backup-${stamp}-${kind}-${id.slice(0, 8)}.tar.gz`
}

type BackupRecordRow = {
  id: string
  kind: 'manual' | 'auto'
  status: 'running' | 'completed' | 'failed'
  filename: string | null
  storage_path: string | null
  size_bytes: string | number | null
  sha256: string | null
  note: string | null
  error: string | null
  app_version: string | null
  schema_version: string | null
  created_at: Date | string
  completed_at: Date | string | null
}

function toBackupRecord(row: BackupRecordRow): BackupRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    filename: row.filename,
    sizeBytes: row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes),
    sha256: row.sha256,
    note: row.note,
    error: row.error,
    createdAt: new Date(row.created_at).toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  }
}

const RECORD_COLUMNS =
  'id, kind, status, filename, storage_path, size_bytes, sha256, note, error, app_version, schema_version, created_at, completed_at'

/** Acquire the cross-operation backup/restore advisory lock (non-blocking). */
export async function withBackupLock<T>(pool: DbPool, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    const result = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [BACKUP_LOCK_KEY])
    if (!result.rows[0]?.ok) throw conflict('已有备份或恢复操作正在进行，请稍后再试')
    try {
      return await fn()
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [BACKUP_LOCK_KEY]).catch(() => undefined)
    }
  } finally {
    client.release()
  }
}

export async function listBackups(db: DbPool): Promise<BackupRecord[]> {
  const rows = await queryRows<BackupRecordRow>(
    db,
    `SELECT ${RECORD_COLUMNS} FROM backup_records ORDER BY created_at DESC, id DESC`,
  )
  return rows.map(toBackupRecord)
}

export async function getBackupRecord(db: DbPool, id: string): Promise<BackupRecord | null> {
  const row = await queryOne<BackupRecordRow>(db, `SELECT ${RECORD_COLUMNS} FROM backup_records WHERE id = $1`, [id])
  return row ? toBackupRecord(row) : null
}

/** Resolve a stored backup filename to an absolute path inside backupsDir. */
export function resolveBackupPath(config: AppConfig, filename: string): string {
  if (!filename || filename !== basename(filename) || filename.includes('..') || /[\\/]/.test(filename)) {
    throw new Error('备份文件名不合法')
  }
  const full = resolve(config.backupsDir, filename)
  if (!full.startsWith(resolve(config.backupsDir) + sep)) throw new Error('备份路径越界')
  return full
}

// ---------------------------------------------------------------------------
// Data collection / insertion
// ---------------------------------------------------------------------------

function tableSelectSql(table: string): string {
  if (table === 'folders' || table === 'collections') {
    // Root-first order so self-referencing rows satisfy FKs even under per-row checks.
    return `WITH RECURSIVE tree AS (
        SELECT id, parent_id, 0 AS depth FROM ${table} WHERE parent_id IS NULL
        UNION ALL
        SELECT c.id, c.parent_id, tree.depth + 1 FROM ${table} c JOIN tree ON c.parent_id = tree.id
      )
      SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY tree.depth, t.id), '[]'::jsonb) AS rows
      FROM tree JOIN ${table} t ON t.id = tree.id`
  }
  if (table === 'document_chunks') {
    return `SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', id, 'document_id', document_id, 'version_id', version_id, 'chunk_index', chunk_index,
        'content', content, 'token_count', token_count, 'char_start', char_start, 'char_end', char_end,
        'locator', locator, 'heading_path', heading_path, 'content_hash', content_hash, 'created_at', created_at
      )), '[]'::jsonb) AS rows FROM document_chunks`
  }
  if (table === 'embeddings') {
    return `SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', id, 'chunk_id', chunk_id, 'model_config_id', model_config_id,
        'embedding', embedding::text, 'dimensions', dimensions, 'content_hash', content_hash, 'created_at', created_at
      )), '[]'::jsonb) AS rows FROM embeddings`
  }
  return `SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) AS rows FROM ${table} t`
}

type BackupData = {
  formatVersion: number
  exportedAt: string
  tables: Record<string, unknown[]>
}

async function collectData(pool: DbPool): Promise<BackupData> {
  const tables: Record<string, unknown[]> = {}
  for (const table of BACKUP_TABLES) {
    const row = await queryOne<{ rows: unknown }>(pool, tableSelectSql(table))
    const rows = Array.isArray(row?.rows) ? (row.rows as unknown[]) : []
    tables[table] = rows
  }
  return { formatVersion: BACKUP_FORMAT_VERSION, exportedAt: new Date().toISOString(), tables }
}

type ColumnInfo = { column_name: string; data_type: string; udt_name: string }

/**
 * Insert backup rows with column-aware casts.
 *
 * IMPORTANT: `jsonb_populate_recordset` maps JSON `null` to SQL NULL, which
 * breaks NOT NULL JSONB columns (e.g. app_settings.value holding the JSON
 * literal null for `external_ai_consent_at`). Here JSONB columns are passed
 * through as raw JSON (`r->'col'`), preserving the JSON `null` value; all other
 * columns are cast from their text representation. Generated columns
 * (document_chunks.search_vector) are skipped. `documents.current_version_id`
 * is inserted as NULL and restored from document_versions.is_current after all
 * tables are loaded (circular FK).
 */
async function insertTable(client: Queryable, table: string, rows: unknown[]): Promise<void> {
  if (rows.length === 0) return
  const columnRows = await queryRows<ColumnInfo>(
    client,
    `SELECT column_name, data_type, udt_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' AND identity_generation IS NULL
     ORDER BY ordinal_position`,
    [table],
  )
  if (columnRows.length === 0) throw new Error(`恢复失败：找不到数据表 ${table} 的列信息`)
  const columns: string[] = []
  const expressions: string[] = []
  for (const column of columnRows) {
    const name = column.column_name
    const quoted = `"${name.replace(/"/g, '""')}"`
    columns.push(quoted)
    if (table === 'documents' && name === 'current_version_id') {
      expressions.push('NULL::uuid')
    } else if (column.data_type === 'jsonb') {
      expressions.push(`r->'${name.replace(/'/g, "''")}'`)
    } else if (column.data_type === 'ARRAY') {
      throw new Error(`恢复失败：暂不支持数组列 ${table}.${name}`)
    } else {
      // timestamp with time zone -> timestamptz, vector -> vector, etc.
      expressions.push(`(r->>'${name.replace(/'/g, "''")}')::${column.udt_name}`)
    }
  }
  const payload = JSON.stringify(rows)
  await client.query(
    `INSERT INTO "${table}" (${columns.join(', ')}) SELECT ${expressions.join(', ')} FROM jsonb_array_elements($1::jsonb) AS r`,
    [payload],
  )
}

// ---------------------------------------------------------------------------
// Archive validation
// ---------------------------------------------------------------------------

export type BackupManifest = {
  format: typeof BACKUP_FORMAT
  formatVersion: number
  appVersion: string
  schemaVersion: string
  schemaMigrations: { version: string; name?: string; checksum: string }[]
  createdAt: string
  backupRecordId?: string
  counts: {
    tableCounts: Record<string, number>
    objects: number
    objectBytes: number
  }
  objects: { key: string; sha256: string; sizeBytes: number }[]
  excludedTables: string[]
}

export type ValidatedArchive = {
  manifest: BackupManifest
  data: BackupData
  tempDir: string
  archivePath: string
}

function badArchive(message: string): AppError {
  return new AppError('VALIDATION_ERROR', `备份文件校验失败：${message}`)
}

function normalizeTarPath(path: string): string {
  return path.replace(/^\.\//, '').replace(/\/+$/, '')
}

const ALLOWED_ARCHIVE_PATHS = [
  /^manifest\.json$/,
  /^data\.json$/,
  /^objects$/,
  /^objects\/[0-9a-f]{2}$/,
  /^objects\/[0-9a-f]{2}\/[0-9a-f]{64}$/,
]

/**
 * List, validate and extract a backup archive into a private temp dir.
 * Caller must remove `tempDir` afterwards. Throws AppError on any invalid input.
 */
export async function validateBackupArchive(ctx: { config: AppConfig; pool: DbPool }, archivePath: string): Promise<ValidatedArchive> {
  let info
  try {
    info = await stat(archivePath)
  } catch {
    throw notFound('备份文件不存在')
  }
  if (!info.isFile() || info.size === 0) throw badArchive('文件为空或不是普通文件')

  // 1) List entries and validate names/types/limits before extracting anything.
  type EntryInfo = { path: string; type: string; size: number }
  const entries: EntryInfo[] = []
  try {
    await tar.t({
      file: archivePath,
      onEntry: (entry) => {
        entries.push({ path: entry.path, type: entry.type, size: entry.size })
      },
    })
  } catch (error) {
    throw badArchive(`无法读取归档（${safeErrorMessage(error, 120)}）`)
  }
  if (entries.length === 0) throw badArchive('归档为空')
  if (entries.length > MAX_ARCHIVE_ENTRIES) throw badArchive('归档条目过多')
  let totalUncompressed = 0
  const normalizedPaths = new Set<string>()
  let hasManifest = false
  let hasData = false
  for (const entry of entries) {
    const normalized = normalizeTarPath(entry.path)
    if (normalized.includes('\\') || normalized.split('/').some((part) => part === '..' || part === '.' || part === '')) {
      throw badArchive('归档包含不安全的路径')
    }
    if (!ALLOWED_ARCHIVE_PATHS.some((pattern) => pattern.test(normalized))) {
      throw badArchive('归档包含未预期的文件')
    }
    if (entry.type !== 'File' && entry.type !== 'Directory') {
      throw badArchive('归档包含链接或特殊文件')
    }
    totalUncompressed += Number(entry.size) || 0
    if (totalUncompressed > MAX_ARCHIVE_UNCOMPRESSED) throw badArchive('归档解压后体积过大')
    normalizedPaths.add(normalized)
    if (normalized === 'manifest.json') hasManifest = true
    if (normalized === 'data.json') hasData = true
  }
  if (!hasManifest || !hasData) throw badArchive('归档缺少 manifest.json 或 data.json')

  const tempDir = await createTempDir(ctx.config, 'restore')
  try {
    await tar.x({ file: archivePath, cwd: tempDir, preservePaths: false })
    const manifestRaw = await readFile(join(tempDir, 'manifest.json'), 'utf8')
    const dataRaw = await readFile(join(tempDir, 'data.json'), 'utf8')
    if (manifestRaw.length > 4 * 1024 * 1024) throw badArchive('manifest.json 过大')
    let manifest: unknown
    let data: unknown
    try {
      manifest = JSON.parse(manifestRaw)
      data = JSON.parse(dataRaw)
    } catch {
      throw badArchive('manifest.json 或 data.json 不是合法的 JSON')
    }
    const validatedManifest = validateManifestShape(manifest)
    const validatedData = validateDataShape(data)

    // 2) Schema parity: same migrations + checksums as the running code.
    const current = await getAppliedMigrations(ctx.pool)
    const currentMap = new Map(current.map((migration) => [migration.version, migration.checksum]))
    const backupMap = new Map(validatedManifest.schemaMigrations.map((migration) => [migration.version, migration.checksum]))
    if (currentMap.size !== backupMap.size) {
      throw conflict('备份的数据库结构版本与当前程序不一致，无法恢复（请使用相同版本的 KnowFlow AI）')
    }
    for (const [version, checksum] of currentMap) {
      if (backupMap.get(version) !== checksum) {
        throw conflict('备份的数据库结构版本与当前程序不一致，无法恢复（请使用相同版本的 KnowFlow AI）')
      }
    }

    // 3) Objects: every listed object must exist, match size & sha256; no unlisted files.
    for (const object of validatedManifest.objects) {
      if (!/^objects\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(object.key) || !object.key.endsWith(`/${object.sha256}`)) {
        throw badArchive('对象清单包含非法键')
      }
      const objectPath = join(tempDir, object.key)
      let objectStat
      try {
        objectStat = await stat(objectPath)
      } catch {
        throw badArchive('对象文件缺失')
      }
      if (!objectStat.isFile() || objectStat.size !== object.sizeBytes) throw badArchive('对象大小与清单不一致')
      const actual = await sha256File(objectPath)
      if (actual !== object.sha256) throw badArchive('对象校验和不一致')
    }
    const extractedObjectFiles = await listFilesRecursive(join(tempDir, 'objects'))
    const listed = new Set(validatedManifest.objects.map((object) => object.key.replace(/^objects\//, '')))
    for (const file of extractedObjectFiles) {
      if (!listed.has(file)) throw badArchive('归档包含清单之外的对象文件')
    }
    if (extractedObjectFiles.length !== validatedManifest.objects.length) throw badArchive('归档对象数量与清单不一致')

    // 4) Row counts sanity check against manifest.
    for (const table of BACKUP_TABLES) {
      const rows = validatedData.tables[table] ?? []
      const declared = validatedManifest.counts.tableCounts[table]
      if (typeof declared === 'number' && declared !== rows.length) throw badArchive('数据行数与清单不一致')
    }
    return { manifest: validatedManifest, data: validatedData, tempDir, archivePath }
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    if (error instanceof AppError) throw error
    throw badArchive(safeErrorMessage(error, 160))
  }
}

function validateManifestShape(raw: unknown): BackupManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw badArchive('manifest 结构不合法')
  const value = raw as Record<string, unknown>
  if (value.format !== BACKUP_FORMAT) throw badArchive('不是 KnowFlow 备份文件')
  if (value.formatVersion !== BACKUP_FORMAT_VERSION) throw badArchive('不支持的备份格式版本')
  if (typeof value.appVersion !== 'string' || typeof value.schemaVersion !== 'string') throw badArchive('manifest 缺少版本信息')
  if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt))) throw badArchive('manifest 时间不合法')
  if (!Array.isArray(value.schemaMigrations)) throw badArchive('manifest 缺少迁移列表')
  const schemaMigrations: { version: string; name?: string; checksum: string }[] = []
  for (const item of value.schemaMigrations) {
    if (typeof item !== 'object' || item === null) throw badArchive('迁移列表不合法')
    const record = item as Record<string, unknown>
    if (typeof record.version !== 'string' || typeof record.checksum !== 'string') throw badArchive('迁移列表不合法')
    schemaMigrations.push({ version: record.version, name: typeof record.name === 'string' ? record.name : undefined, checksum: record.checksum })
  }
  if (!Array.isArray(value.objects)) throw badArchive('manifest 缺少对象清单')
  const objects: BackupManifest['objects'] = []
  for (const item of value.objects) {
    if (typeof item !== 'object' || item === null) throw badArchive('对象清单不合法')
    const record = item as Record<string, unknown>
    if (
      typeof record.key !== 'string' ||
      typeof record.sha256 !== 'string' ||
      typeof record.sizeBytes !== 'number' ||
      !Number.isFinite(record.sizeBytes) ||
      record.sizeBytes < 0
    ) {
      throw badArchive('对象清单不合法')
    }
    objects.push({ key: record.key, sha256: record.sha256, sizeBytes: record.sizeBytes })
  }
  const countsRaw = typeof value.counts === 'object' && value.counts !== null ? (value.counts as Record<string, unknown>) : {}
  const tableCountsRaw = typeof countsRaw.tableCounts === 'object' && countsRaw.tableCounts !== null ? (countsRaw.tableCounts as Record<string, unknown>) : {}
  const tableCounts: Record<string, number> = {}
  for (const [key, count] of Object.entries(tableCountsRaw)) {
    if (typeof count === 'number' && Number.isFinite(count)) tableCounts[key] = count
  }
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: value.appVersion,
    schemaVersion: value.schemaVersion,
    schemaMigrations,
    createdAt: value.createdAt,
    backupRecordId: typeof value.backupRecordId === 'string' ? value.backupRecordId : undefined,
    counts: {
      tableCounts,
      objects: typeof countsRaw.objects === 'number' ? countsRaw.objects : objects.length,
      objectBytes: typeof countsRaw.objectBytes === 'number' ? countsRaw.objectBytes : 0,
    },
    objects,
    excludedTables: Array.isArray(value.excludedTables) ? value.excludedTables.filter((item): item is string => typeof item === 'string') : [...EXCLUDED_TABLES],
  }
}

function validateDataShape(raw: unknown): BackupData {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw badArchive('data.json 结构不合法')
  const value = raw as Record<string, unknown>
  if (value.formatVersion !== BACKUP_FORMAT_VERSION) throw badArchive('data.json 格式版本不匹配')
  const tablesRaw = value.tables
  if (typeof tablesRaw !== 'object' || tablesRaw === null || Array.isArray(tablesRaw)) throw badArchive('data.json 缺少表数据')
  const tables: Record<string, unknown[]> = {}
  const allowed = new Set<string>(BACKUP_TABLES)
  for (const [name, rows] of Object.entries(tablesRaw as Record<string, unknown>)) {
    if (!allowed.has(name)) throw badArchive('data.json 包含未知数据表')
    if (!Array.isArray(rows)) throw badArchive('data.json 表数据不合法')
    tables[name] = rows
  }
  for (const table of BACKUP_TABLES) {
    if (!(table in tables)) throw badArchive('data.json 缺少必要的数据表')
  }
  return { formatVersion: BACKUP_FORMAT_VERSION, exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : '', tables }
}

// ---------------------------------------------------------------------------
// Create backup
// ---------------------------------------------------------------------------

/** Create a backup record + archive. Caller must hold the backup lock. */
export async function createBackupRecord(
  ctx: BackupContext,
  input: { kind: 'manual' | 'auto'; note?: string | null },
): Promise<BackupRecord> {
  const { config, pool, storage, runtimeLog } = ctx
  const id = randomUUID()
  const note = input.note?.trim() || null
  const schemaVersion = await getSchemaVersion(pool)
  const applied = await getAppliedMigrations(pool)
  await pool.query(
    `INSERT INTO backup_records (id, kind, status, note, app_version, schema_version) VALUES ($1, $2, 'running', $3, $4, $5)`,
    [id, input.kind, note, config.appVersion, schemaVersion],
  )
  const tempDir = await createTempDir(config, 'backup')
  const tmpTar = join(config.tmpDir, `backup-${id}.tar.gz`)
  try {
    await mkdir(config.backupsDir, { recursive: true, mode: 0o700 })
    await mkdir(join(tempDir, 'objects'), { recursive: true, mode: 0o700 })
    const data = await collectData(pool)
    const objectRows = await queryRows<{ sha256: string; storage_key: string; size_bytes: string | number }>(
      pool,
      'SELECT sha256, storage_key, size_bytes FROM file_objects ORDER BY sha256 ASC',
    )
    const manifestObjects: BackupManifest['objects'] = []
    let objectBytes = 0
    for (const object of objectRows) {
      const destination = join(tempDir, object.storage_key)
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      let stream
      try {
        stream = await storage.getStream(object.storage_key)
      } catch {
        throw new Error(`缺少存储对象（sha256 前缀 ${object.sha256.slice(0, 8)}），无法生成完整备份`)
      }
      await pipeline(stream, createWriteStream(destination, { mode: 0o600 }))
      const actual = await sha256File(destination)
      if (actual !== object.sha256) {
        throw new Error(`存储对象校验失败（sha256 前缀 ${object.sha256.slice(0, 8)}）`)
      }
      const sizeBytes = Number(object.size_bytes)
      manifestObjects.push({ key: object.storage_key, sha256: object.sha256, sizeBytes })
      objectBytes += sizeBytes
    }
    const tableCounts: Record<string, number> = {}
    for (const table of BACKUP_TABLES) tableCounts[table] = data.tables[table]?.length ?? 0
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: config.appVersion,
      schemaVersion: schemaVersion ?? '',
      schemaMigrations: applied.map((migration) => ({ version: migration.version, name: migration.name, checksum: migration.checksum })),
      createdAt: new Date().toISOString(),
      backupRecordId: id,
      counts: { tableCounts, objects: manifestObjects.length, objectBytes },
      objects: manifestObjects,
      excludedTables: [...EXCLUDED_TABLES],
    }
    await writeFile(join(tempDir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })
    await writeFile(join(tempDir, 'data.json'), JSON.stringify(data), { mode: 0o600 })
    await tar.c({ gzip: true, file: tmpTar, cwd: tempDir, portable: true }, ['manifest.json', 'data.json', 'objects'])
    await chmod(tmpTar, 0o600).catch(() => undefined)
    const archiveStat = await stat(tmpTar)
    const archiveSha = await sha256File(tmpTar)
    const filename = backupFilename(id, input.kind)
    const finalPath = resolveBackupPath(config, filename)
    await rename(tmpTar, finalPath)
    await chmod(finalPath, 0o600).catch(() => undefined)
    await pool.query(
      `UPDATE backup_records SET status = 'completed', filename = $2, storage_path = $2, size_bytes = $3, sha256 = $4, completed_at = now() WHERE id = $1`,
      [id, filename, archiveStat.size, archiveSha],
    )
    runtimeLog.info('backup.created', { backupId: id, kind: input.kind, sizeBytes: archiveStat.size, objects: manifestObjects.length })
    const record = await getBackupRecord(pool, id)
    if (!record) throw new Error('备份记录读取失败')
    return record
  } catch (error) {
    const message = safeErrorMessage(error, 400)
    await pool.query(`UPDATE backup_records SET status = 'failed', error = $2, completed_at = now() WHERE id = $1`, [id, message]).catch(() => undefined)
    runtimeLog.error('backup.failed', { backupId: id, kind: input.kind, reason: message.slice(0, 120) })
    const record = await getBackupRecord(pool, id)
    if (record) return record
    return {
      id,
      kind: input.kind,
      status: 'failed',
      filename: null,
      sizeBytes: null,
      sha256: null,
      note,
      error: message,
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(tmpTar, { force: true }).catch(() => undefined)
  }
}

/** Manual backup with lock handling. Returns the record (failed records included). */
export async function createManualBackup(ctx: BackupContext, note?: string | null): Promise<BackupRecord> {
  return withBackupLock(ctx.pool, () => createBackupRecord(ctx, { kind: 'manual', note }))
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

async function performRestore(
  ctx: RestoreContext,
  bundle: ValidatedArchive,
  restoredFrom: { backupId: string; filename: string; createdAt: string },
  preRestoreBackupId: string,
): Promise<RestoreResponse> {
  const { pool, storage, runtimeLog } = ctx
  try {
    // 1) Put object bytes into storage (idempotent, content-addressed).
    for (const object of bundle.manifest.objects) {
      const source = join(bundle.tempDir, object.key)
      if (!(await storage.exists(object.key))) {
        await storage.put(object.key, createReadStream(source), { sha256: object.sha256, sizeBytes: object.sizeBytes })
      }
    }
    // 2) Replace all app data in one transaction.
    const counts = bundle.data.tables
    await withTransaction(pool, async (client) => {
      await client.query('DELETE FROM sessions')
      await client.query('DELETE FROM processing_jobs')
      for (const table of DELETE_ORDER) {
        await client.query(`DELETE FROM ${table}`)
      }
      for (const table of BACKUP_TABLES) {
        await insertTable(client, table, counts[table] ?? [])
      }
      // Restore each document's current version pointer from the version table.
      await client.query(
        `UPDATE documents d SET current_version_id = v.id FROM document_versions v
         WHERE v.document_id = d.id AND v.is_current AND d.current_version_id IS NULL`,
      )
    })
    await writeAudit(
      pool,
      {
        action: 'backup.restore',
        entityType: 'backup',
        entityId: restoredFrom.backupId,
        metadata: {
          filename: restoredFrom.filename,
          preRestoreBackupId,
          documents: (counts.documents ?? []).length,
          objects: bundle.manifest.objects.length,
          sessionsInvalidated: true,
        },
      },
      runtimeLog,
    )
    runtimeLog.info('backup.restored', {
      backupId: restoredFrom.backupId,
      documents: (counts.documents ?? []).length,
      objects: bundle.manifest.objects.length,
    })
    return { ok: true, restoredFrom, preRestoreBackupId }
  } finally {
    await rm(bundle.tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Restore a completed backup record (same-instance rollback). Acquires the
 * backup lock, pauses the in-process worker, validates the archive, creates a
 * pre-restore safety backup, then restores. Sessions are invalidated.
 */
export async function restoreBackupRecord(ctx: RestoreContext, backupId: string): Promise<RestoreResponse> {
  const record = await getBackupRecord(ctx.pool, backupId)
  if (!record) throw notFound('备份记录不存在')
  if (record.status !== 'completed' || !record.filename) throw conflict('只有已完成的备份才能恢复')
  const archivePath = resolveBackupPath(ctx.config, record.filename)
  const restoredFrom = { backupId: record.id, filename: record.filename, createdAt: record.createdAt }
  return restoreWithPreBackup(ctx, archivePath, restoredFrom, '恢复前自动备份（手动恢复）')
}

/**
 * Restore from an arbitrary archive path (disaster recovery CLI). Finds the
 * backup id from the archive manifest; used when the DB/instance is fresh.
 */
export async function restoreBackupArchive(ctx: RestoreContext, archivePath: string): Promise<RestoreResponse> {
  const bundle = await validateBackupArchive(ctx, archivePath)
  const restoredFrom = {
    backupId: bundle.manifest.backupRecordId ?? 'cli-import',
    filename: basename(archivePath),
    createdAt: bundle.manifest.createdAt,
  }
  try {
    return await withBackupLock(ctx.pool, async () => {
      await ctx.pauseWorker?.()
      try {
        const pre = await createBackupRecord(ctx, { kind: 'manual', note: '恢复前自动备份（命令行恢复）' })
        if (pre.status !== 'completed') throw new AppError('INTERNAL_ERROR', '创建恢复前备份失败，已中止恢复')
        return await performRestore(ctx, bundle, restoredFrom, pre.id)
      } finally {
        ctx.resumeWorker?.()
      }
    })
  } finally {
    // performRestore removes the temp dir on success; this covers lock/validation aborts.
    await rm(bundle.tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function restoreWithPreBackup(
  ctx: RestoreContext,
  archivePath: string,
  restoredFrom: { backupId: string; filename: string; createdAt: string },
  preRestoreNote: string,
): Promise<RestoreResponse> {
  return withBackupLock(ctx.pool, async () => {
    // Validate first so an invalid archive never triggers a pre-restore backup.
    const bundle = await validateBackupArchive(ctx, archivePath)
    await ctx.pauseWorker?.()
    try {
      const pre = await createBackupRecord(ctx, { kind: 'manual', note: preRestoreNote })
      if (pre.status !== 'completed') {
        await rm(bundle.tempDir, { recursive: true, force: true }).catch(() => undefined)
        throw new AppError('INTERNAL_ERROR', '创建恢复前备份失败，已中止恢复')
      }
      return await performRestore(ctx, bundle, restoredFrom, pre.id)
    } finally {
      ctx.resumeWorker?.()
    }
  })
}

// ---------------------------------------------------------------------------
// Delete & retention
// ---------------------------------------------------------------------------

export async function deleteBackupRecord(ctx: BackupContext, id: string): Promise<void> {
  const row = await queryOne<BackupRecordRow>(ctx.pool, `SELECT ${RECORD_COLUMNS} FROM backup_records WHERE id = $1`, [id])
  if (!row) throw notFound('备份记录不存在')
  if (row.status === 'running') throw conflict('备份正在进行中，无法删除')
  if (row.storage_path) {
    try {
      const filePath = resolveBackupPath(ctx.config, row.storage_path)
      await rm(filePath, { force: true })
    } catch {
      // Missing file is fine; still delete the record.
    }
  }
  await ctx.pool.query('DELETE FROM backup_records WHERE id = $1', [id])
  ctx.runtimeLog.info('backup.deleted', { backupId: id, kind: row.kind })
}

/** Delete oldest completed auto backups beyond retentionCount (manual backups are never touched). */
export async function applyBackupRetention(ctx: BackupContext, retentionCount: number): Promise<string[]> {
  const keep = Math.max(1, Math.min(50, retentionCount))
  const rows = await queryRows<{ id: string; filename: string | null }>(
    ctx.pool,
    `SELECT id, filename FROM backup_records WHERE kind = 'auto' AND status = 'completed' ORDER BY created_at DESC, id DESC`,
  )
  const removed: string[] = []
  for (const row of rows.slice(keep)) {
    try {
      if (row.filename) await rm(resolveBackupPath(ctx.config, row.filename), { force: true })
    } catch {
      // Ignore file deletion errors; the record is still removed.
    }
    await ctx.pool.query('DELETE FROM backup_records WHERE id = $1', [row.id])
    removed.push(row.id)
  }
  if (removed.length > 0) ctx.runtimeLog.info('backup.retention', { removed: removed.length, retentionCount: keep })
  return removed
}

export { getBackupConfig }
export type { BackupConfig }
