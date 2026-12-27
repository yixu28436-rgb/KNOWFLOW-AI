/**
 * In-process job worker (v1). Claims queued rows with FOR UPDATE SKIP LOCKED,
 * runs parse/embed/AI jobs or auto backups, retries transient failures with
 * backoff (max attempts), and schedules automatic backups from the backup
 * config. The DB partial unique index guarantees at most one active job per
 * document (enqueue paths return 409).
 *
 * The worker can be paused (backup restore) and stopped gracefully (shutdown).
 */
import { randomUUID } from 'node:crypto'
import type { JobType } from '@knowflow/shared'
import { queryOne, queryRows } from '@knowflow/database'
import { AppError, isAppError, safeErrorMessage } from '../errors.ts'
import { writeAudit } from '../services/audit.ts'
import {
  applyBackupRetention,
  createBackupRecord,
  withBackupLock,
} from '../services/backup.ts'
import { getBackupConfig, patchBackupConfig } from '../services/settings.ts'
import { enqueueBackupJob } from './queue.ts'
import { processDocumentJob, recoverStaleJobs } from './process-document.ts'
import { JobCanceledError, retryDelayMs, type ClaimedJob, type WorkerDeps } from './types.ts'

const NON_RETRYABLE_CODES = new Set([
  'NO_CHAT_MODEL',
  'NO_EMBEDDING_MODEL',
  'MODEL_KEY_UNUSABLE',
  'EXTERNAL_AI_CONSENT_REQUIRED',
  'VALIDATION_ERROR',
  'NOT_FOUND',
])

function isNonRetryable(error: unknown, jobType: JobType): boolean {
  if (error instanceof JobCanceledError || error instanceof AppError) {
    if (error instanceof JobCanceledError) return true
    if (jobType === 'backup') {
      // A backup lock conflict is transient; other backup errors follow the normal rules.
      return error.code === 'VALIDATION_ERROR'
    }
    if (NON_RETRYABLE_CODES.has(error.code) || error.code === 'CONFLICT') return true
  }
  const retryable = typeof error === 'object' && error !== null && 'retryable' in error ? (error as { retryable?: unknown }).retryable : undefined
  return retryable === false
}

export class JobWorker {
  readonly workerId: string
  private readonly deps: WorkerDeps
  private readonly concurrency: number
  private started = false
  private stopping = false
  private paused = false
  private timer: NodeJS.Timeout | null = null
  private tickPromise: Promise<void> | null = null
  private readonly active = new Map<string, Promise<void>>()

  constructor(deps: WorkerDeps) {
    this.deps = deps
    this.concurrency = Math.max(1, deps.config.workerConcurrency)
    this.workerId = `api-${process.pid}-${randomUUID().slice(0, 8)}`
  }

  /** Number of jobs currently being processed in this process. */
  get activeCount(): number {
    return this.active.size
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.stopping = false
    void recoverStaleJobs(this.deps).catch((error: unknown) => {
      this.deps.runtimeLog.warn('worker.recover_failed', { reason: safeErrorMessage(error, 120) })
    })
    this.schedule(0)
  }

  /** Gracefully stop: no new claims, wait for in-flight jobs. */
  async stop(): Promise<void> {
    this.stopping = true
    this.started = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.tickPromise?.catch(() => undefined)
    await Promise.allSettled([...this.active.values()])
  }

