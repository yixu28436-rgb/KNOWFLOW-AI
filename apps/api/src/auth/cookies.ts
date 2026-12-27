/**
 * Cookie helpers: session (HttpOnly) and CSRF (readable) cookies, plus manual
 * cookie-header parsing (independent of hook ordering).
 */
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { AppConfig } from '../config.ts'
import { isLoopbackHost } from '../security/crypto.ts'

export const SESSION_COOKIE = 'kf_session'
export const CSRF_COOKIE = 'kf_csrf'

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!header) return cookies
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const name = part.slice(0, index).trim()
    const raw = part.slice(index + 1).trim()
    if (!name) continue
    try {
      cookies[name] = decodeURIComponent(raw)
    } catch {
      cookies[name] = raw
    }
  }
  return cookies
}

export function requestCookie(request: { headers: { cookie?: string } }, name: string): string | undefined {
  return parseCookieHeader(request.headers.cookie)[name]
}

/**
 * Decide the Secure cookie flag. Contract: Secure over HTTPS. In production we
 * also require Secure on non-loopback hosts, while plain HTTP on localhost
 * (docker/dev) keeps working. `trustProxy` lets X-Forwarded-Proto drive this.
 */
export function shouldUseSecureCookie(request: FastifyRequest, config: AppConfig): boolean {
  if (request.protocol === 'https') return true
  if (config.isProduction && !isLoopbackHost(request.hostname)) return true
  return false
}

const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60

export function setSessionCookie(reply: FastifyReply, request: FastifyRequest, config: AppConfig, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: shouldUseSecureCookie(request, config),
    maxAge: config.sessionTtlDays * 24 * 60 * 60,
  })
}

export function setCsrfCookie(reply: FastifyReply, request: FastifyRequest, config: AppConfig, token: string): void {
  reply.setCookie(CSRF_COOKIE, token, {
    httpOnly: false,
    sameSite: 'lax',
    path: '/',
    secure: shouldUseSecureCookie(request, config),
    maxAge: config.sessionTtlDays * 24 * 60 * 60,
  })
}

export function clearAuthCookies(reply: FastifyReply, request: FastifyRequest, config: AppConfig): void {
  const secure = shouldUseSecureCookie(request, config)
  reply.clearCookie(SESSION_COOKIE, { path: '/', secure, sameSite: 'lax', httpOnly: true })
  reply.clearCookie(CSRF_COOKIE, { path: '/', secure, sameSite: 'lax', httpOnly: false })
}

/** True for a plausible CSRF token value (hex/base64url, 32–128 chars). */
export function isPlausibleCsrfToken(value: string | undefined | null): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value)
}

export { THIRTY_DAYS_SECONDS }
