/**
 * Audit log writer. Records who did what to which entity with minimal metadata
 * (IDs, counts, flags) — never document content, prompts, passwords or keys.
 */
import { randomUUID } from 'node:crypto'
import type { Queryable } from '@knowflow/database'
import type { RuntimeLog } from '../logger.ts'

export type AuditInput = {
  userId?: string | null
  action: string
  entityType?: string | null
  entityId?: string | null
  metadata?: Record<string, unknown>
}

export async function writeAudit(db: Queryable, input: AuditInput, runtimeLog?: RuntimeLog): Promise<void> {
  try {
    await db.query(
      `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        randomUUID(),
        input.userId ?? null,
        input.action,
        input.entityType ?? null,
        input.entityId ?? null,
        JSON.stringify(input.metadata ?? {}),
      ],
    )
  } catch (error) {
    // Audit failures must not break the user's operation; log only the event name.
    runtimeLog?.error('audit.write_failed', {
      action: input.action,
      reason: error instanceof Error ? error.name : 'unknown',
    })
  }
}
