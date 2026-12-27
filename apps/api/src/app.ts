/**
 * Fastify application assembly: logging, security headers, plugins, auth/CSRF
 * hooks, all API routes, optional static web serving, SPA fallback, unified
 * error envelope and the in-process job worker.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import Fastify from 'fastify'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import pino from 'pino'
import type { DbPool } from '@knowflow/database'
import type { StorageAdapter } from '@knowflow/storage'
import type { AppConfig } from './config.ts'
import { webDistAvailable } from './config.ts'
import { ensureDataLayout } from './paths.ts'
import { RuntimeLog } from './logger.ts'
import { AppError, isAppError, safeErrorMessage } from './errors.ts'
import { createAiRuntime } from './ai/runtime.ts'
import type { AiRuntime } from './ai/types.ts'
import { installAuthHooks } from './auth/hooks.ts'
import type { ApiContext } from './context.ts'
import { JobWorker } from './jobs/worker.ts'
import { registerAuthRoutes } from './routes/auth.ts'
import { registerDocumentRoutes } from './routes/documents.ts'
import { registerTaxonomyRoutes } from './routes/taxonomy.ts'
import { registerSearchRoutes } from './routes/search.ts'
import { registerModelRoutes } from './routes/models.ts'
import { registerConversationRoutes } from './routes/conversations.ts'
import { registerGraphRoutes } from './routes/graph.ts'
import { registerReviewRoutes } from './routes/review.ts'
import { registerStatsRoutes } from './routes/stats.ts'
import { registerJobRoutes } from './routes/jobs.ts'
import { registerBackupRoutes } from './routes/backups.ts'
import { registerSystemRoutes } from './routes/system.ts'

export type BuildAppOptions = {
  config: AppConfig
  pool: DbPool
  storage: StorageAdapter
  ai?: AiRuntime
  runtimeLog?: RuntimeLog
  /** Start the worker loop. server.ts passes true after listen; tests pass false and call worker.drain(). */
  startWorker?: boolean
}

export type BuiltApp = {
  app: FastifyInstance
  worker: JobWorker
  runtimeLog: RuntimeLog
  ai: AiRuntime
}

const API_PREFIX = '/api'

function apiPathOf(url: string): string {
  const index = url.indexOf('?')
  return index >= 0 ? url.slice(0, index) : url
}

function hasFileExtension(path: string): boolean {
  const last = path.split('/').pop() ?? ''
  return last.includes('.')
}

