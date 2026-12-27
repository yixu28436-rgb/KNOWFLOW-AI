/**
 * AI model configuration and app settings routes.
 * API keys are write-only: responses expose only hasApiKey / keyUnusable.
 */
import type { FastifyInstance } from 'fastify'
import {
  modelCreateSchema,
  modelPatchSchema,
  settingsPatchSchema,
} from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { parseBody, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  createModel,
  deleteModel,
  listModels,
  testModelById,
  updateModel,
} from '../services/models.ts'
import { getExternalAiConsent, getSettingsResponse, setExternalAiConsent } from '../services/settings.ts'

export function registerModelRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { config, pool, runtimeLog, ai } = ctx
  const authLimit = { max: config.rateLimitDisabled ? 1_000_000 : 30, timeWindow: 60_000 }
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null

  app.get('/api/models', async () => ({ items: await listModels(pool, config) }))

  app.post('/api/models', async (request) => {
    const body = parseBody(modelCreateSchema, request.body)
    const model = await createModel(pool, config, body)
    await writeAudit(
      pool,
      {
        userId: userId(request),
        action: 'model.create',
        entityType: 'model',
        entityId: model.id,
        metadata: { role: model.role, provider: model.provider, model: model.model, isExternal: model.isExternal, isDefault: model.isDefault },
      },
      runtimeLog,
    )
    runtimeLog.info('model.created', { modelId: model.id, role: model.role, provider: model.provider })
    return model
  })

  app.patch('/api/models/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '模型 ID')
    const body = parseBody(modelPatchSchema, request.body)
    const model = await updateModel(pool, config, id, body)
    await writeAudit(
      pool,
      {
        userId: userId(request),
        action: 'model.update',
        entityType: 'model',
        entityId: id,
        metadata: { fields: Object.keys(body), provider: model.provider, isExternal: model.isExternal, isDefault: model.isDefault, enabled: model.enabled },
      },
      runtimeLog,
    )
    return model
  })

  app.delete('/api/models/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '模型 ID')
    const { deleted, promotedId } = await deleteModel(pool, id)
    await writeAudit(
      pool,
      {
        userId: userId(request),
        action: 'model.delete',
        entityType: 'model',
        entityId: id,
        metadata: { role: deleted.role, provider: deleted.provider, promotedId },
      },
      runtimeLog,
    )
    runtimeLog.info('model.deleted', { modelId: id, role: deleted.role, provider: deleted.provider })
    return { ok: true }
  })

  app.post('/api/models/:id/test', { config: { rateLimit: authLimit } }, async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '模型 ID')
    const result = await testModelById(pool, config, id, ai, () => getExternalAiConsent(pool), runtimeLog)
    await writeAudit(
      pool,
      {
        userId: userId(request),
        action: 'model.test',
        entityType: 'model',
        entityId: id,
        metadata: { ok: result.ok, latencyMs: result.latencyMs, provider: result.provider, external: result.external },
      },
      runtimeLog,
    )
    if (result.external) {
      // External call metadata only: provider, task, no prompt/key.
      await writeAudit(
        pool,
        {
          userId: userId(request),
          action: 'ai.external_call',
          entityType: 'model',
          entityId: id,
          metadata: { task: 'model.test', provider: result.provider, model: result.model },
        },
        runtimeLog,
      )
    }
    return { ok: result.ok, message: result.message, latencyMs: result.latencyMs }
  })

  // --- Settings -----------------------------------------------------------

  app.get('/api/settings', async () => getSettingsResponse(pool, config))

  app.patch('/api/settings', async (request) => {
    const body = parseBody(settingsPatchSchema, request.body)
    if (body.externalAiConsent !== undefined) {
      const state = await setExternalAiConsent(pool, body.externalAiConsent)
      await writeAudit(
        pool,
        {
          userId: userId(request),
          action: 'ai.external_consent',
          entityType: 'settings',
          entityId: 'externalAiConsent',
          metadata: { enabled: state.externalAiConsent, at: state.externalAiConsentAt },
        },
        runtimeLog,
      )
      runtimeLog.info('ai.external_consent_changed', { enabled: state.externalAiConsent })
    }
    return getSettingsResponse(pool, config)
  })
}

