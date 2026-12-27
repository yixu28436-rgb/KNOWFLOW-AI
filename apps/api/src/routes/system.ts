/**
 * Health, system health, audit log and redacted runtime log endpoints.
 */
import type { FastifyInstance } from 'fastify'
import { auditQuerySchema, logsQuerySchema } from '@knowflow/shared'
import type { AuditLogItem, HealthResponse, SystemHealth } from '@knowflow/shared'
import { queryRows } from '@knowflow/database'
import type { ApiContext } from '../context.ts'
import { parseQuery } from '../http.ts'
import { getConfiguredRoles, getActiveModel } from '../services/models.ts'
import { getExternalAiConsent } from '../services/settings.ts'
import { isAppError } from '../errors.ts'

function errorCode(error: unknown): string {
  return isAppError(error) ? error.code : 'DB_ERROR'
}

export function registerSystemRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { config, pool, storage, runtimeLog, ai } = ctx

  // Public health: 200 when the database answers, 503 otherwise. No secrets.
  app.get('/api/health', async (_request, reply) => {
    let databaseOk = false
    try {
      await pool.query('SELECT 1')
      databaseOk = true
    } catch (error) {
      runtimeLog.error('health.database_failed', { reason: errorCode(error) })
    }
    const body: HealthResponse = {
      status: databaseOk ? 'ok' : 'degraded',
      database: databaseOk ? 'ok' : 'error',
      version: config.appVersion,
      time: new Date().toISOString(),
    }
    return reply.code(databaseOk ? 200 : 503).send(body)
  })

  app.get('/api/system/health', async () => {
    const started = Date.now()
    let databaseOk = false
    try {
      await pool.query('SELECT 1')
      databaseOk = true
    } catch {
      databaseOk = false
    }
    const databaseLatencyMs = Date.now() - started
    const storageHealth = await storage.healthCheck()
    const queueRows = await queryRows<{ status: string; count: string }>(
      pool,
      "SELECT status, count(*)::text AS count FROM processing_jobs WHERE status IN ('queued', 'running', 'failed') GROUP BY status",
    )
    const queue = { queued: 0, running: 0, failed: 0 }
    for (const row of queueRows) {
      if (row.status === 'queued') queue.queued = Number(row.count)
      if (row.status === 'running') queue.running = Number(row.count)
      if (row.status === 'failed') queue.failed = Number(row.count)
    }
    const consent = await getExternalAiConsent(pool)
    const roles = await getConfiguredRoles(pool)
    let embeddingModel: string | null = null
    try {
      const model = await getActiveModel(pool, config, 'embedding')
      embeddingModel = model?.model ?? null
    } catch {
      embeddingModel = null
    }
    const memory = process.memoryUsage()
    const body: SystemHealth = {
      status: databaseOk && storageHealth.ok ? 'ok' : 'degraded',
      version: config.appVersion,
      uptimeSec: Math.round(process.uptime()),
      database: { ok: databaseOk, latencyMs: databaseLatencyMs },
      storage: { ok: storageHealth.ok, driver: config.storageDriver, writable: storageHealth.writable },
      queue,
      ai: {
        chatConfigured: roles.chat,
        embeddingConfigured: roles.embedding,
        externalAiConsent: consent,
      },
      memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed },
    }
    return { ...body, ai: { ...body.ai, embeddingModel } }
  })

  app.get('/api/system/audit', async (request) => {
    const query = parseQuery(auditQuerySchema, request.query)
    const rows = await queryRows<{
      id: string
      action: string
      entity_type: string | null
      entity_id: string | null
      metadata: Record<string, unknown>
      created_at: Date | string
    }>(
      pool,
      'SELECT id, action, entity_type, entity_id, metadata, created_at FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT $1',
      [query.limit],
    )
    const items: AuditLogItem[] = rows.map((row) => ({
      id: row.id,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      metadata: row.metadata ?? {},
      createdAt: new Date(row.created_at).toISOString(),
    }))
    return { items }
  })

  app.get('/api/system/logs', async (request) => {
    const query = parseQuery(logsQuerySchema, request.query)
    return { items: runtimeLog.list(query.limit) }
  })
}

