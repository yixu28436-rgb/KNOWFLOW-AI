/**
 * AI model configuration service.
 *
 * - API keys are encrypted at rest with AES-256-GCM (APP_ENCRYPTION_KEY) and
 *   are never returned or logged; the API only exposes hasApiKey/keyUnusable.
 * - Exactly one default per role; disabling/deleting the default promotes a
 *   replacement, and setting a default is transactional under a role lock.
 * - External providers are gated by the externalAiConsent app setting; the
 *   runtime enforces that before every call (this service only resolves rows).
 */
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_OLLAMA_BASE_URL,
  LOCAL_EMBEDDING_MODEL,
  type ModelConfig,
  type ModelProvider,
  type ModelRole,
  type modelCreateSchema,
  type modelPatchSchema,
} from '@knowflow/shared'
import { queryOne, withTransaction } from '@knowflow/database'
import type { DbPool, Queryable } from '@knowflow/database'
import type { AppConfig } from '../config.ts'
import { AppError, conflict, notFound, validationError } from '../errors.ts'
import { decryptApiKey, encryptApiKey } from '../security/crypto.ts'
import type { ActiveModel, ModelTestOutput } from '../ai/types.ts'

type ModelCreateInput = z.infer<typeof modelCreateSchema>
type ModelPatchInput = z.infer<typeof modelPatchSchema>

export type ModelRow = {
  id: string
  role: ModelRole
  provider: ModelProvider
  label: string
  base_url: string | null
  model: string
  api_key_ciphertext: string | null
  key_version: number
  params: Record<string, unknown> | null
  is_external: boolean
  enabled: boolean
  is_default: boolean
  is_builtin: boolean
  created_at: Date | string
  updated_at: Date | string
}

const MODEL_COLUMNS =
  'id, role, provider, label, base_url, model, api_key_ciphertext, key_version, params, is_external, enabled, is_default, is_builtin, created_at, updated_at'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function toModelConfig(row: ModelRow, config: AppConfig): ModelConfig {
  let hasApiKey = false
  let keyUnusable = false
  if (row.api_key_ciphertext) {
    const decrypted = decryptApiKey(row.api_key_ciphertext, config.appEncryptionKey)
    if (decrypted.ok) hasApiKey = true
    else keyUnusable = true
  }
  return {
    id: row.id,
    role: row.role,
    provider: row.provider,
    label: row.label,
    baseUrl: row.base_url,
    model: row.model,
    isExternal: row.is_external,
    hasApiKey,
    isDefault: row.is_default,
    enabled: row.enabled,
    params: isRecord(row.params) ? row.params : {},
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    isBuiltin: row.is_builtin,
    keyUnusable,
  }
}

export async function listModels(pool: Queryable, config: AppConfig): Promise<ModelConfig[]> {
  const result = await pool.query<ModelRow>(
    `SELECT ${MODEL_COLUMNS} FROM model_configs ORDER BY is_default DESC, role ASC, created_at ASC`,
  )
  return result.rows.map((row) => toModelConfig(row, config))
}

export async function getModelRow(db: Queryable, id: string): Promise<ModelRow | null> {
  const result = await db.query<ModelRow>(`SELECT ${MODEL_COLUMNS} FROM model_configs WHERE id = $1`, [id])
  return result.rows[0] ?? null
}

/**
 * Build an ActiveModel (decrypted key) from a row. Throws MODEL_KEY_UNUSABLE
 * when ciphertext exists but cannot be decrypted with the current master key
 * (e.g. after restoring a backup made with another APP_ENCRYPTION_KEY).
 */
export function activeModelFromRow(row: ModelRow, config: AppConfig): ActiveModel {
  let apiKey: string | null = null
  if (row.api_key_ciphertext) {
    const decrypted = decryptApiKey(row.api_key_ciphertext, config.appEncryptionKey)
    if (!decrypted.ok) throw new AppError('MODEL_KEY_UNUSABLE')
    apiKey = decrypted.value
  }
  return {
    id: row.id,
    role: row.role,
    provider: row.provider,
    label: row.label,
    baseUrl: row.base_url,
    model: row.model,
    isExternal: row.is_external,
    isBuiltin: row.is_builtin,
    params: isRecord(row.params) ? row.params : {},
    apiKey,
  }
}

