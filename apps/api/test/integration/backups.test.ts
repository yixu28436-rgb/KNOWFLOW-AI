/**
 * Integration tests for backups / restore:
 * - manual backup (record at top level, gzip tar, checksum metadata)
 * - in-app restore: validates archive, creates pre-restore backup, restores DB
 *   + objects, preserves JSON-null settings (regression: app_settings.value
 *   JSON null used to violate NOT NULL), invalidates sessions, removes data
 *   added after the backup
 * - corrupted archive rejection
 * - CLI disaster recovery restore into a fresh database + fresh DATA_DIR
 * - auto backup scheduling, retention (never manual) and delete
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  TEST_APP_ENCRYPTION_KEY,
  TEST_OWNER,
  TEST_SESSION_SECRET,
  TestClient,
  createTestApp,
  errorCode,
  header,
  json,
  testDatabaseUrl,
  textFixture,
  type TestApp,
} from './helpers.ts'
import { LocalStorageAdapter } from '@knowflow/storage'
import { resetTestDatabase } from '@knowflow/database'
import { getBackupConfig, patchBackupConfig } from '../../src/services/settings.ts'

const execFileAsync = promisify(execFile)

let ctx: TestApp
let app: TestApp['app']
let client: TestClient
let backupId = ''
let backupFilename = ''
let cachedArchivePath = ''
let archiveBytes: Buffer
const tempDirs: string[] = []
const docs: Record<string, string> = {}

type BackupRecord = {
  id: string
  kind: 'manual' | 'auto'
  status: 'running' | 'completed' | 'failed'
  filename: string | null
  sizeBytes: number | null
  sha256: string | null
  note: string | null
  error: string | null
  createdAt: string
  completedAt: string | null
}

async function listBackups(): Promise<BackupRecord[]> {
  const response = await client.get('/api/backups')
  expect(response.statusCode, response.body).toBe(200)
  return json<{ items: BackupRecord[] }>(response).items
}

async function listDocs(): Promise<{ id: string; title: string }[]> {
  const response = await client.get('/api/documents?pageSize=100')
  expect(response.statusCode, response.body).toBe(200)
  return json<{ items: { id: string; title: string }[] }>(response).items
}

async function drain(): Promise<number> {
  return ctx.worker.drain()
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function repoRoot(): string {
  const direct = resolve(process.cwd(), 'apps/api/src/cli/restore-backup.ts')
  if (existsSync(direct)) return process.cwd()
  return resolve(process.cwd(), '../..')
}

beforeAll(async () => {
  ctx = await createTestApp()
  app = ctx.app
  client = new TestClient(app)
  await client.setupOwner()
  const upload = await client.upload('/api/documents/upload', [
    { filename: 'backup-a.txt', content: textFixture('Backup document A: satellite telemetry notes.') },
    { filename: 'backup-b.txt', content: textFixture('Backup document B: orbital mechanics summary.') },
  ])
  expect(upload.statusCode, upload.body).toBe(200)
  for (const doc of json<{ uploaded: { id: string; originalFilename: string }[] }>(upload).uploaded) {
    docs[doc.originalFilename] = doc.id
  }
  expect(Object.keys(docs)).toHaveLength(2)
  await drain()
})

afterEach(() => {
  // keep going; cleanup happens in afterAll
})

afterAll(async () => {
  await ctx.close()
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
})

describe('manual backup', () => {
  it('completes synchronously and returns the BackupRecord at top level', async () => {
    const before = await client.get('/api/backups')
    expect(before.statusCode).toBe(200)
    expect(json<{ items: BackupRecord[] }>(before).items).toEqual([])
    const response = await client.post('/api/backups', { note: '集成测试备份' })
    expect(response.statusCode, response.body).toBe(200)
    const record = json<BackupRecord>(response)
    expect(record).toMatchObject({
      kind: 'manual',
      status: 'completed',
      note: '集成测试备份',
      error: null,
      filename: expect.stringMatching(/^knowflow-backup-.*-manual-[0-9a-f]{8}\.tar\.gz$/),
      sizeBytes: expect.any(Number),
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(record.sizeBytes as number).toBeGreaterThan(1000)
    expect(record.completedAt).toBeTruthy()
    backupId = record.id
    backupFilename = record.filename ?? ''
    // Record is listed, and audit + runtime log recorded the event (no content).
    const list = await listBackups()
    expect(list[0]).toMatchObject({ id: record.id, status: 'completed' })
    const audit = await client.get('/api/system/audit?limit=100')
    expect(audit.body).toContain('backup.create')
    expect(audit.body).not.toContain('satellite telemetry')
    // Backup files are 0600 inside DATA_DIR/backups.
    const { stat } = await import('node:fs/promises')
    const fileStat = await stat(resolve(ctx.config.backupsDir, backupFilename))
    expect(fileStat.mode & 0o777).toBe(0o600)
  })

  it('downloads a raw gzip tar archive that includes manifest, data and objects', async () => {
    const response = await client.get(`/api/backups/${backupId}/download`)
    expect(response.statusCode, response.body.slice(0, 200)).toBe(200)
    expect(header(response, 'content-type')).toBe('application/gzip')
    expect(header(response, 'content-disposition')).toContain(`attachment; filename="${backupFilename}"`)
    archiveBytes = Buffer.from(response.rawPayload)
    expect(archiveBytes.subarray(0, 2).toString('hex')).toBe('1f8b')
    // Compare with the record checksum.
    const sha = createHash('sha256').update(archiveBytes).digest('hex')
    const record = (await listBackups()).find((item) => item.id === backupId)
    expect(sha).toBe(record?.sha256)
    expect(archiveBytes.length).toBe(record?.sizeBytes)
    // Save for the CLI DR test.
    const dir = await createTempDir('kf-cli-archive-')
    const archivePath = join(dir, 'backup.tar.gz')
    await writeFile(archivePath, archiveBytes)
    cachedArchivePath = archivePath
  })

  it('returns 404 for unknown backups and 409 for backups that are not completed', async () => {
    expect((await client.get('/api/backups/00000000-0000-4000-8000-000000000000/download')).statusCode).toBe(404)
    const failedId = '11111111-1111-4111-8111-111111111111'
    await ctx.pool.query(
      `INSERT INTO backup_records (id, kind, status, note, error, completed_at) VALUES ($1, 'manual', 'failed', 'test', '模拟失败', now())`,
      [failedId],
    )
    const restore = await client.post(`/api/backups/${failedId}/restore`, { confirm: 'RESTORE' })
    expect(restore.statusCode).toBe(409)
    expect(errorCode(restore)).toBe('CONFLICT')
    const download = await client.get(`/api/backups/${failedId}/download`)
    expect(download.statusCode).toBe(409)
    const deleted = await client.delete(`/api/backups/${failedId}`)
    expect(deleted.statusCode).toBe(200)
  })
})

describe('in-app restore', () => {
  it('requires the exact confirmation string', async () => {
    for (const payload of [{}, { confirm: 'restore' }, { confirm: true }, { confirm: 'YES' }]) {
      const response = await client.post(`/api/backups/${backupId}/restore`, payload)
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
      expect(errorCode(response)).toBe('VALIDATION_ERROR')
    }
    const missing = await client.post('/api/backups/00000000-0000-4000-8000-000000000000/restore', { confirm: 'RESTORE' })
    expect(missing.statusCode).toBe(404)
  })

  it('restores data+objects, preserves JSON-null settings, creates a pre-restore backup and invalidates sessions', async () => {
    // Changes made AFTER the backup must be reverted by restore:
    // - a new document (doc C), a new folder, external AI consent enabled.
    const extra = await client.upload('/api/documents/upload', [
      { filename: 'after-backup.txt', content: textFixture('Added after the backup: should disappear after restore.') },
    ])
    const extraId = json<{ uploaded: { id: string }[] }>(extra).uploaded[0]?.id ?? ''
    await drain()
    expect((await listDocs()).some((doc) => doc.id === extraId)).toBe(true)
    const folder = await client.post('/api/folders', { name: '备份后创建的目录' })
    expect(folder.statusCode).toBe(200)
    const consent = await client.patch('/api/settings', { externalAiConsent: true })
    expect(consent.statusCode).toBe(200)
    expect(json<{ externalAiConsent: boolean; externalAiConsentAt: string | null }>(consent).externalAiConsent).toBe(true)
    expect(json<{ externalAiConsentAt: string | null }>(consent).externalAiConsentAt).toBeTruthy()

    const response = await client.post(`/api/backups/${backupId}/restore`, { confirm: 'RESTORE' })
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ ok: boolean; restoredFrom: { backupId: string; filename: string; createdAt: string }; preRestoreBackupId: string }>(response)
    expect(body.ok).toBe(true)
    expect(body.restoredFrom).toMatchObject({ backupId, filename: backupFilename })
    expect(body.preRestoreBackupId).toMatch(/^[0-9a-f-]{36}$/)

    // Sessions are invalidated: the old session cookie no longer authenticates.
    expect((await client.get('/api/documents')).statusCode).toBe(401)
    expect((await client.get('/api/backups')).statusCode).toBe(401)

    // Old owner can log in again with the restored credentials.
    const relogin = await client.login()
    expect(relogin.statusCode, relogin.body).toBe(200)

    // Documents added after the backup are gone; the original two are present with chunks.
    const docsAfter = await listDocs()
    expect(docsAfter.map((doc) => doc.id).sort()).toEqual([docs['backup-a.txt'], docs['backup-b.txt']].sort())
    expect(docsAfter.some((doc) => doc.id === extraId)).toBe(false)
    const detail = json<{ processingStatus: string; chunkCount: number }>(await client.get(`/api/documents/${docs['backup-a.txt']}`))
    expect(detail.processingStatus).toBe('ready')
    expect(detail.chunkCount).toBeGreaterThan(0)

    // External consent was disabled and the JSON-null timestamp restored (regression check).
    const settings = json<{ externalAiConsent: boolean; externalAiConsentAt: string | null }>(await client.get('/api/settings'))
    expect(settings.externalAiConsent).toBe(false)
    expect(settings.externalAiConsentAt).toBeNull()
    const rawSetting = await ctx.pool.query<{ value: unknown; t: string }>(
      "SELECT value, jsonb_typeof(value) AS t FROM app_settings WHERE key = 'external_ai_consent_at'",
    )
    expect(rawSetting.rows[0]?.t).toBe('null')
    expect(rawSetting.rows[0]?.value).toBeNull()
    // The folder created after the backup is gone; presets are restored.
    const folders = json<{ items: { name: string }[] }>(await client.get('/api/folders'))
    expect(folders.items.some((item) => item.name === '备份后创建的目录')).toBe(false)
    const collections = json<{ items: unknown[] }>(await client.get('/api/collections'))
    expect(collections.items).toHaveLength(27)

    // Original bytes still stream after restore.
    const file = await client.get(`/api/documents/${docs['backup-a.txt']}/file`)
    expect(file.statusCode).toBe(200)
    expect(file.rawPayload.toString('utf8')).toContain('satellite telemetry')
    // Search works on restored chunks.
    const search = json<{ results: { documentId: string }[] }>(await client.get('/api/search?q=satellite&mode=keyword'))
    expect(search.results.some((item) => item.documentId === docs['backup-a.txt'])).toBe(true)

    // Pre-restore backup exists, is completed and contains the post-backup state.
    const backups = await listBackups()
    const pre = backups.find((item) => item.id === body.preRestoreBackupId)
    expect(pre).toMatchObject({ kind: 'manual', status: 'completed' })
    expect(pre?.note ?? '').toContain('恢复前')
    expect(backups.some((item) => item.id === backupId && item.status === 'completed')).toBe(true)
    expect(backups.length).toBeGreaterThanOrEqual(2)
    // Audit recorded the restore without document content.
    const audit = await client.get('/api/system/audit?limit=100')
    expect(audit.body).toContain('backup.restore')
    expect(audit.body).not.toContain('satellite telemetry')
  })

  it('rejects a corrupted archive without restoring or creating a pre-restore backup', async () => {
    const record = (await listBackups()).find((item) => item.id === backupId)
    expect(record).toBeTruthy()
    const path = resolve(ctx.config.backupsDir, backupFilename)
    const good = await readFile(path)
    // Append garbage: gzip stream becomes invalid.
    await writeFile(path, Buffer.concat([good, Buffer.from('corrupted-tail')]))
    const before = (await listBackups()).length
    const response = await client.post(`/api/backups/${backupId}/restore`, { confirm: 'RESTORE' })
    expect(response.statusCode).toBe(400)
    expect(errorCode(response)).toBe('VALIDATION_ERROR')
    expect(response.body).toContain('备份文件校验失败')
    expect((await listBackups()).length).toBe(before)
    // Data untouched.
    expect((await listDocs()).length).toBe(2)
    // Restore the original archive for later tests.
    await writeFile(path, good)
    const ok = await client.post(`/api/backups/${backupId}/restore`, { confirm: 'RESTORE' })
    expect(ok.statusCode, ok.body).toBe(200)
    // Re-login (sessions invalidated again).
    expect((await client.login()).statusCode).toBe(200)
  })
})

describe('disaster recovery via CLI', () => {
  it('restores a downloaded archive into a fresh database + fresh DATA_DIR', async () => {
    expect(cachedArchivePath).toBeTruthy()
    const freshDir = await createTempDir('kf-cli-fresh-data-')
    const testUrl = testDatabaseUrl()
    // Fresh target: truncate all app tables (keeps schema/extensions).
    await resetTestDatabase(ctx.pool, testUrl, 'true')
    // The in-process app's sessions are now gone.
    expect((await client.get('/api/documents')).statusCode).toBe(401)

    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [resolve(repoRoot(), 'apps/api/src/cli/restore-backup.ts'), cachedArchivePath, '--confirm'],
      {
        cwd: repoRoot(),
        env: {
          ...process.env,
          DATABASE_URL: testUrl,
          DATA_DIR: freshDir,
          APP_ENCRYPTION_KEY: TEST_APP_ENCRYPTION_KEY,
          SESSION_SECRET: TEST_SESSION_SECRET,
          LOCAL_EMBEDDING_ENABLED: 'false',
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
        },
        timeout: 120_000,
      },
    )
    const summaryMatch = stdout.match(/\{[\s\S]*\}/)
    expect(summaryMatch, `CLI stdout: ${stdout}\nstderr: ${stderr}`).toBeTruthy()
    const summary = JSON.parse(summaryMatch?.[0] ?? '{}') as { ok: boolean; restoredFrom: { backupId: string; filename: string }; preRestoreBackupId: string }
    expect(summary.ok).toBe(true)
    expect(summary.restoredFrom.backupId).toBe(backupId)
    expect(summary.restoredFrom.filename).toBe('backup.tar.gz')
    expect(summary.preRestoreBackupId).toMatch(/^[0-9a-f-]{36}$/)

    // DB contents restored on the fresh target.
    const counts = await ctx.pool.query<{ users: number; documents: number; chunks: number; collections: number; objects: number; sessions: number; jobs: number }>(
      `SELECT (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM documents)::int AS documents,
              (SELECT count(*) FROM document_chunks)::int AS chunks, (SELECT count(*) FROM collections)::int AS collections,
              (SELECT count(*) FROM file_objects)::int AS objects, (SELECT count(*) FROM sessions)::int AS sessions,
              (SELECT count(*) FROM processing_jobs)::int AS jobs`,
    )
    expect(counts.rows[0]).toMatchObject({ users: 1, documents: 2, collections: 27, sessions: 0, jobs: 0 })
    expect(counts.rows[0]?.chunks).toBeGreaterThan(0)
    expect(counts.rows[0]?.objects).toBe(2)
    const settings = await ctx.pool.query<{ key: string; t: string }>(
      "SELECT key, jsonb_typeof(value) AS t FROM app_settings WHERE key IN ('external_ai_consent', 'external_ai_consent_at') ORDER BY key",
    )
    expect(settings.rows).toEqual([
      { key: 'external_ai_consent', t: 'boolean' },
      { key: 'external_ai_consent_at', t: 'null' },
    ])
    // Objects were written into the fresh DATA_DIR.
    const objectRows = await ctx.pool.query<{ storage_key: string }>('SELECT storage_key FROM file_objects')
    const freshStorage = new LocalStorageAdapter(freshDir)
    for (const row of objectRows.rows) {
      expect(await freshStorage.exists(row.storage_key), row.storage_key).toBe(true)
    }
    // The pre-restore safety backup was written under the fresh DATA_DIR/backups.
    const backupFiles = await import('node:fs/promises').then((fs) => fs.readdir(join(freshDir, 'backups')))
    expect(backupFiles.some((name) => name.endsWith('.tar.gz'))).toBe(true)

    // The API (same DB pool) can authenticate with restored credentials and serve the restored data.
    const freshClient = new TestClient(app)
    const login = await freshClient.login()
    expect(login.statusCode, login.body).toBe(200)
    const listed = await freshClient.get('/api/documents?pageSize=100')
    expect(json<{ total: number }>(listed).total).toBe(2)
    const file = await freshClient.get(`/api/documents/${docs['backup-b.txt']}/file`)
    expect(file.statusCode).toBe(200)
    expect(file.rawPayload.toString('utf8')).toContain('orbital mechanics')
    // Make the fresh client the shared client for later tests.
    for (const [name, value] of freshClient.cookies) client.cookies.set(name, value)
    client.csrfToken = freshClient.csrfToken
  })

  it('fails closed (non-zero exit) on a tampered archive and requires --confirm', async () => {
    const dir = await createTempDir('kf-cli-bad-')
    const badPath = join(dir, 'bad.tar.gz')
    const archive = await readFile(cachedArchivePath)
    await writeFile(badPath, Buffer.concat([archive, Buffer.from('tampered')]))
    const env = {
      ...process.env,
      DATABASE_URL: testDatabaseUrl(),
      DATA_DIR: dir,
      APP_ENCRYPTION_KEY: TEST_APP_ENCRYPTION_KEY,
      SESSION_SECRET: TEST_SESSION_SECRET,
      LOCAL_EMBEDDING_ENABLED: 'false',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    }
    await expect(
      execFileAsync(process.execPath, [resolve(repoRoot(), 'apps/api/src/cli/restore-backup.ts'), badPath, '--confirm'], { cwd: repoRoot(), env, timeout: 60_000 }),
    ).rejects.toMatchObject({ code: 1 })
    // Without --confirm the CLI refuses before touching anything.
    const noConfirm = await execFileAsync(process.execPath, [resolve(repoRoot(), 'apps/api/src/cli/restore-backup.ts'), cachedArchivePath], { cwd: repoRoot(), env, timeout: 60_000 }).catch((error: unknown) => error as { code?: number; stderr?: string })
    expect((noConfirm as { code?: number }).code).toBe(1)
    expect(String((noConfirm as { stderr?: string }).stderr)).toContain('--confirm')
    // Current restored data is untouched.
    expect(json<{ total: number }>(await client.get('/api/documents?pageSize=100')).total).toBe(2)
  })
})

describe('auto backups, retention and deletion', () => {
  let manualId = ''

  it('config defaults, validation and updates', async () => {
    const initial = json<{ enabled: boolean; intervalHours: number; retentionCount: number; lastAutoBackupAt: string | null }>(await client.get('/api/backups/config'))
    expect(initial).toEqual({ enabled: false, intervalHours: 24, retentionCount: 7, lastAutoBackupAt: null })
    for (const payload of [{ intervalHours: 0 }, { intervalHours: 169 }, { retentionCount: 0 }, { retentionCount: 51 }, { enabled: 'yes' }]) {
      const response = await client.patch('/api/backups/config', payload)
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
    }
    // Manual backup for retention assertions.
    const manual = await client.post('/api/backups', { note: '保留的手动备份' })
    expect(manual.statusCode, manual.body).toBe(200)
    manualId = json<BackupRecord>(manual).id
    const updated = await client.patch('/api/backups/config', { enabled: true, intervalHours: 1, retentionCount: 1 })
    expect(updated.statusCode, updated.body).toBe(200)
    expect(json<{ enabled: boolean; intervalHours: number; retentionCount: number }>(updated)).toMatchObject({ enabled: true, intervalHours: 1, retentionCount: 1 })
  })

  it('auto-schedules a backup through the worker and applies retention (never manual)', async () => {
    const before = await listBackups()
    await drain()
    const afterFirst = await listBackups()
    const autos = afterFirst.filter((item) => item.kind === 'auto')
    expect(autos).toHaveLength(1)
    expect(autos[0]).toMatchObject({ status: 'completed' })
    expect(afterFirst.length).toBe(before.length + 1)
    const config = json<{ lastAutoBackupAt: string | null; enabled: boolean }>(await client.get('/api/backups/config'))
    expect(config.enabled).toBe(true)
    expect(config.lastAutoBackupAt).toBeTruthy()
    const firstAutoId = autos[0]?.id ?? ''
    const firstAutoFile = resolve(ctx.config.backupsDir, autos[0]?.filename ?? '')

    // A second drain within the interval does not create another auto backup.
    await drain()
    expect((await listBackups()).filter((item) => item.kind === 'auto')).toHaveLength(1)

    // Age the auto-backup timestamp so the next interval is due, then drain again.
    await ctx.pool.query(
      `UPDATE app_settings SET value = jsonb_set(value, '{lastAutoBackupAt}', to_jsonb($1::text)) WHERE key = 'backup_config'`,
      ['2020-01-01T00:00:00.000Z'],
    )
    await drain()
    const finalList = await listBackups()
    const finalAutos = finalList.filter((item) => item.kind === 'auto')
    expect(finalAutos).toHaveLength(1) // retentionCount=1 removed the oldest auto backup
    expect(finalAutos[0]?.id).not.toBe(firstAutoId)
    expect(finalList.some((item) => item.id === manualId)).toBe(true) // manual backups are never removed
    // The pruned auto archive file is gone; the kept one exists.
    expect(existsSync(firstAutoFile)).toBe(false)
    expect(existsSync(resolve(ctx.config.backupsDir, finalAutos[0]?.filename ?? ''))).toBe(true)
    // Audit has an automatic backup.create entry without content.
    const audit = await client.get('/api/system/logs?limit=100')
    expect(audit.body).toContain('backup.created')
    expect(audit.body).not.toContain('orbital mechanics')

    // Delete a backup record + file.
    const target = finalList.find((item) => item.id === manualId)
    expect(target).toBeTruthy()
    const del = await client.delete(`/api/backups/${manualId}`)
    expect(del.statusCode, del.body).toBe(200)
    expect((await listBackups()).some((item) => item.id === manualId)).toBe(false)
    expect(existsSync(resolve(ctx.config.backupsDir, target?.filename ?? ''))).toBe(false)
    // Disabling auto backups stops scheduling.
    const disabled = await client.patch('/api/backups/config', { enabled: false })
    expect(json<{ enabled: boolean }>(disabled).enabled).toBe(false)
  })
})

describe('backup config concurrency (regression)', () => {
  async function setLastAuto(iso: string): Promise<void> {
    await ctx.pool.query(
      `UPDATE app_settings SET value = jsonb_set(value, '{lastAutoBackupAt}', to_jsonb($1::text)) WHERE key = 'backup_config'`,
      [iso],
    )
  }

  it('worker mark-only update cannot clobber a concurrent config PATCH (field-wise merge)', async () => {
    // Reproduce the race window: the worker holds a config snapshot read before the user
    // PATCHes; then it records its lastAutoBackupAt timestamp. Only that field may change.
    const enabled = await client.patch('/api/backups/config', { enabled: true, intervalHours: 2, retentionCount: 3 })
    expect(enabled.statusCode, enabled.body).toBe(200)
    const staleSnapshot = await getBackupConfig(ctx.pool)
    expect(staleSnapshot).toMatchObject({ enabled: true, intervalHours: 2, retentionCount: 3 })
    const userPatch = await client.patch('/api/backups/config', { enabled: false, intervalHours: 7, retentionCount: 5 })
    expect(userPatch.statusCode, userPatch.body).toBe(200)
    expect(json<{ enabled: boolean; intervalHours: number; retentionCount: number }>(userPatch)).toMatchObject({ enabled: false, intervalHours: 7, retentionCount: 5 })
    const stamp = new Date().toISOString()
    // This is exactly what runBackupJob does now: merge only lastAutoBackupAt.
    const afterWorker = await patchBackupConfig(ctx.pool, { lastAutoBackupAt: stamp })
    // A stale full write (`{...staleSnapshot, lastAutoBackupAt}`) would have restored enabled=true / 2 / 3.
    expect(staleSnapshot.enabled).toBe(true)
    expect(afterWorker).toMatchObject({ enabled: false, intervalHours: 7, retentionCount: 5, lastAutoBackupAt: stamp })
    const viaApi = json<{ enabled: boolean; intervalHours: number; retentionCount: number; lastAutoBackupAt: string | null }>(await client.get('/api/backups/config'))
    expect(viaApi).toMatchObject({ enabled: false, intervalHours: 7, retentionCount: 5, lastAutoBackupAt: stamp })
    // And a later API PATCH (enabled back on) preserves the worker's timestamp.
    const reenabled = await client.patch('/api/backups/config', { enabled: true })
    expect(json<{ enabled: boolean; intervalHours: number; retentionCount: number; lastAutoBackupAt: string | null }>(reenabled)).toMatchObject({
      enabled: true,
      intervalHours: 7,
      retentionCount: 5,
      lastAutoBackupAt: stamp,
    })
    await client.patch('/api/backups/config', { enabled: false })
  })

  it('honours enabled=false for an auto backup job queued but not yet started (E2E race)', async () => {
    await setLastAuto('2020-01-01T00:00:00.000Z')
    const enabled = await client.patch('/api/backups/config', { enabled: true, intervalHours: 1, retentionCount: 3 })
    expect(enabled.statusCode, enabled.body).toBe(200)
    // Enabling with a due timestamp queues an immediate auto backup job.
    expect(await ctx.worker.maybeScheduleAutoBackup()).toBe(true)
    const autoBefore = (await listBackups()).filter((item) => item.kind === 'auto').length
    // The user disables auto backups before the worker picks the job up.
    const disabled = await client.patch('/api/backups/config', { enabled: false })
    expect(disabled.statusCode, disabled.body).toBe(200)
    expect(json<{ enabled: boolean }>(disabled).enabled).toBe(false)
    // Worker processes the already-queued job: it must skip creating a backup and must not
    // bump lastAutoBackupAt or re-enable anything.
    expect(await ctx.worker.runOnce()).toBe(true)
    const config = json<{ enabled: boolean; lastAutoBackupAt: string | null }>(await client.get('/api/backups/config'))
    expect(config.enabled).toBe(false)
    expect(config.lastAutoBackupAt).toBe('2020-01-01T00:00:00.000Z')
    expect((await listBackups()).filter((item) => item.kind === 'auto').length).toBe(autoBefore)
    const jobs = json<{ items: { type: string; status: string; error: string | null }[] }>(await client.get('/api/jobs?type=backup'))
    expect(jobs.items[0]).toMatchObject({ type: 'backup', status: 'succeeded' })
    // Audit recorded the disable after the enable.
    const audit = json<{ items: { action: string; metadata: { enabled?: boolean } }[] }>(await client.get('/api/system/audit?limit=20'))
    const configUpdates = audit.items.filter((item) => item.action === 'backup.config_update')
    expect(configUpdates[0]?.metadata.enabled).toBe(false)
  })

  it('preserves a PATCH issued while an auto backup job is running', async () => {
    await setLastAuto('2020-01-01T00:00:00.000Z')
    const enabled = await client.patch('/api/backups/config', { enabled: true, intervalHours: 2, retentionCount: 3 })
    expect(enabled.statusCode, enabled.body).toBe(200)
    expect(await ctx.worker.maybeScheduleAutoBackup()).toBe(true)
    // Start the auto backup job and race the user's disable + setting change against it.
    const runPromise = ctx.worker.runOnce()
    const patchResponse = await client.patch('/api/backups/config', { enabled: false, intervalHours: 9, retentionCount: 6 })
    expect(patchResponse.statusCode, patchResponse.body).toBe(200)
    expect(await runPromise).toBe(true)
    // Whatever interleaving happened, the user's fields win and are not overwritten by the job.
    const config = json<{ enabled: boolean; intervalHours: number; retentionCount: number; lastAutoBackupAt: string | null }>(await client.get('/api/backups/config'))
    expect(config).toMatchObject({ enabled: false, intervalHours: 9, retentionCount: 6 })
    // If the job actually ran the backup (it usually does), the record is complete; if it
    // observed enabled=false inside the lock it skipped cleanly. Neither outcome may fail the job.
    const jobs = json<{ items: { type: string; status: string; error: string | null }[] }>(await client.get('/api/jobs?type=backup'))
    expect(jobs.items[0]?.status).toBe('succeeded')
    const autos = (await listBackups()).filter((item) => item.kind === 'auto')
    expect(autos.every((item) => item.status === 'completed')).toBe(true)
    await client.patch('/api/backups/config', { enabled: false })
  })
})
