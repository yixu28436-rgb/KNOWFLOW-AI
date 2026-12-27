/**
 * Runtime configuration for the API. Loaded from environment variables
 * (repo-root `.env` is read when present; existing env vars win).
 * Never log the values of secrets (DB URL, encryption key, session secret).
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { APP_VERSION, DEFAULT_DEEPSEEK_BASE_URL } from '@knowflow/shared'
import { assertValidTimezone, findRepoRoot, loadRootEnv } from '@knowflow/database'
import type { S3StorageConfig } from '@knowflow/storage'

export type AppConfig = {
  appVersion: string
  nodeEnv: string
  isProduction: boolean
  host: string
  port: number
  webOrigin: string[]
  trustProxy: boolean
  databaseUrl: string
  appEncryptionKey: Buffer
  sessionSecret: string
  setupToken: string | null
  sessionTtlDays: number
  dataDir: string
  backupsDir: string
  tmpDir: string
  logsDir: string
  modelsDir: string
  ocrCacheDir: string
  storageDriver: 'local' | 's3'
  s3: S3StorageConfig | null
  serveWeb: boolean
  webDistDir: string
  workerEnabled: boolean
  workerConcurrency: number
  workerPollMs: number
  autoMigrate: boolean
  localEmbeddingEnabled: boolean
  logLevel: string
  maxUploadMb: number
  maxBatchFiles: number
  rateLimitDisabled: boolean
  authRateLimitMax: number
  timezone: string
  repoRoot: string
  defaultDeepSeekBaseUrl: string
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(`配置错误：${message}`)
    this.name = 'ConfigError'
  }
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback
  const normalized = value.trim().toLowerCase()
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true
  if (['false', '0', 'no', 'off'].includes(normalized)) return false
  return fallback
}

function parseIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) throw new ConfigError(`${name} 必须是整数`)
  if (parsed < min || parsed > max) throw new ConfigError(`${name} 必须在 ${min}–${max} 之间`)
  return parsed
}

function parseOrigins(raw: string | undefined): string[] {
  const list = (raw ?? 'http://localhost:5173')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  const origins: string[] = []
  for (const value of list) {
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw new ConfigError('WEB_ORIGIN 包含无效 URL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ConfigError('WEB_ORIGIN 只允许 http/https')
    }
    origins.push(parsed.origin)
  }
  if (origins.length === 0) throw new ConfigError('WEB_ORIGIN 不能为空')
  return origins
}

/** Decode the 32-byte AES master key from base64 (or base64url). */
export function decodeEncryptionKey(raw: string | undefined): Buffer {
  if (!raw || raw.trim() === '') throw new ConfigError('缺少 APP_ENCRYPTION_KEY（32 字节 base64）')
  const normalized = raw.trim().replace(/-/g, '+').replace(/_/g, '/')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) throw new ConfigError('APP_ENCRYPTION_KEY 必须是 base64 编码')
  const key = Buffer.from(normalized, 'base64')
  if (key.length !== 32) throw new ConfigError('APP_ENCRYPTION_KEY 解码后必须正好是 32 字节')
  return key
}

function resolveDataDir(raw: string | undefined, repoRoot: string): string {
  const value = (raw ?? './storage').trim() || './storage'
  return resolve(repoRoot, value)
}

