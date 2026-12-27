/**
 * Job queue helpers: enqueueing document processing and backup jobs.
 * The partial unique index on processing_jobs guarantees at most one active
 * (queued/running) job per document; conflicts surface as 409.
 */
import { randomUUID } from 'node:crypto'
import type { Queryable } from '@knowflow/database'
import { queryOne } from '@knowflow/database'
import type { JobType } from '@knowflow/shared'

export type EnqueueJobInput = {
  documentId: string | null
  type: JobType
  payload?: Record<string, unknown>
  maxAttempts?: number
}

export type ActiveJobInfo = { id: string; type: string; status: string }

export async function findActiveJobForDocument(db: Queryable, documentId: string): Promise<ActiveJobInfo | null> {
  const row = await queryOne<{ id: string; type: string; status: string }>(
    db,
    `SELECT id, type, status FROM processing_jobs WHERE document_id = $1 AND status IN ('queued', 'running') ORDER BY created_at LIMIT 1`,
    [documentId],
  )
  return row ?? null
}

/** Insert a queued job. Throws 23505 if an active job already exists for the document. */
export async function enqueueJob(db: Queryable, input: EnqueueJobInput): Promise<string> {
  const id = randomUUID()
  await db.query(
    `INSERT INTO processing_jobs (id, document_id, type, status, payload, max_attempts)
     VALUES ($1, $2, $3, 'queued', $4::jsonb, $5)`,
    [id, input.documentId, input.type, JSON.stringify(input.payload ?? {}), input.maxAttempts ?? 3],
  )
  return id
}

/** Queue a backup job (no document, not covered by the per-document unique index). */
export async function enqueueBackupJob(db: Queryable, payload: Record<string, unknown> = { kind: 'auto' }): Promise<string> {
  const id = randomUUID()
  await db.query(
    `INSERT INTO processing_jobs (id, document_id, type, status, payload, max_attempts)
     VALUES ($1, NULL, 'backup', 'queued', $2::jsonb, 2)`,
    [id, JSON.stringify(payload)],
  )
  return id
}
