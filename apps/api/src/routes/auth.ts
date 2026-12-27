/**
 * Auth routes: first-run status/setup, login, logout, change password.
 * Session cookie: kf_session (HttpOnly). CSRF cookie: kf_csrf + header.
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  changePasswordSchema,
  loginSchema,
  setupSchema,
  type User,
} from '@knowflow/shared'
import {
  ensureBuiltinEmbeddingModel,
  queryOne,
  withTransaction,
} from '@knowflow/database'
import type { ApiContext } from '../context.ts'
import { AppError, forbidden, validationError } from '../errors.ts'
import { parseBody } from '../http.ts'
import {
  clearAuthCookies,
  isPlausibleCsrfToken,
  requestCookie,
  setCsrfCookie,
  setSessionCookie,
  CSRF_COOKIE,
} from '../auth/cookies.ts'
import {
  countUsers,
  createSession,
  deleteOtherSessions,
  deleteSession,
  deleteExpiredSessions,
  findUserByUsername,
  findUserById,
  toUser,
  type UserRow,
} from '../auth/service.ts'
import {
  dummyPasswordVerify,
  generateCsrfToken,
  generateToken,
  hashPassword,
  hmacHex,
  isPrivateAddress,
  safeEqual,
  verifyPassword,
} from '../security/crypto.ts'
import { seedDefaultSettings, seedPresets } from '@knowflow/database'
import { writeAudit } from '../services/audit.ts'

type SetupRow = { id: string; username: string; role: string; created_at: Date | string }

function authUserRow(row: SetupRow): User {
  return { id: row.id, username: row.username, role: 'owner', createdAt: new Date(row.created_at).toISOString() }
}

function setupTokenMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false
  return safeEqual(expected, provided)
}

export function registerAuthRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { config, pool, runtimeLog } = ctx
  const authLimit = {
    max: config.rateLimitDisabled ? 1_000_000 : config.authRateLimitMax,
    timeWindow: 5 * 60 * 1000,
  }

  // GET /api/auth/status (public) — always issues/returns the current CSRF token.
  app.get('/api/auth/status', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const userCount = await countUsers(pool)
    const setupRequired = userCount === 0
    const setupTokenRequired = config.setupToken !== null
    // First-run setup is allowed from private/loopback addresses when no token
    // is configured; a configured token makes setup possible from anywhere.
    const setupAllowed = setupTokenRequired || isPrivateAddress(request.ip)
    const auth = request.auth
    let csrfToken: string | undefined
    const existing = requestCookie(request, CSRF_COOKIE)
    if (auth) {
      if (isPlausibleCsrfToken(existing) && safeEqual(hmacHex(config.sessionSecret, existing), auth.csrfHash)) {
        csrfToken = existing
      } else {
        csrfToken = generateCsrfToken()
        await pool.query('UPDATE sessions SET csrf_hash = $2 WHERE id = $1', [auth.sessionId, hmacHex(config.sessionSecret, csrfToken)])
      }
    } else {
      csrfToken = isPlausibleCsrfToken(existing) ? existing : generateCsrfToken()
    }
    setCsrfCookie(reply, request, config, csrfToken)
    return {
      setupRequired,
      setupAllowed,
      setupTokenRequired,
      authenticated: Boolean(auth),
      user: auth ? auth.user : null,
      csrfToken,
      version: config.appVersion,
    }
  })

  // POST /api/auth/setup (public, CSRF required) — create the single owner account.
  app.post('/api/auth/setup', { config: { rateLimit: authLimit } }, async (request, reply) => {
    const body = parseBody(setupSchema, request.body)
    if (config.setupToken) {
      if (!setupTokenMatches(config.setupToken, body.setupToken)) {
        throw forbidden('初始化令牌不正确')
      }
    } else if (!isPrivateAddress(request.ip)) {
      throw forbidden('首次初始化仅允许从本机或内网访问；如需远程初始化，请先配置 SETUP_TOKEN')
    }
    const passwordHash = await hashPassword(body.password)
    const sessionToken = generateToken()
    const csrfToken = generateCsrfToken()
    const user = await withTransaction(pool, async (client) => {
      // Serialise concurrent first-run setup attempts.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('knowflow:setup'))")
      const existing = await queryOne<{ count: string }>(client, 'SELECT count(*)::text AS count FROM users')
      if (existing && Number(existing.count) > 0) {
        throw new AppError('CONFLICT', '系统已初始化，请直接登录')
      }
      const id = randomUUID()
      const inserted = await client.query<SetupRow>(
        `INSERT INTO users (id, username, password_hash, role) VALUES ($1, $2, $3, 'owner')
         RETURNING id, username, role, created_at`,
        [id, body.username, passwordHash],
      )
      const row = inserted.rows[0]
      if (!row) throw new Error('用户创建失败')
      // Ensure seeded taxonomy/settings/model exist even if seeding CLI was skipped.
      await seedPresets(client)
      await seedDefaultSettings(client)
      await ensureBuiltinEmbeddingModel(client, { localEmbeddingEnabled: config.localEmbeddingEnabled })
      await createSession(client, {
        userId: row.id,
        token: sessionToken,
        csrfToken,
        sessionSecret: config.sessionSecret,
        ttlDays: config.sessionTtlDays,
        userAgent: request.headers['user-agent'] ?? null,
        ip: request.ip,
      })
      return authUserRow(row)
    })
    setSessionCookie(reply, request, config, sessionToken)
    setCsrfCookie(reply, request, config, csrfToken)
    await writeAudit(pool, { userId: user.id, action: 'auth.setup', entityType: 'user', entityId: user.id }, runtimeLog)
    runtimeLog.info('auth.setup', { userId: user.id })
    return { user, csrfToken }
  })

  // POST /api/auth/login (public, CSRF required, rate limited)
  app.post('/api/auth/login', { config: { rateLimit: authLimit } }, async (request, reply) => {
    const body = parseBody(loginSchema, request.body)
    const row = await findUserByUsername(pool, body.username)
    let valid = false
    if (row) valid = await verifyPassword(row.password_hash, body.password)
    else await dummyPasswordVerify(body.password)
    if (!row || !valid) {
      await writeAudit(pool, { action: 'auth.login_failed', metadata: { reason: 'invalid_credentials' } }, runtimeLog)
      throw new AppError('UNAUTHENTICATED', '用户名或密码错误')
    }
    const sessionToken = generateToken()
    const csrfToken = generateCsrfToken()
    await createSession(pool, {
      userId: row.id,
      token: sessionToken,
      csrfToken,
      sessionSecret: config.sessionSecret,
      ttlDays: config.sessionTtlDays,
      userAgent: request.headers['user-agent'] ?? null,
      ip: request.ip,
    })
    await deleteExpiredSessions(pool).catch(() => undefined)
    setSessionCookie(reply, request, config, sessionToken)
    setCsrfCookie(reply, request, config, csrfToken)
    await writeAudit(pool, { userId: row.id, action: 'auth.login', entityType: 'user', entityId: row.id }, runtimeLog)
    runtimeLog.info('auth.login', { userId: row.id })
    return { user: toUser(row), csrfToken }
  })

  // POST /api/auth/logout (auth + CSRF)
  app.post('/api/auth/logout', async (request, reply) => {
    const auth = request.auth
    if (!auth) throw new AppError('UNAUTHENTICATED')
    await deleteSession(pool, auth.sessionId)
    clearAuthCookies(reply, request, config)
    await writeAudit(pool, { userId: auth.user.id, action: 'auth.logout', entityType: 'user', entityId: auth.user.id }, runtimeLog)
    return { ok: true }
  })

  // POST /api/auth/change-password (auth + CSRF, rate limited)
  app.post('/api/auth/change-password', { config: { rateLimit: authLimit } }, async (request, reply) => {
    const auth = request.auth
    if (!auth) throw new AppError('UNAUTHENTICATED')
    const body = parseBody(changePasswordSchema, request.body)
    const row = await findUserById(pool, auth.user.id)
    if (!row) throw new AppError('UNAUTHENTICATED')
    const currentValid = await verifyPassword(row.password_hash, body.currentPassword)
    if (!currentValid) throw validationError('当前密码不正确', [{ path: 'currentPassword', message: '当前密码不正确' }])
    const newHash = await hashPassword(body.newPassword)
    const newCsrf = generateCsrfToken()
    const revoked = await withTransaction(pool, async (client) => {
      await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [auth.user.id, newHash])
      const otherCount = await deleteOtherSessions(client, auth.user.id, auth.sessionId)
      await client.query('UPDATE sessions SET csrf_hash = $2 WHERE id = $1', [auth.sessionId, hmacHex(config.sessionSecret, newCsrf)])
      return otherCount
    })
    setCsrfCookie(reply, request, config, newCsrf)
    await writeAudit(
      pool,
      { userId: auth.user.id, action: 'auth.password_change', entityType: 'user', entityId: auth.user.id, metadata: { otherSessionsRevoked: revoked } },
      runtimeLog,
    )
    runtimeLog.info('auth.password_changed', { userId: auth.user.id, otherSessionsRevoked: revoked })
    return { ok: true, csrfToken: newCsrf }
  })
}

export type { UserRow }
