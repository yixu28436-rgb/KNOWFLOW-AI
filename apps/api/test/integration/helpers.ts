/**
 * Integration test harness: real PostgreSQL (`knowflow_test` only), temp data
 * dirs, Fastify app.inject, manual multipart bodies. Never touches the dev DB.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import type { AuthStatus } from '@knowflow/shared'
import {
  createPool,
  loadRootEnv,
  resetTestDatabase,
  runMigrations,
  seedDatabase,
} from '@knowflow/database'
import type { DbPool } from '@knowflow/database'
import { createStorageAdapter } from '@knowflow/storage'
import type { StorageAdapter } from '@knowflow/storage'
import { loadConfig } from '../../src/config.ts'
import type { AppConfig } from '../../src/config.ts'
import { buildApp } from '../../src/app.ts'
import type { JobWorker } from '../../src/jobs/worker.ts'
import type { RuntimeLog } from '../../src/logger.ts'
import type { AiRuntime } from '../../src/ai/types.ts'

// Generated once per test process; exported so CLI child processes can reuse them.
export const TEST_APP_ENCRYPTION_KEY = randomBytes(32).toString('base64')
export const TEST_SESSION_SECRET = randomBytes(32).toString('hex')
export const TEST_OWNER = { username: 'owner', password: 'correct-horse-battery-staple' }

export function testDatabaseUrl(): string {
  loadRootEnv()
  const url = (process.env.TEST_DATABASE_URL ?? '').trim()
  if (!url) throw new Error('Integration tests need TEST_DATABASE_URL (set env or repo-root .env)')
  let databaseName: string
  try {
    databaseName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''))
  } catch {
    throw new Error('TEST_DATABASE_URL 无法解析')
  }
  if (!/test|e2e/i.test(databaseName)) {
    throw new Error(`拒绝在非测试数据库 "${databaseName}" 上运行集成测试（名称必须包含 test/e2e）`)
  }
  return url
}

/** Set the process env used by loadConfig for test apps. */
export function prepareTestEnv(dataDir: string, extra: Record<string, string> = {}): void {
  loadRootEnv()
  const testUrl = testDatabaseUrl()
  process.env.DATABASE_URL = testUrl
  process.env.TEST_DATABASE_URL = testUrl
  process.env.APP_ENCRYPTION_KEY = TEST_APP_ENCRYPTION_KEY
  process.env.SESSION_SECRET = TEST_SESSION_SECRET
  process.env.NODE_ENV = 'test'
  process.env.LOG_LEVEL = 'silent'
  process.env.SERVE_WEB = 'false'
  process.env.WORKER_ENABLED = 'false'
  process.env.AUTO_MIGRATE = 'false'
  process.env.RATE_LIMIT_DISABLED = 'true'
  process.env.LOCAL_EMBEDDING_ENABLED = 'false'
  process.env.TRUST_PROXY = 'false'
  process.env.MAX_UPLOAD_MB = '2'
  process.env.MAX_BATCH_FILES = '3'
  process.env.DATA_DIR = dataDir
  delete process.env.WEB_ORIGIN
  process.env.WEB_ORIGIN = 'http://localhost:5173'
  for (const [key, value] of Object.entries(extra)) process.env[key] = value
}

export type TestAppOptions = {
  configOverrides?: Partial<AppConfig>
  extraEnv?: Record<string, string>
  seed?: boolean
}

export type TestApp = {
  app: FastifyInstance
  worker: JobWorker
  pool: DbPool
  config: AppConfig
  storage: StorageAdapter
  runtimeLog: RuntimeLog
  ai: AiRuntime
  dataDir: string
  close: () => Promise<void>
}

/** Build a test app against a freshly reset + seeded test DB and a temp DATA_DIR. */
export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const dataDir = await mkdtemp(join(tmpdir(), 'kf-api-test-'))
  prepareTestEnv(dataDir, options.extraEnv)
  const testUrl = testDatabaseUrl()
  const config: AppConfig = { ...loadConfig(), ...(options.configOverrides ?? {}) }
  await runMigrations(testUrl)
  const pool = createPool(testUrl, { timezone: config.timezone, max: 6, applicationName: 'knowflow-test' })
  await resetTestDatabase(pool, testUrl, 'true')
  if (options.seed !== false) {
    await seedDatabase(pool, { localEmbeddingEnabled: false })
  }
  const storage = await createStorageAdapter({ driver: 'local', dataDir: config.dataDir })
  const built = await buildApp({ config, pool, storage, startWorker: false })
  return {
    app: built.app,
    worker: built.worker,
    pool,
    config,
    storage,
    runtimeLog: built.runtimeLog,
    ai: built.ai,
    dataDir,
    close: async () => {
      await built.app.close().catch(() => undefined)
      await pool.end().catch(() => undefined)
      await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    },
  }
}

function cookieHeaderValue(setCookie: string | string[] | undefined): string[] {
  if (!setCookie) return []
  return Array.isArray(setCookie) ? setCookie : [setCookie]
}

function firstHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