/** Whether an enabled default model exists for each role (decryption not needed). */
export async function getConfiguredRoles(db: Queryable): Promise<{ chat: boolean; embedding: boolean }> {
  const result = await db.query<{ role: string }>(
    "SELECT DISTINCT role FROM model_configs WHERE is_default AND enabled AND role IN ('chat', 'embedding')",
  )
  let chat = false
  let embedding = false
  for (const row of result.rows) {
    if (row.role === 'chat') chat = true
    if (row.role === 'embedding') embedding = true
  }
  return { chat, embedding }
}

/** The active default model for a role (enabled default), or null. */
export async function getActiveModel(db: Queryable, config: AppConfig, role: ModelRole): Promise<ActiveModel | null> {
  const row = await queryOne<ModelRow>(
    db,
    `SELECT ${MODEL_COLUMNS} FROM model_configs WHERE role = $1 AND is_default AND enabled ORDER BY created_at LIMIT 1`,
    [role],
  )
  if (!row) return null
  return activeModelFromRow(row, config)
}

export async function loadActiveModelById(db: Queryable, config: AppConfig, id: string): Promise<ActiveModel> {
  const row = await getModelRow(db, id)
  if (!row) throw notFound('模型配置不存在')
  return activeModelFromRow(row, config)
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validateUrl(value: string): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw validationError('baseUrl 不是合法的 URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw validationError('baseUrl 只支持 http/https')
  }
  if (parsed.username || parsed.password) {
    throw validationError('baseUrl 不能包含用户名或密码')
  }
  if (parsed.search || parsed.hash) {
    throw validationError('baseUrl 不能包含查询参数或片段')
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  // Block link-local / cloud metadata endpoints (SSRF hardening). Private LAN
  // addresses stay allowed so local model servers work.
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host === '::ffff:169.254.169.254'
  ) {
    throw validationError('baseUrl 不允许使用链路本地地址或云元数据地址')
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

function normalizeBaseUrl(provider: ModelProvider, value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (provider === 'local') {
    if (trimmed) validateUrl(trimmed) // validate shape, then discard
    return null
  }
  if (provider === 'deepseek') {
    return trimmed ? validateUrl(trimmed) : DEFAULT_DEEPSEEK_BASE_URL
  }
  if (provider === 'ollama') {
    return trimmed ? validateUrl(trimmed) : DEFAULT_OLLAMA_BASE_URL
  }
  // openai-compatible needs an explicit base URL
  if (!trimmed) throw validationError('OpenAI 兼容服务需要填写 baseUrl')
  return validateUrl(trimmed)
}

function providerNeedsKey(provider: ModelProvider, isExternal: boolean): boolean {
  return isExternal && (provider === 'deepseek' || provider === 'openai-compatible')
}

function validateRoleProvider(role: ModelRole, provider: ModelProvider): void {
  if (provider === 'deepseek' && role !== 'chat') {
    throw validationError('DeepSeek 仅支持对话模型；Embedding 请选择 OpenAI 兼容、Ollama 或本地内置模型')
  }
  if (provider === 'local' && role !== 'embedding') {
    throw validationError('本地内置模型仅支持 Embedding 角色')
  }
}

function validateModelId(provider: ModelProvider, role: ModelRole, model: string): void {
  if (provider === 'local' && (role !== 'embedding' || model !== LOCAL_EMBEDDING_MODEL.model)) {
    throw validationError(`本地内置 Embedding 模型目前仅支持 ${LOCAL_EMBEDDING_MODEL.model}`)
  }
}

function resolveCreateExternal(provider: ModelProvider, requested: boolean | undefined): boolean {
  if (provider === 'deepseek') {
    if (requested === false) throw validationError('DeepSeek 为外部服务，isExternal 不能设为 false')
    return true
  }
  if (provider === 'local') {
    if (requested === true) throw validationError('本地内置模型 isExternal 不能设为 true')
    return false
  }
  if (provider === 'ollama') return requested ?? false
  return requested ?? true
}

function roleLockSql(): string {
  return "SELECT pg_advisory_xact_lock(hashtext('knowflow:model:' || $1))"
}

// ---------------------------------------------------------------------------
// Create / update / delete
// ---------------------------------------------------------------------------

export async function createModel(pool: DbPool, config: AppConfig, input: ModelCreateInput): Promise<ModelConfig> {
  validateRoleProvider(input.role, input.provider)
  validateModelId(input.provider, input.role, input.model)
  const isExternal = resolveCreateExternal(input.provider, input.isExternal)
  const baseUrl = normalizeBaseUrl(input.provider, input.baseUrl)
  const enabled = input.enabled ?? true
  if (input.isDefault === true && !enabled) throw validationError('默认模型必须处于启用状态')
  const plainKey = input.provider === 'local' ? null : (input.apiKey ?? '').trim() || null
  if (providerNeedsKey(input.provider, isExternal) && !plainKey) {
    throw validationError('外部模型需要填写 API Key')
  }
  const params = input.params ?? {}
  const encrypted = plainKey ? encryptApiKey(plainKey, config.appEncryptionKey) : null

  return withTransaction(pool, async (client) => {
    await client.query(roleLockSql(), [input.role])
    const defaults = await client.query<{ id: string }>(
      'SELECT id FROM model_configs WHERE role = $1 AND is_default FOR UPDATE',
      [input.role],
    )
    let makeDefault = input.isDefault === true
    if (!makeDefault && (defaults.rowCount ?? 0) === 0 && enabled) makeDefault = true
    if (makeDefault) {
      await client.query('UPDATE model_configs SET is_default = false WHERE role = $1 AND is_default', [input.role])
    }
    const id = randomUUID()
    const inserted = await client.query<ModelRow>(
      `INSERT INTO model_configs (id, role, provider, label, base_url, model, api_key_ciphertext, key_version, params, is_external, enabled, is_default, is_builtin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, false)
       RETURNING ${MODEL_COLUMNS}`,
      [
        id,
        input.role,
        input.provider,
        input.label,
        baseUrl,
        input.model,
        encrypted?.ciphertext ?? null,
        encrypted?.keyVersion ?? 1,
        JSON.stringify(params),
        isExternal,
        enabled,
        makeDefault,
      ],
    )
    const row = inserted.rows[0]
    if (!row) throw new Error('模型创建失败')
    return toModelConfig(row, config)
  })
}

async function findOtherEnabled(client: Queryable, role: ModelRole, excludeId: string): Promise<string | null> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM model_configs WHERE role = $1 AND enabled AND id <> $2 ORDER BY created_at ASC, id ASC LIMIT 1 FOR UPDATE`,
    [role, excludeId],
  )
  return result.rows[0]?.id ?? null
}

export async function updateModel(
  pool: DbPool,
  config: AppConfig,
  id: string,
  input: ModelPatchInput,
): Promise<ModelConfig> {
  return withTransaction(pool, async (client) => {
    const existing = await client.query<ModelRow>(`SELECT ${MODEL_COLUMNS} FROM model_configs WHERE id = $1 FOR UPDATE`, [id])
    const row = existing.rows[0]
    if (!row) throw notFound('模型配置不存在')
    await client.query(roleLockSql(), [row.role])

    const provider = row.provider
    const role = row.role
    const label = input.label ?? row.label
    const model = input.model ?? row.model
    validateModelId(provider, role, model)
    if (provider === 'local' && input.model !== undefined && input.model !== row.model) {
      throw validationError(`本地内置 Embedding 模型固定为 ${LOCAL_EMBEDDING_MODEL.model}`)
    }

    let isExternal = row.is_external
    if (provider === 'deepseek') {
      if (input.isExternal === false) throw validationError('DeepSeek 为外部服务，isExternal 不能设为 false')
      isExternal = true
    } else if (provider === 'local') {
      if (input.isExternal === true) throw validationError('本地内置模型 isExternal 不能设为 true')
      isExternal = false
    } else if (input.isExternal !== undefined) {
      isExternal = input.isExternal
    }

    const baseUrl = normalizeBaseUrl(provider, input.baseUrl !== undefined ? input.baseUrl : row.base_url)

    let keyCiphertext = row.api_key_ciphertext
    let keyVersion = row.key_version
    if (provider === 'local') {
      keyCiphertext = null
    } else if (input.apiKey === null || input.apiKey === '') {
      keyCiphertext = null
    } else if (typeof input.apiKey === 'string') {
      const trimmed = input.apiKey.trim()
      if (trimmed) {
        const encrypted = encryptApiKey(trimmed, config.appEncryptionKey)
        keyCiphertext = encrypted.ciphertext
        keyVersion = encrypted.keyVersion
      } else {
        keyCiphertext = null
      }
    }
    if (providerNeedsKey(provider, isExternal) && !keyCiphertext) {
      throw validationError('外部模型必须保留 API Key；如需更换请填写新的 API Key')
    }

    const params = input.params ?? (isRecord(row.params) ? row.params : {})
    const enabledAfter = input.enabled ?? row.enabled

    let newIsDefault = row.is_default
    let promoteOtherId: string | null = null
    if (input.isDefault === true) {
      if (!enabledAfter) throw validationError('默认模型必须处于启用状态')
      newIsDefault = true
    } else if (input.isDefault === false) {
      if (row.is_default) {
        const other = await findOtherEnabled(client, role, id)
        newIsDefault = false
        if (other) promoteOtherId = other
        else if (enabledAfter) throw conflict('该角色至少需要一个默认的启用模型，请先添加或启用其他模型')
      } else {
        newIsDefault = false
      }
    } else if (!enabledAfter && row.is_default) {
      newIsDefault = false
      promoteOtherId = await findOtherEnabled(client, role, id)
    } else if (enabledAfter && !row.is_default) {
      const currentDefault = await client.query<{ id: string }>(
        'SELECT id FROM model_configs WHERE role = $1 AND is_default AND id <> $2',
        [role, id],
      )
      if ((currentDefault.rowCount ?? 0) === 0) newIsDefault = true
    }

    // Keep the partial unique index satisfied while switching defaults.
    if (newIsDefault && !row.is_default) {
      await client.query('UPDATE model_configs SET is_default = false WHERE role = $1 AND is_default AND id <> $2', [role, id])
    }
    if (!newIsDefault && row.is_default) {
      await client.query('UPDATE model_configs SET is_default = false WHERE id = $1', [id])
    }
    const updated = await client.query<ModelRow>(
      `UPDATE model_configs
       SET label = $2, base_url = $3, model = $4, api_key_ciphertext = $5, key_version = $6,
           params = $7::jsonb, is_external = $8, enabled = $9, is_default = $10
       WHERE id = $1 RETURNING ${MODEL_COLUMNS}`,
      [
        id,
        label,
        baseUrl,
        model,
        keyCiphertext,
        keyVersion,
        JSON.stringify(params),
        isExternal,
        enabledAfter,
        newIsDefault,
      ],
    )
    if (promoteOtherId) {
      await client.query('UPDATE model_configs SET is_default = true WHERE id = $1', [promoteOtherId])
    }
    const out = updated.rows[0]
    if (!out) throw notFound('模型配置不存在')
    return toModelConfig(out, config)
  })
}

export async function deleteModel(pool: DbPool, id: string): Promise<{ deleted: ModelRow; promotedId: string | null }> {
  return withTransaction(pool, async (client) => {
    const existing = await client.query<ModelRow>(`SELECT ${MODEL_COLUMNS} FROM model_configs WHERE id = $1 FOR UPDATE`, [id])
    const row = existing.rows[0]
    if (!row) throw notFound('模型配置不存在')
    await client.query(roleLockSql(), [row.role])
    let promotedId: string | null = null
    if (row.is_default) {
      promotedId = await findOtherEnabled(client, row.role, id)
    }
    await client.query('DELETE FROM model_configs WHERE id = $1', [id])
    if (promotedId) {
      await client.query('UPDATE model_configs SET is_default = true WHERE id = $1', [promotedId])
    }
    return { deleted: row, promotedId }
  })
}

// ---------------------------------------------------------------------------
// Model test
// ---------------------------------------------------------------------------

export type TestModelOutcome = ModelTestOutput & { external: boolean; provider: ModelProvider; model: string }

/**
 * Test a configured model. Consent is enforced here for external models;
 * provider failures are returned as `{ok:false}` with a sanitized message.
 * Key decryption problems throw MODEL_KEY_UNUSABLE (clear user action needed).
 */
export async function testModelById(
  pool: Queryable,
  config: AppConfig,
  id: string,
  ai: { testModel: (model: ActiveModel) => Promise<ModelTestOutput> },
  getConsent: () => Promise<boolean>,
  runtimeLog?: { warn: (event: string, fields?: Record<string, string | number | boolean | null | undefined>) => void },
): Promise<TestModelOutcome> {
  const row = await getModelRow(pool, id)
  if (!row) throw notFound('模型配置不存在')
  const active = activeModelFromRow(row, config)
  if (active.isExternal && !(await getConsent())) {
    throw new AppError('EXTERNAL_AI_CONSENT_REQUIRED')
  }
  const started = Date.now()
  try {
    const result = await ai.testModel(active)
    return { ...result, external: active.isExternal, provider: active.provider, model: active.model }
  } catch (error) {
    if (error instanceof AppError) throw error
    runtimeLog?.warn('model.test_failed', { modelId: id, provider: active.provider, latencyMs: Date.now() - started })
    return {
      ok: false,
      message: error instanceof Error ? error.message.slice(0, 300) : '模型测试失败',
      latencyMs: Date.now() - started,
      external: active.isExternal,
      provider: active.provider,
      model: active.model,
    }
  }
}
