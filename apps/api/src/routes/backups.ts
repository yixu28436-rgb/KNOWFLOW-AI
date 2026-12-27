/**
 * Backup routes: list/create/download/restore/delete, auto-backup config.
 * Manual backups complete synchronously; records are returned at top level.
 * Restore invalidates all sessions (the response is still sent, then the
 * client must log in again).
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import {
  backupConfigPatchSchema,
  backupCreateSchema,
  backupRestoreSchema,
} from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { conflict, notFound } from '../errors.ts'
import { parseBody, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  createManualBackup,
  deleteBackupRecord,
  getBackupConfig,
  getBackupRecord,
  listBackups,
  resolveBackupPath,
  restoreBackupRecord,
} from '../services/backup.ts'
import { patchBackupConfig } from '../services/settings.ts'

export function registerBackupRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { config, pool, storage, runtimeLog } = ctx
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null
  const backupCtx = { config, pool, storage, runtimeLog }

  app.get('/api/backups', async () => ({ items: await listBackups(pool) }))

  app.get('/api/backups/config', async () => getBackupConfig(pool))

  app.patch('/api/backups/config', async (request) => {
    const body = parseBody(backupConfigPatchSchema, request.body)
    // Field-wise merge (never a full read-modify-write) so concurrent worker
    // updates of lastAutoBackupAt are not clobbered and vice versa.
    const updated = await patchBackupConfig(pool, body)
    await writeAudit(
      pool,
      { userId: userId(request), action: 'backup.config_update', entityType: 'backup_config', entityId: 'backup', metadata: { fields: Object.keys(body), enabled: updated.enabled, intervalHours: updated.intervalHours, retentionCount: updated.retentionCount } },
      runtimeLog,
    )
    return updated
  })

  app.post('/api/backups', async (request) => {
    const body = parseBody(backupCreateSchema, request.body ?? {})
    const record = await createManualBackup(backupCtx, body.note)
    await writeAudit(
      pool,
      { userId: userId(request), action: 'backup.create', entityType: 'backup', entityId: record.id, metadata: { kind: record.kind, status: record.status, sizeBytes: record.sizeBytes, error: record.error } },
      runtimeLog,
    )
    return record
  })

  app.get('/api/backups/:id/download', async (request, reply) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '备份 ID')
    const record = await getBackupRecord(pool, id)
    if (!record) throw notFound('备份记录不存在')
    if (record.status !== 'completed' || !record.filename) throw conflict('备份尚未完成或已失败，无法下载')
    const filePath = resolveBackupPath(config, record.filename)
    let info
    try {
      info = await stat(filePath)
    } catch {
      throw notFound('备份文件不存在')
    }
    reply
      .header('Content-Type', 'application/gzip')
      .header('Content-Disposition', `attachment; filename="${record.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`)
      .header('Content-Length', String(info.size))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
    await writeAudit(pool, { userId: userId(request), action: 'backup.download', entityType: 'backup', entityId: id, metadata: { sizeBytes: info.size } }, runtimeLog)
    return reply.send(createReadStream(filePath))
  })

  app.post('/api/backups/:id/restore', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '备份 ID')
    parseBody(backupRestoreSchema, request.body ?? {})
    const result = await restoreBackupRecord(
      {
        ...backupCtx,
        pauseWorker: ctx.pauseWorker,
        resumeWorker: ctx.resumeWorker,
      },
      id,
    )
    runtimeLog.info('backup.restore_completed', { backupId: id, preRestoreBackupId: result.preRestoreBackupId })
    return result
  })

  app.delete('/api/backups/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '备份 ID')
    await deleteBackupRecord(backupCtx, id)
    await writeAudit(pool, { userId: userId(request), action: 'backup.delete', entityType: 'backup', entityId: id }, runtimeLog)
    return { ok: true }
  })
}