export async function buildApp(options: BuildAppOptions): Promise<BuiltApp> {
  const { config, pool, storage } = options
  await ensureDataLayout(config)

  // --- Structured logging (no request logs; only explicit, redacted events) ---
  const redactPaths = [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    'apiKey',
    '*.apiKey',
    'password',
    '*.password',
    'token',
    '*.token',
    '*.authorization',
  ]
  // Dedicated pino instance for explicit runtime-log events (not Fastify's request logger).
  const pinoLogger = pino({
    level: config.logLevel,
    base: { service: 'knowflow-api' },
    redact: { paths: redactPaths, censor: '[redacted]' },
  })
  const runtimeLog =
    options.runtimeLog ??
    new RuntimeLog({
      info: (obj, msg) => pinoLogger.info(obj, msg),
      warn: (obj, msg) => pinoLogger.warn(obj, msg),
      error: (obj, msg) => pinoLogger.error(obj, msg),
    })

  const app = Fastify({
    logger: {
      level: config.logLevel,
      base: { service: 'knowflow-api' },
      redact: { paths: redactPaths, censor: '[redacted]' },
    },
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
    // Keep generated request ids but do not log request bodies/headers anywhere.
    requestIdHeader: false,
  })

  // --- Plugins -------------------------------------------------------------
  await app.register(cookie)
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameSrc: ["'self'", 'blob:'],
        workerSrc: ["'self'", 'blob:'],
        manifestSrc: ["'self'"],
        mediaSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        // Local HTTP deployments (docker/localhost) would break if resources were
        // force-upgraded to HTTPS; use HSTS in production instead.
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: config.isProduction ? { maxAge: 15552000, includeSubDomains: false } : false,
  })
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => new AppError('RATE_LIMITED', '操作过于频繁，请稍后再试'),
  })
  const maxUploadBytes = config.maxUploadMb * 1024 * 1024
  await app.register(multipart, {
    limits: {
      fileSize: maxUploadBytes,
      files: config.maxBatchFiles,
      fields: 6,
      fieldSize: 4096,
      parts: config.maxBatchFiles + 12,
    },
    // We check `part.file.truncated` after streaming so one oversize file can be
    // reported in failed[] without aborting the rest of the batch.
    throwFileSizeLimit: false,
  })

  // --- Auth / CSRF / origin hooks -----------------------------------------
  installAuthHooks(app, config, pool)

  // --- AI runtime & worker -------------------------------------------------
  const ai = options.ai ?? createAiRuntime({ modelsDir: config.modelsDir, ocrCacheDir: config.ocrCacheDir })
  const worker = new JobWorker({ config, pool, storage, runtimeLog, ai })
  const ctx: ApiContext = {
    config,
    pool,
    storage,
    runtimeLog,
    ai,
    pauseWorker: () => worker.pause(),
    resumeWorker: () => worker.resume(),
  }

  // --- Error handling ------------------------------------------------------
  app.setErrorHandler((error, request, reply) => {
    const sendError = (status: number, code: string, message: string, details?: unknown): FastifyReply => {
      return reply.code(status).send({ error: { code, message, ...(details !== undefined ? { details } : {}) } })
    }
    if (isAppError(error)) {
      if (error.status >= 500) {
        runtimeLog.error('http.app_error', { code: error.code, route: request.routeOptions?.url ?? 'unknown' })
      }
      return sendError(error.status, error.code, error.message, error.details)
    }
    const fastifyError = error as { code?: string; statusCode?: number; validation?: unknown; message?: string; name?: string }
    switch (fastifyError.code) {
      case 'FST_REQ_FILE_TOO_LARGE':
        return sendError(413, 'FILE_TOO_LARGE', `单个文件不能超过 ${config.maxUploadMb} MB`)
      case 'FST_FILES_LIMIT':
        return sendError(400, 'VALIDATION_ERROR', `单次最多上传 ${config.maxBatchFiles} 个文件`)
      case 'FST_PARTS_LIMIT':
      case 'FST_FIELDS_LIMIT':
        return sendError(400, 'VALIDATION_ERROR', '请求包含过多分段')
      case 'FST_INVALID_MULTIPART_CONTENT_TYPE':
        return sendError(400, 'VALIDATION_ERROR', '上传请求必须使用 multipart/form-data')
      case 'FST_ERR_CTP_INVALID_JSON_BODY':
        return sendError(400, 'VALIDATION_ERROR', '请求体不是合法的 JSON')
      case 'FST_ERR_CTP_EMPTY_JSON_BODY':
        return sendError(400, 'VALIDATION_ERROR', '请求体不能为空')
      case 'FST_ERR_CTP_BODY_TOO_LARGE':
        return sendError(413, 'FILE_TOO_LARGE', '请求体过大（JSON 请求最大 2 MB）')
      case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
        return sendError(400, 'VALIDATION_ERROR', '不支持的 Content-Type')
      case 'FST_ERR_CTP_INVALID_CONTENT_LENGTH':
        return sendError(400, 'VALIDATION_ERROR', '请求体长度不合法')
      default:
        break
    }
    if (fastifyError.validation) {
      return sendError(400, 'VALIDATION_ERROR', '请求参数不合法')
    }
    if (fastifyError.statusCode === 429) {
      return sendError(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试')
    }
    if (typeof fastifyError.statusCode === 'number' && fastifyError.statusCode >= 400 && fastifyError.statusCode < 500) {
      return sendError(fastifyError.statusCode, 'VALIDATION_ERROR', '请求不合法')
    }
    // Never expose internal details or stack traces to clients.
    runtimeLog.error('http.unhandled_error', {
      route: request.routeOptions?.url ?? 'unknown',
      method: request.method,
      name: fastifyError.name ?? 'Error',
      reason: safeErrorMessage(error, 160),
    })
    return sendError(500, 'INTERNAL_ERROR', '服务器内部错误')
  })

  // --- API routes ----------------------------------------------------------
  registerAuthRoutes(app, ctx)
  registerDocumentRoutes(app, ctx)
  registerTaxonomyRoutes(app, ctx)
  registerSearchRoutes(app, ctx)
  registerModelRoutes(app, ctx)
  registerConversationRoutes(app, ctx)
  registerGraphRoutes(app, ctx)
  registerReviewRoutes(app, ctx)
  registerStatsRoutes(app, ctx)
  registerJobRoutes(app, ctx)
  registerBackupRoutes(app, ctx)
  registerSystemRoutes(app, ctx)

  // --- Optional static web app (SERVE_WEB=true) with SPA fallback ----------
  const distAvailable = config.serveWeb && webDistAvailable(config)
  if (config.serveWeb && !distAvailable) {
    runtimeLog.warn('web.dist_missing', { dir: config.webDistDir })
  }
  if (distAvailable) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
      index: ['index.html'],
      // The PWA owns its caching; do not add long-lived immutable headers here.
      cacheControl: false,
    })
  }

  app.setNotFoundHandler((request, reply) => {
    const path = apiPathOf(request.url)
    if (path === API_PREFIX || path.startsWith(`${API_PREFIX}/`)) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } })
    }
    const method = request.method.toUpperCase()
    if (distAvailable && (method === 'GET' || method === 'HEAD') && !hasFileExtension(path) && existsSync(resolve(config.webDistDir, 'index.html'))) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html')
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '资源不存在' } })
  })

  // Worker lifecycle is tied to the app: closing Fastify stops the in-process worker.
  app.addHook('onClose', async () => {
    await worker.stop()
  })

  if (options.startWorker ?? config.workerEnabled) {
    worker.start()
  }
  runtimeLog.info('app.built', {
    serveWeb: distAvailable,
    worker: options.startWorker ?? config.workerEnabled,
    storage: config.storageDriver,
  })

  return { app, worker, runtimeLog, ai }
}

export type { FastifyRequest }