  /** Pause claiming and wait for in-flight jobs (used around restore). */
  async pause(): Promise<void> {
    this.paused = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.tickPromise?.catch(() => undefined)
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active.values()])
    }
  }

  resume(): void {
    this.paused = false
    if (this.started && !this.stopping) this.schedule(0)
  }

  private schedule(delayMs: number): void {
    if (!this.started || this.stopping || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.started || this.stopping) return
      this.tickPromise = this.tick().finally(() => {
        this.tickPromise = null
      })
    }, Math.max(0, delayMs))
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    try {
      await this.maybeScheduleAutoBackup().catch((error: unknown) => {
        this.deps.runtimeLog.warn('worker.auto_backup_check_failed', { reason: safeErrorMessage(error, 120) })
      })
      if (!this.paused) {
        while (this.active.size < this.concurrency) {
          const job = await this.claimJob()
          if (!job) break
          this.launch(job)
        }
      }
    } catch (error) {
      this.deps.runtimeLog.error('worker.tick_failed', { reason: safeErrorMessage(error, 160) })
    }
    if (!this.started || this.stopping) return
    this.schedule(this.active.size >= this.concurrency ? 25 : this.deps.config.workerPollMs)
  }

  private launch(job: ClaimedJob): void {
    const task = this.handleJob(job)
      .catch((error: unknown) => {
        this.deps.runtimeLog.error('worker.job_crashed', { jobId: job.id, reason: safeErrorMessage(error, 160) })
      })
      .finally(() => {
        this.active.delete(job.id)
        if (this.started && !this.stopping && !this.paused) this.schedule(0)
      })
    this.active.set(job.id, task)
  }

  private async claimJob(): Promise<ClaimedJob | null> {
    const row = await queryOne<ClaimedJob>(
      this.deps.pool,
      `UPDATE processing_jobs SET status = 'running', attempts = attempts + 1, started_at = now(),
         locked_at = now(), locked_by = $1, error = NULL, stage = 'starting', progress = 0
       WHERE id = (
         SELECT id FROM processing_jobs WHERE status = 'queued' AND run_after <= now()
         ORDER BY created_at ASC, id ASC FOR UPDATE SKIP LOCKED LIMIT 1
       )
       RETURNING id, document_id, type, attempts, max_attempts, payload`,
      [this.workerId],
    )
    return row ?? null
  }

  /** Process exactly one ready queued job (test/helper API). Returns false if none. */
  async runOnce(): Promise<boolean> {
    const job = await this.claimJob()
    if (!job) return false
    await this.handleJob(job)
    return true
  }

  /**
   * Process all ready queued jobs (and auto-backup scheduling) until the queue
   * has no immediately runnable job. Jobs waiting for retry backoff are left.
   */
  async drain(): Promise<number> {
    let processed = 0
    for (let iteration = 0; iteration < 500; iteration += 1) {
      await this.maybeScheduleAutoBackup().catch(() => undefined)
      const ran = await this.runOnce()
      if (!ran) break
      processed += 1
    }
    return processed
  }

  /**
   * Enqueue an automatic backup job when auto backups are enabled, due, and no
   * backup job/record is already active. Returns true when a job was queued.
   */
  async maybeScheduleAutoBackup(): Promise<boolean> {
    const { pool } = this.deps
    const config = await getBackupConfig(pool)
    if (!config.enabled) return false
    // lastAutoBackupAt === null means "never attempted": enabling auto backup schedules the
    // first backup immediately. The interval is measured from the last attempt (not success),
    // so repeated failures do not cause a tight retry loop.
    if (config.lastAutoBackupAt) {
      const last = Date.parse(config.lastAutoBackupAt)
      if (Number.isFinite(last) && Date.now() - last < config.intervalHours * 3_600_000) return false
    }
    const activeJob = await queryOne<{ id: string }>(
      pool,
      "SELECT id FROM processing_jobs WHERE type = 'backup' AND status IN ('queued', 'running') LIMIT 1",
    )
    if (activeJob) return false
    const runningRecord = await queryOne<{ id: string }>(pool, "SELECT id FROM backup_records WHERE status = 'running' LIMIT 1")
    if (runningRecord) return false
    await enqueueBackupJob(pool, { kind: 'auto' })
    this.deps.runtimeLog.info('backup.auto_scheduled', { intervalHours: config.intervalHours })
    return true
  }

  private async handleJob(job: ClaimedJob): Promise<void> {
    const { pool, runtimeLog } = this.deps
    const startedAt = Date.now()
    runtimeLog.info('job.started', { jobId: job.id, type: job.type, documentId: job.document_id ?? undefined, attempt: job.attempts })
    try {
      if (job.type === 'backup') await this.runBackupJob(job)
      else if (job.type === 'ingest' || job.type === 'ai' || job.type === 'embedding') await processDocumentJob(this.deps, job)
      else throw new AppError('VALIDATION_ERROR', '不支持的任务类型')
      await pool.query(
        `UPDATE processing_jobs SET status = 'succeeded', progress = 100, finished_at = now(), error = NULL,
           locked_at = NULL, locked_by = NULL, stage = 'done' WHERE id = $1`,
        [job.id],
      )
      runtimeLog.info('job.succeeded', { jobId: job.id, type: job.type, ms: Date.now() - startedAt })
    } catch (error) {
      if (error instanceof JobCanceledError) {
        const message = safeErrorMessage(error, 300)
        await pool.query(
          `UPDATE processing_jobs SET status = 'canceled', finished_at = now(), error = $2, locked_at = NULL, locked_by = NULL, stage = 'canceled' WHERE id = $1`,
          [job.id, message],
        )
        runtimeLog.info('job.canceled', { jobId: job.id, type: job.type, reason: message.slice(0, 120) })
        return
      }
      const message = safeErrorMessage(error, 800)
      const retryable = !isNonRetryable(error, job.type)
      if (retryable && job.attempts < job.max_attempts) {
        const delayMs = retryDelayMs(job.attempts)
        await pool.query(
          `UPDATE processing_jobs SET status = 'queued', run_after = $2, error = $3, progress = 0,
             started_at = NULL, finished_at = NULL, locked_at = NULL, locked_by = NULL, stage = 'retry_wait' WHERE id = $1`,
          [job.id, new Date(Date.now() + delayMs), message],
        )
        runtimeLog.warn('job.retry_scheduled', { jobId: job.id, type: job.type, attempt: job.attempts, delayMs })
        return
      }
      await pool.query(
        `UPDATE processing_jobs SET status = 'failed', finished_at = now(), error = $2, locked_at = NULL, locked_by = NULL, stage = 'failed' WHERE id = $1`,
        [job.id, message],
      )
      runtimeLog.error('job.failed', { jobId: job.id, type: job.type, attempt: job.attempts, reason: message.slice(0, 160) })
      // Safety net: surface unexpected failures on the document row itself.
      if (job.document_id) {
        if (job.type === 'ingest') {
          await pool.query(
            `UPDATE documents SET processing_status = 'failed', processing_error = COALESCE(processing_error, $2),
               ai_status = CASE WHEN ai_status = 'pending' THEN 'skipped' ELSE ai_status END,
               embedding_status = CASE WHEN embedding_status = 'pending' THEN 'skipped' ELSE embedding_status END
             WHERE id = $1 AND processing_status IN ('queued', 'processing')`,
            [job.document_id, message],
          ).catch(() => undefined)
        } else if (job.type === 'ai') {
          await pool.query(
            `UPDATE documents SET ai_status = 'failed', ai_error = COALESCE(ai_error, $2) WHERE id = $1 AND ai_status IN ('pending', 'processing')`,
            [job.document_id, message],
          ).catch(() => undefined)
        } else if (job.type === 'embedding') {
          await pool.query(
            `UPDATE documents SET embedding_status = 'failed', embedding_error = COALESCE(embedding_error, $2) WHERE id = $1 AND embedding_status IN ('pending', 'processing')`,
            [job.document_id, message],
          ).catch(() => undefined)
        }
      }
    }
  }

  /**
   * Run an automatic backup job: acquire the backup lock, mark the auto-backup
   * timestamp, create the archive, apply retention. Record + job reflect failure.
   */
  private async runBackupJob(job: ClaimedJob): Promise<void> {
    const { config, pool, storage, runtimeLog } = this.deps
    const kind = job.payload?.kind === 'manual' ? 'manual' : 'auto'
    const record = await withBackupLock(pool, async () => {
      // Read the config INSIDE the lock and never write a stale full config:
      // a concurrent user PATCH (e.g. enabled=false) must not be overwritten.
      const cfg = await getBackupConfig(pool)
      if (kind === 'auto' && !cfg.enabled) {
        // Auto backups were disabled after this job was queued: honour the user's latest choice.
        runtimeLog.info('backup.auto_skipped', { jobId: job.id, reason: 'auto_backup_disabled' })
        return null
      }
      if (kind === 'auto') {
        // Merge ONLY our own field atomically; enabled/intervalHours/retentionCount stay untouched.
        await patchBackupConfig(pool, { lastAutoBackupAt: new Date().toISOString() })
      }
      await pool.query(`UPDATE processing_jobs SET progress = 20, stage = 'backup' WHERE id = $1`, [job.id])
      const created = await createBackupRecord(
        { config, pool, storage, runtimeLog },
        { kind, note: typeof job.payload?.note === 'string' ? job.payload.note : '自动备份' },
      )
      await writeAudit(
        pool,
        {
          action: 'backup.create',
          entityType: 'backup',
          entityId: created.id,
          metadata: { kind: created.kind, status: created.status, sizeBytes: created.sizeBytes, automatic: kind === 'auto' },
        },
        runtimeLog,
      )
      if (created.status === 'completed' && kind === 'auto') {
        // Retention may have been changed while the backup was running; use the latest value.
        const latest = await getBackupConfig(pool)
        await applyBackupRetention({ config, pool, storage, runtimeLog }, latest.retentionCount)
      }
      return created
    })
    if (record && record.status !== 'completed') {
      throw new Error(record.error ?? '自动备份失败')
    }
  }
}

export type { WorkerDeps }
