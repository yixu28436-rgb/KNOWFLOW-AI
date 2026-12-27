/**
 * KnowFlow AI API entrypoint.
 *
 *   node apps/api/src/server.ts        (or: pnpm --filter @knowflow/api start)
 *
 * Startup: load env/config -> ensure DATA_DIR layout -> (AUTO_MIGRATE=true)
 * run migrations + idempotent seed (presets, settings, builtin local embedding
 * model) -> build Fastify app -> listen -> start in-process job worker.
 * Shutdown (SIGINT/SIGTERM): stop worker, close HTTP server, close DB pool.
 */
import { loadConfig } from './config.ts'
import { ensureDataLayout } from './paths.ts'
import { buildApp } from './app.ts'
import { createPool, initializeDatabase } from '@knowflow/database'
import { createStorageAdapter } from '@knowflow/storage'

async function main(): Promise<void> {
  const config = loadConfig()
  await ensureDataLayout(config)

  if (config.autoMigrate) {
    const result = await initializeDatabase(config.databaseUrl, {
      localEmbeddingEnabled: config.localEmbeddingEnabled,
      log: (message) => console.error(`[knowflow] ${message}`),
    })
    if (result.applied.length > 0 || result.collectionsInserted > 0) {
      console.error(
        `[knowflow] 数据库已就绪：应用迁移 ${result.applied.length} 个，预置分类新增 ${result.collectionsInserted} 个，内置 Embedding ${result.builtinEmbeddingModelId ? '已写入' : '无需写入'}`,
      )
    }
  }

  const pool = createPool(config.databaseUrl, { timezone: config.timezone, max: 12, applicationName: 'knowflow-api' })
  pool.on('error', (error) => {
    // Never log the connection string; only the error class/name.
    console.error(`[knowflow] PostgreSQL 连接池错误: ${error.name}`)
  })
  const storage = await createStorageAdapter(
    config.storageDriver === 's3'
      ? { driver: 's3', s3: config.s3! }
      : { driver: 'local', dataDir: config.dataDir },
  )

  const { app, worker, runtimeLog } = await buildApp({
    config,
    pool,
    storage,
    startWorker: false,
  })

  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    runtimeLog.info('server.shutdown', { signal })
    const force = setTimeout(() => {
      console.error('[knowflow] 关闭超时，强制退出')
      process.exit(1)
    }, 15_000)
    force.unref()
    try {
      await app.close() // onClose hook stops the worker and waits for in-flight jobs.
      await pool.end()
      clearTimeout(force)
      process.exit(0)
    } catch (error) {
      console.error(`[knowflow] 关闭时出错: ${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    }
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('unhandledRejection', (reason) => {
    runtimeLog.error('process.unhandled_rejection', { reason: reason instanceof Error ? reason.name : 'unknown' })
  })

  try {
    await app.listen({ host: config.host, port: config.port })
  } catch (error) {
    console.error(`[knowflow] 启动失败: ${error instanceof Error ? error.message : String(error)}`)
    await app.close().catch(() => undefined)
    await pool.end().catch(() => undefined)
    process.exitCode = 1
    return
  }
  if (config.workerEnabled) worker.start()
  runtimeLog.info('server.listening', {
    host: config.host,
    port: config.port,
    env: config.nodeEnv,
    worker: config.workerEnabled,
    serveWeb: config.serveWeb,
    storage: config.storageDriver,
  })
  console.error(
    `[knowflow] KnowFlow AI API ${config.appVersion} 已启动: http://${config.host}:${config.port} ` +
      `(worker=${config.workerEnabled ? 'on' : 'off'}, serveWeb=${config.serveWeb ? 'on' : 'off'}, storage=${config.storageDriver})`,
  )
}

main().catch((error: unknown) => {
  console.error(`[knowflow] 启动失败: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
