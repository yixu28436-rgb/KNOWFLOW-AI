/**
 * Shared job-worker types.
 */
import type { JobType } from '@knowflow/shared'
import type { DbPool } from '@knowflow/database'
import type { StorageAdapter } from '@knowflow/storage'
import type { AppConfig } from '../config.ts'
import type { RuntimeLog } from '../logger.ts'
import type { AiRuntime } from '../ai/types.ts'

export type WorkerDeps = {
  config: AppConfig
  pool: DbPool
  storage: StorageAdapter
  runtimeLog: RuntimeLog
  ai: AiRuntime
}

export type ClaimedJob = {
  id: string
  document_id: string | null
  type: JobType
  attempts: number
  max_attempts: number
  payload: Record<string, unknown>
}

/** Thrown when a running job should be marked canceled (e.g. document moved to trash). */
export class JobCanceledError extends Error {
  readonly retryable = false

  constructor(message = '任务已取消') {
    super(message)
    this.name = 'JobCanceledError'
  }
}

export const RETRY_DELAYS_MS = [2_000, 10_000, 30_000] as const

export function retryDelayMs(attempt: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(attempt - 1, 0), RETRY_DELAYS_MS.length - 1)] ?? 30_000
}
