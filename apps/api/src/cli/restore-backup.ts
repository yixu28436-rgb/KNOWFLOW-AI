/**
 * Disaster-recovery restore CLI: restore a downloaded backup archive into a
 * fresh (or current) database/instance without a running API/session.
 *
 * Usage:
 *   node apps/api/src/cli/restore-backup.ts <archive.tar.gz> --confirm
 *
 * Environment (same as the API; repo-root .env is loaded when present and
 * explicit environment variables win):
 *   DATABASE_URL, DATA_DIR, APP_ENCRYPTION_KEY, SESSION_SECRET,
 *   STORAGE_DRIVER / S3_* (when using S3), APP_TIMEZONE (optional).
 *
 * Steps: run pending migrations on the target DB -> validate archive (manifest,
 * schema parity, object checksums) -> create a pre-restore backup of the
 * current target state in DATA_DIR/backups -> write objects -> replace DB rows
 * atomically. Sessions and jobs are cleared. The encryption master key is not
 * in the backup: restoring with a different APP_ENCRYPTION_KEY leaves API keys
 * unusable (re-enter them in the UI) without breaking the restore.
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { runMigrations } from '@knowflow/database'
import { loadConfig } from '../config.ts'
import { ensureDataLayout } from '../paths.ts'
import { RuntimeLog } from '../logger.ts'
import { createStorageAdapter } from '@knowflow/storage'
import { createPool } from '@knowflow/database'
import { restoreBackupArchive } from '../services/backup.ts'

const USAGE = `用法: node apps/api/src/cli/restore-backup.ts <备份归档.tar.gz> --confirm

从备份归档恢复 KnowFlow AI 数据（可用于数据库/数据卷丢失后的灾难恢复）。
  --confirm   必须显式提供，确认将覆盖目标数据库与对象存储中的现有数据
环境变量：DATABASE_URL（目标数据库）、DATA_DIR、APP_ENCRYPTION_KEY、SESSION_SECRET 等（与 API 相同）
`

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h') || args.length === 0) {
    console.log(USAGE)
    process.exitCode = args.length === 0 ? 1 : 0
    return
  }
  const confirm = args.includes('--confirm')
  const positional = args.filter((arg) => !arg.startsWith('--'))
  const archiveArg = positional[0]
  if (!archiveArg) {
    console.error('缺少备份归档路径\n')
    console.error(USAGE)
    process.exitCode = 1
    return
  }
  if (!confirm) {
    console.error('拒绝执行：必须显式传入 --confirm（恢复会覆盖目标数据库和对象存储中的现有数据）')
    process.exitCode = 1
    return
  }
  const archivePath = resolve(process.cwd(), archiveArg)
  if (!existsSync(archivePath)) {
    console.error(`备份归档不存在: ${archivePath}`)
    process.exitCode = 1
    return
  }

  const config = loadConfig()
  await ensureDataLayout(config)
  const runtimeLog = new RuntimeLog()
  // Make sure the target database has the current schema (works on a truly fresh DB).
  const migrated = await runMigrations(config.databaseUrl)
  if (migrated.applied.length > 0) console.error(`[restore] 目标数据库已应用 ${migrated.applied.length} 个迁移`)
  const pool = createPool(config.databaseUrl, { timezone: config.timezone, applicationName: 'knowflow-restore' })
  const storage = await createStorageAdapter(
    config.storageDriver === 's3'
      ? { driver: 's3', s3: config.s3! }
      : { driver: 'local', dataDir: config.dataDir },
  )
  try {
    const result = await restoreBackupArchive({ config, pool, storage, runtimeLog }, archivePath)
    console.log(JSON.stringify(result, null, 2))
    console.error(`[restore] 恢复完成：${result.restoredFrom.filename}（恢复前备份 ${result.preRestoreBackupId}）`)
  } finally {
    await pool.end()
  }
}

const invokedPath = process.argv[1]
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  main().catch((error: unknown) => {
    console.error(`[restore] 失败: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
