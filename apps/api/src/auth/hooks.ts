/**
 * Global request authentication, CSRF and origin checks for /api routes.
 *
 * - Session cookie `kf_session` resolves to a DB session; every /api route
 *   except health + auth status/setup/login requires it.
 * - Every mutating /api request needs `X-CSRF-Token` matching the `kf_csrf`
 *   cookie, and (when authenticated) the session's bound CSRF hash.
 * - If an Origin header is present it must be the request's own origin or a
 *   configured WEB_ORIGIN.
 * - API responses default to `Cache-Control: no-store`.
 */
import type { FastifyInstance } from 'fastify'
import type { AppConfig } from '../config.ts'
import type { DbPool } from '@knowflow/database'
import { AppError } from '../errors.ts'
import { safeEqual, hmacHex } from '../security/crypto.ts'
import { CSRF_COOKIE, SESSION_COOKIE, requestCookie } from './cookies.ts'
import { findSessionByToken } from './service.ts'

export const PUBLIC_API_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/health',
  'GET /api/auth/status',
  'POST /api/auth/setup',
  'POST /api/auth/login',
])

const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function apiPath(requestUrl: string): string {
  const index = requestUrl.indexOf('?')
  return index >= 0 ? requestUrl.slice(0, index) : requestUrl
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/')
}

export function allowedOriginsFor(request: { host: string }, config: AppConfig): Set<string> {
  const allowed = new Set<string>(config.webOrigin)
  const host = request.host.replace(/\/+$/, '')
  if (host) {
    allowed.add(`http://${host}`)
    allowed.add(`https://${host}`)
  }
  return allowed
}

export function checkOrigin(origin: string | undefined, request: { host: string }, config: AppConfig): void {
  if (!origin) return
  const allowed = allowedOriginsFor(request, config)
  if (!allowed.has(origin)) {
    throw new AppError('CSRF_FAILED', '请求来源不被允许')
  }
}

export type CsrfRequestLike = {
  headers: { cookie?: string; 'x-csrf-token'?: string | string[] }
  auth?: { csrfHash: string }
}

export function checkCsrf(request: CsrfRequestLike, config: AppConfig): void {
  const headerValue = request.headers['x-csrf-token']
  const header = Array.isArray(headerValue) ? headerValue[0] : headerValue
  const cookie = requestCookie(request, CSRF_COOKIE)
  if (!header || !cookie || !safeEqual(header, cookie)) {
    throw new AppError('CSRF_FAILED', '安全校验失败，请刷新页面后重试')
  }
  if (request.auth) {
    const hash = hmacHex(config.sessionSecret, header)
    if (!safeEqual(hash, request.auth.csrfHash)) {
      throw new AppError('CSRF_FAILED', '安全校验失败，请刷新页面后重试')
    }
  }
}

export function installAuthHooks(app: FastifyInstance, config: AppConfig, pool: DbPool): void {
  app.addHook('onRequest', async (request) => {
    const path = apiPath(request.url)
    if (!isApiPath(path)) return
    const sessionToken = requestCookie(request, SESSION_COOKIE)
    if (sessionToken) {
      const session = await findSessionByToken(pool, config.sessionSecret, sessionToken)
      if (session) {
        request.auth = {
          user: {
            id: session.id,
            username: session.username,
            role: 'owner',
            createdAt: new Date(session.created_at).toISOString(),
          },
          sessionId: session.session_id,
          csrfHash: session.csrf_hash,
        }
      }
    }
    const method = request.method.toUpperCase()
    if (MUTATING_METHODS.has(method)) {
      const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined
      checkOrigin(origin, request, config)
      checkCsrf(request, config)
    }
    const routeMethod = method === 'HEAD' ? 'GET' : method
    const isPublic = PUBLIC_API_ROUTES.has(`${routeMethod} ${path}`)
    if (!isPublic && !request.auth) {
      throw new AppError('UNAUTHENTICATED', '请先登录')
    }
  })

  // API responses must never be cached by browsers or shared proxies.
  app.addHook('onSend', async (request, reply, payload) => {
    if (isApiPath(apiPath(request.url)) && !reply.getHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store')
    }
    return payload
  })
}