function buildS3Config(): S3StorageConfig | null {
  const driver = (process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase()
  if (driver === 'local') return null
  if (driver !== 's3') throw new ConfigError('STORAGE_DRIVER 只支持 local 或 s3')
  const bucket = (process.env.S3_BUCKET ?? '').trim()
  if (!bucket) throw new ConfigError('STORAGE_DRIVER=s3 时必须配置 S3_BUCKET')
  const endpoint = (process.env.S3_ENDPOINT ?? '').trim()
  return {
    endpoint: endpoint || undefined,
    region: (process.env.S3_REGION ?? 'us-east-1').trim() || 'us-east-1',
    bucket,
    accessKeyId: (process.env.S3_ACCESS_KEY_ID ?? '').trim() || undefined,
    secretAccessKey: (process.env.S3_SECRET_ACCESS_KEY ?? '').trim() || undefined,
    forcePathStyle: parseBool(process.env.S3_FORCE_PATH_STYLE, Boolean(endpoint)),
  }
}

export function loadConfig(): AppConfig {
  loadRootEnv()
  const repoRoot = findRepoRoot()
  const nodeEnv = (process.env.NODE_ENV ?? 'development').trim() || 'development'
  const isProduction = nodeEnv === 'production'
  const databaseUrl = (process.env.DATABASE_URL ?? '').trim()
  if (!databaseUrl) throw new ConfigError('缺少 DATABASE_URL')
  const sessionSecret = (process.env.SESSION_SECRET ?? '').trim()
  if (sessionSecret.length < 16) throw new ConfigError('SESSION_SECRET 至少需要 16 个字符（建议 openssl rand -hex 32）')
  const appEncryptionKey = decodeEncryptionKey(process.env.APP_ENCRYPTION_KEY)
  const setupToken = (process.env.SETUP_TOKEN ?? '').trim() || null
  const storageDriver = ((process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase() === 's3' ? 's3' : 'local') as
    | 'local'
    | 's3'
  const s3 = buildS3Config()
  const dataDir = resolveDataDir(process.env.DATA_DIR, repoRoot)
  const repoRelative = (value: string): string => (value.startsWith('/') ? value : resolve(repoRoot, value))
  const host = (process.env.HOST ?? '127.0.0.1').trim() || '127.0.0.1'
  const port = parseIntEnv('PORT', 8787, 1, 65535)
  const timezone = assertValidTimezone((process.env.APP_TIMEZONE ?? 'Asia/Shanghai').trim() || 'Asia/Shanghai')
  const defaultWebDist = resolve(repoRoot, 'apps/web/dist')
  const webDistEnv = (process.env.WEB_DIST_DIR ?? '').trim()
  return {
    appVersion: APP_VERSION,
    nodeEnv,
    isProduction,
    host,
    port,
    webOrigin: parseOrigins(process.env.WEB_ORIGIN),
    trustProxy: parseBool(process.env.TRUST_PROXY, false),
    databaseUrl,
    appEncryptionKey,
    sessionSecret,
    setupToken,
    sessionTtlDays: 30,
    dataDir,
    backupsDir: resolve(dataDir, 'backups'),
    tmpDir: resolve(dataDir, 'tmp'),
    logsDir: resolve(dataDir, 'logs'),
    modelsDir: resolve(dataDir, 'models'),
    ocrCacheDir: resolve(dataDir, 'models', 'ocr'),
    storageDriver,
    s3,
    serveWeb: parseBool(process.env.SERVE_WEB, false),
    webDistDir: webDistEnv ? repoRelative(webDistEnv) : defaultWebDist,
    workerEnabled: parseBool(process.env.WORKER_ENABLED, true),
    workerConcurrency: parseIntEnv('WORKER_CONCURRENCY', 2, 1, 8),
    workerPollMs: parseIntEnv('WORKER_POLL_MS', 1000, 100, 60_000),
    autoMigrate: parseBool(process.env.AUTO_MIGRATE, true),
    localEmbeddingEnabled: parseBool(process.env.LOCAL_EMBEDDING_ENABLED, true),
    logLevel: (process.env.LOG_LEVEL ?? 'info').trim() || 'info',
    maxUploadMb: parseIntEnv('MAX_UPLOAD_MB', 100, 1, 2048),
    maxBatchFiles: parseIntEnv('MAX_BATCH_FILES', 20, 1, 200),
    // Rate limiting can only be disabled outside production.
    rateLimitDisabled: !isProduction && parseBool(process.env.RATE_LIMIT_DISABLED, false),
    authRateLimitMax: parseIntEnv('AUTH_RATE_LIMIT_MAX', 20, 1, 10_000),
    timezone,
    repoRoot,
    defaultDeepSeekBaseUrl: DEFAULT_DEEPSEEK_BASE_URL,
  }
}

/** True when the configured web dist directory contains an index.html. */
export function webDistAvailable(config: AppConfig): boolean {
  return existsSync(resolve(config.webDistDir, 'index.html'))
}
