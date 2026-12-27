/**
 * App settings: external AI consent and backup configuration (non-secret
 * values in app_settings). Secrets live only as ciphertext in model_configs.
 */
import { DEFAULT_BACKUP_CONFIG } from '@knowflow/shared'
import type { BackupConfig, SettingsResponse } from '@knowflow/shared'
import { queryOne } from '@knowflow/database'
import type { Queryable } from '@knowflow/database'
import type { AppConfig } from '../config.ts'

export type ConsentState = {
  externalAiConsent: boolean
  externalAiConsentAt: string | null
}

export async function getConsentState(db: Queryable): Promise<ConsentState> {
  const rows = await db.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM app_settings WHERE key IN ('external_ai_consent', 'external_ai_consent_at')`,
  )
  let consent = false
  let at: string | null = null
  for (const row of rows.rows) {
    if (row.key === 'external_ai_consent') consent = row.value === true
    if (row.key === 'external_ai_consent_at' && typeof row.value === 'string') at = row.value
  }
  return { externalAiConsent: consent, externalAiConsentAt: consent ? at : null }
}

export async function getExternalAiConsent(db: Queryable): Promise<boolean> {
  const row = await queryOne<{ value: unknown }>(db, `SELECT value FROM app_settings WHERE key = 'external_ai_consent'`)
  return row?.value === true
}

export async function setExternalAiConsent(db: Queryable, enabled: boolean): Promise<ConsentState> {
  const at = enabled ? new Date().toISOString() : null
  await db.query(
    `INSERT INTO app_settings (key, value) VALUES ('external_ai_consent', $1::jsonb), ('external_ai_consent_at', $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(enabled), JSON.stringify(at)],
  )
  return { externalAiConsent: enabled, externalAiConsentAt: at }
}

function sanitizeBackupConfig(value: unknown): BackupConfig {
  const raw = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const enabled = raw.enabled === true
  const intervalHours =
    typeof raw.intervalHours === 'number' && Number.isInteger(raw.intervalHours) && raw.intervalHours >= 1 && raw.intervalHours <= 168
      ? raw.intervalHours
      : DEFAULT_BACKUP_CONFIG.intervalHours
  const retentionCount =
    typeof raw.retentionCount === 'number' && Number.isInteger(raw.retentionCount) && raw.retentionCount >= 1 && raw.retentionCount <= 50
      ? raw.retentionCount
      : DEFAULT_BACKUP_CONFIG.retentionCount
  const lastAutoBackupAt = typeof raw.lastAutoBackupAt === 'string' && !Number.isNaN(Date.parse(raw.lastAutoBackupAt)) ? raw.lastAutoBackupAt : null
  return { enabled, intervalHours, retentionCount, lastAutoBackupAt }
}

export async function getBackupConfig(db: Queryable): Promise<BackupConfig> {
  const row = await queryOne<{ value: unknown }>(db, `SELECT value FROM app_settings WHERE key = 'backup_config'`)
  return sanitizeBackupConfig(row?.value)
}

/**
 * Field-wise, atomic update of the backup config. Only the provided keys are
 * merged (`value || patch`), so a worker writing `lastAutoBackupAt` can never
 * clobber a concurrent user PATCH of `enabled`/`intervalHours`/`retentionCount`
 * (and vice versa). This replaces full read-modify-write writes.
 */
export async function patchBackupConfig(db: Queryable, patch: Partial<BackupConfig>): Promise<BackupConfig> {
  const patchObject: Record<string, unknown> = {}
  if (patch.enabled !== undefined) patchObject.enabled = patch.enabled
  if (patch.intervalHours !== undefined) patchObject.intervalHours = patch.intervalHours
  if (patch.retentionCount !== undefined) patchObject.retentionCount = patch.retentionCount
  if (patch.lastAutoBackupAt !== undefined) patchObject.lastAutoBackupAt = patch.lastAutoBackupAt
  // Ensure the row exists with defaults first; then merge only the changed keys.
  await db.query(
    `INSERT INTO app_settings (key, value) VALUES ('backup_config', $1::jsonb)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify(DEFAULT_BACKUP_CONFIG)],
  )
  if (Object.keys(patchObject).length > 0) {
    await db.query(
      `UPDATE app_settings SET value = value || $1::jsonb, updated_at = now() WHERE key = 'backup_config'`,
      [JSON.stringify(patchObject)],
    )
  }
  return getBackupConfig(db)
}

export async function getSettingsResponse(db: Queryable, config: AppConfig): Promise<SettingsResponse> {
  const consent = await getConsentState(db)
  return {
    externalAiConsent: consent.externalAiConsent,
    externalAiConsentAt: consent.externalAiConsentAt,
    maxUploadMb: config.maxUploadMb,
    maxBatchFiles: config.maxBatchFiles,
    storageDriver: config.storageDriver,
    dataDir: config.dataDir,
  }
}
