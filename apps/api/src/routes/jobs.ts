/**
 * Job routes: list, retry (failed/canceled), cancel (queued).
 */
import type { FastifyInstance } from 'fastify'
import { jobsQuerySchema } from '@knowflow/shared'
import type { JobSummary } from '@knowflow/shared'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import type { ApiContext } from '../context.ts'
import { conflict, notFound } from '../errors.ts'
import { num, parseQuery, parseUuidParam, toIso } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import { getConfiguredRoles } from '../services/models.ts'

type JobRow = {
  id: string
  document_id: string | null
  document_title: string | null
  type: JobSummary['type']
  status: JobSummary['status']
  progress: number
  attempts: number
  error: string | null
  created_at: Date | string
  started_at: Date | string | null
  finished_at: Date | string | null
}

function toJobSummary(row: JobRow): JobSummary {
  return {
    id: row.id,
    documentId: row.document_id,
    documentTitle: row.document_title,
    type: row.type,
    status: row.status,
    progress: num(row.progress),
    attempts: num(row.attempts),
    error: row.error,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
  }
}

const JOB_SELECT = `SELECT j.id, j.document_id, d.title AS document_title, j.type, j.status, j.progress, j.attempts, j.error,
  j.created_at, j.started_at, j.finished_at
  FROM processing_jobs j LEFT JOIN documents d ON d.id = j.document_id`

export function registerJobRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { pool, runtimeLog } = ctx
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null

  app.get('/api/jobs', async (request) => {
    const query = parseQuery(jobsQuerySchema, request.query)
    const conditions: string[] = []
    const values: unknown[] = []
    const add = (value: unknown): string => {
      values.push(value)
      return `$${values.length}`
    }
    if (query.status) conditions.push(`j.status = ${add(query.status)}`)
    if (query.documentId) conditions.push(`j.document_id = ${add(parseUuidParam(query.documentId, 'documentId'))}`)
    if (query.type) conditions.push(`j.type = ${add(query.type)}`)
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const limitPlaceholder = add(query.limit)
    const rows = await queryRows<JobRow>(
      pool,
      `${JOB_SELECT} ${where} ORDER BY j.created_at DESC, j.id DESC LIMIT ${limitPlaceholder}`,
      values,
    )
    return { items: rows.map(toJobSummary) }
  })

  app.post('/api/jobs/:id/retry', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '任务 ID')
    const roles = await getConfiguredRoles(pool)
    const job = await withTransaction(pool, async (client) => {
      const locked = await client.query<JobRow>(
        `SELECT j.id, j.document_id, NULL::text AS document_title, j.type, j.status, j.progress, j.attempts, j.error,
                j.created_at, j.started_at, j.finished_at, j.max_attempts
         FROM processing_jobs j WHERE j.id = $1 FOR UPDATE`,
        [id],
      )
      const row = locked.rows[0]
      if (!row) throw notFound('任务不存在')
      if (row.status !== 'failed' && row.status !== 'canceled') {
        throw conflict('只有失败或已取消的任务可以重试')
      }
      if (row.document_id) {
        const active = await queryOne<{ id: string }>(
          client,
          `SELECT id FROM processing_jobs WHERE document_id = $1 AND status IN ('queued', 'running') AND id <> $2 LIMIT 1`,
          [row.document_id, id],
        )
        if (active) throw conflict('该文档已有其他进行中的任务，请先等待或取消', { jobId: active.id })
        const doc = await queryOne<{ id: string; deleted_at: Date | null }>(
          client,
          'SELECT id, deleted_at FROM documents WHERE id = $1',
          [row.document_id],
        )
        if (!doc) throw conflict('关联文档已不存在，无法重试该任务')
        if (doc.deleted_at) throw conflict('关联文档在回收站中，请先恢复后再重试')
        if (row.type === 'ingest') {
          await client.query(
            `UPDATE documents SET processing_status = 'queued', ai_status = $2, embedding_status = $3,
               processing_error = NULL, parse_warnings = '[]'::jsonb, ai_error = NULL, embedding_error = NULL
             WHERE id = $1`,
            [row.document_id, roles.chat ? 'pending' : 'not_configured', roles.embedding ? 'pending' : 'not_configured'],
          )
        } else if (row.type === 'ai') {
          await client.query(`UPDATE documents SET ai_status = 'pending', ai_error = NULL WHERE id = $1`, [row.document_id])
        } else if (row.type === 'embedding') {
          await client.query(`UPDATE documents SET embedding_status = 'pending', embedding_error = NULL WHERE id = $1`, [row.document_id])
        }
      }
      await client.query(
        `UPDATE processing_jobs SET status = 'queued', attempts = 0, progress = 0, error = NULL, run_after = now(),
           started_at = NULL, finished_at = NULL, locked_at = NULL, locked_by = NULL, stage = NULL
         WHERE id = $1`,
        [id],
      )
      return row
    })
    await writeAudit(pool, { userId: userId(request), action: 'job.retry', entityType: 'job', entityId: id, metadata: { type: job.type, documentId: job.document_id } }, runtimeLog)
    runtimeLog.info('job.retried', { jobId: id, type: job.type })
    return { ok: true, jobId: id }
  })

  app.post('/api/jobs/:id/cancel', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '任务 ID')
    const job = await withTransaction(pool, async (client) => {
      const locked = await client.query<JobRow & { payload: Record<string, unknown> | null }>(
        `SELECT j.id, j.document_id, NULL::text AS document_title, j.type, j.status, j.progress, j.attempts, j.error,
                j.created_at, j.started_at, j.finished_at, j.payload
         FROM processing_jobs j WHERE j.id = $1 FOR UPDATE`,
        [id],
      )
      const row = locked.rows[0]
      if (!row) throw notFound('任务不存在')
      if (row.status !== 'queued') throw conflict('只有排队中的任务可以取消；正在执行的任务请等待完成')
      await client.query(`UPDATE processing_jobs SET status = 'canceled', finished_at = now(), error = '任务已取消' WHERE id = $1`, [id])
      if (row.document_id) {
        if (row.type === 'ingest') {
          await client.query(
            `UPDATE documents SET
               processing_status = CASE WHEN processing_status IN ('queued', 'processing') THEN 'failed' ELSE processing_status END,
               processing_error = CASE WHEN processing_status IN ('queued', 'processing') THEN '处理任务已取消' ELSE processing_error END,
               ai_status = CASE WHEN ai_status = 'pending' THEN 'skipped' ELSE ai_status END,
               embedding_status = CASE WHEN embedding_status = 'pending' THEN 'skipped' ELSE embedding_status END
             WHERE id = $1`,
            [row.document_id],
          )
        } else if (row.type === 'ai') {
          await client.query(`UPDATE documents SET ai_status = CASE WHEN ai_status = 'pending' THEN 'skipped' ELSE ai_status END WHERE id = $1`, [row.document_id])
        } else if (row.type === 'embedding') {
          await client.query(
            `UPDATE documents SET embedding_status = CASE WHEN embedding_status = 'pending' THEN 'skipped' ELSE embedding_status END WHERE id = $1`,
            [row.document_id],
          )
        }
      }
      return row
    })
    await writeAudit(pool, { userId: userId(request), action: 'job.cancel', entityType: 'job', entityId: id, metadata: { type: job.type, documentId: job.document_id } }, runtimeLog)
    runtimeLog.info('job.canceled', { jobId: id, type: job.type })
    return { ok: true }
  })
}