/**
 * Cookie/CSRF-aware inject client. Uses the app's real cookies and the
 * `X-CSRF-Token` header exactly like the browser client.
 */
export class TestClient {
  readonly cookies = new Map<string, string>()
  csrfToken = ''
  private readonly app: FastifyInstance

  constructor(app: FastifyInstance) {
    this.app = app
  }

  private absorb(response: LightMyRequestResponse): void {
    for (const raw of cookieHeaderValue(response.headers['set-cookie'] as string | string[] | undefined)) {
      const pair = raw.split(';')[0] ?? ''
      const index = pair.indexOf('=')
      if (index <= 0) continue
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (value === '') this.cookies.delete(name)
      else this.cookies.set(name, value)
      if (name === 'kf_csrf' && value) this.csrfToken = value
    }
    const body = (() => {
      try {
        return response.json() as { csrfToken?: unknown }
      } catch {
        return {}
      }
    })()
    if (typeof body.csrfToken === 'string' && body.csrfToken) this.csrfToken = body.csrfToken
  }

  private headers(method: string, extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...extra }
    const cookie = [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
    if (cookie) headers.cookie = cookie
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase()) && this.csrfToken) {
      headers['x-csrf-token'] = this.csrfToken
    }
    return headers
  }

  async request(
    method: string,
    url: string,
    options: { payload?: unknown; headers?: Record<string, string>; rawBody?: Buffer | string; absorb?: boolean } = {},
  ): Promise<LightMyRequestResponse> {
    const headers = this.headers(method, options.headers)
    let payload: unknown
    if (options.rawBody !== undefined) payload = options.rawBody
    else if (options.payload !== undefined) {
      payload = options.payload
      headers['content-type'] = headers['content-type'] ?? 'application/json'
    }
    const response = await this.app.inject({ method: method as 'GET', url, headers, payload: payload as never })
    if (options.absorb !== false) this.absorb(response)
    return response
  }

  get(url: string): Promise<LightMyRequestResponse> {
    return this.request('GET', url)
  }

  post(url: string, payload?: unknown): Promise<LightMyRequestResponse> {
    return this.request('POST', url, { payload: payload ?? {} })
  }

  patch(url: string, payload: unknown): Promise<LightMyRequestResponse> {
    return this.request('PATCH', url, { payload })
  }

  delete(url: string, payload?: unknown): Promise<LightMyRequestResponse> {
    return this.request('DELETE', url, payload === undefined ? {} : { payload })
  }

  /** GET /api/auth/status: sets CSRF cookie and returns the status body. */
  async status(): Promise<AuthStatus> {
    // Send existing cookies so the status reflects the current session.
    const response = await this.app.inject({ method: 'GET', url: '/api/auth/status', headers: this.headers('GET') })
    this.absorb(response)
    return response.json() as AuthStatus
  }

  async setupOwner(): Promise<AuthStatus> {
    await this.status()
    const response = await this.post('/api/auth/setup', TEST_OWNER)
    if (response.statusCode !== 200) throw new Error(`setup failed: ${response.statusCode} ${response.body}`)
    return (await this.status()) as AuthStatus
  }

  async login(username = TEST_OWNER.username, password = TEST_OWNER.password): Promise<LightMyRequestResponse> {
    await this.status()
    return this.post('/api/auth/login', { username, password })
  }

  /** Upload multipart files. */
  async upload(
    url: string,
    files: { filename: string; content: Buffer; field?: string }[],
    fields: Record<string, string> = {},
  ): Promise<LightMyRequestResponse> {
    const multipart = buildMultipart(files, fields)
    return this.request('POST', url, {
      rawBody: multipart.body,
      headers: { 'content-type': multipart.contentType },
    })
  }
}

export function buildMultipart(
  files: { filename: string; content: Buffer; field?: string; contentType?: string }[],
  fields: Record<string, string> = {},
): { body: Buffer; contentType: string } {
  const boundary = `----kf${randomUUID().replace(/-/g, '')}`
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'))
  }
  for (const file of files) {
    const field = file.field ?? 'files'
    const safeFilename = file.filename.replace(/["\r\n]/g, '_')
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${safeFilename}"\r\nContent-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
        'utf8',
      ),
    )
    chunks.push(file.content)
    chunks.push(Buffer.from('\r\n', 'utf8'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

export function json<T = Record<string, unknown>>(response: LightMyRequestResponse): T {
  try {
    return response.json() as T
  } catch {
    throw new Error(`响应不是 JSON（${response.statusCode}）: ${response.body.slice(0, 300)}`)
  }
}

export function errorCode(response: LightMyRequestResponse): string | undefined {
  try {
    return (response.json() as { error?: { code?: string } }).error?.code
  } catch {
    return undefined
  }
}

/** Read a response header as a plain string. */
export function header(response: LightMyRequestResponse, name: string): string {
  return firstHeader(response.headers[name] as string | string[] | undefined)
}

/** A minimal valid UTF-8 text file payload. */
export function textFixture(content: string): Buffer {
  return Buffer.from(content, 'utf8')
}
