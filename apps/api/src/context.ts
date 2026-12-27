/**
 * Route context shared by all API route modules.
 */
import type { DbPool } from '@knowflow/database'
import type { StorageAdapter } from '@knowflow/storage'
import type { AppConfig } from './config.ts'
import type { RuntimeLog } from './logger.ts'
import type { AiRuntime } from './ai/types.ts'

export type ApiContext = {
  config: AppConfig
  pool: DbPool
  storage: StorageAdapter
  runtimeLog: RuntimeLog
  ai: AiRuntime
  /** Pause/resume the in-process worker (used around backup restore). */
  pauseWorker?: () => Promise<void>
  resumeWorker?: () => void
}
