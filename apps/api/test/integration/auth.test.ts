/**
 * Integration tests: first-run setup, login/logout, sessions, CSRF (cookie +
 * header + session binding), Origin checks, password change and rate limiting.
 * Runs against the real knowflow_test database and a temp DATA_DIR.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  TEST_OWNER,
  TestClient,
  createTestApp,
  errorCode,
  header,
  json,
  type TestApp,
} from './helpers.ts'

let ctx: TestApp
let app: TestApp['app']

beforeAll(async () => {
  ctx = await createTestApp()
  app = ctx.app
})

afterAll(async () => {
  await ctx.close()
})

describe('first-run status and auth protection', () => {
  it('GET /api/health is public and reports DB status', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' })
    expect(response.statusCode).toBe(200)
    const body = json(response)
    expect(body).toMatchObject({ status: 'ok', database: 'ok', version: '0.1.0' })
    expect(typeof body.time).toBe('string')
    expect(response.body).not.toContain('postgres')
  })

  it('GET /api/auth/status always returns 200 with a CSRF token and cookie', async () => {
    const client = new TestClient(app)
    const status = await client.status()
    expect(status).toMatchObject({
      setupRequired: true,
      setupAllowed: true,
      setupTokenRequired: false,
      authenticated: false,
      user: null,
      version: '0.1.0',
    })
    expect(status.csrfToken).toMatch(/^[0-9a-f]{64}$/)
    expect(client.cookies.get('kf_csrf')).toBe(status.csrfToken)
    const raw = await app.inject({ method: 'GET', url: '/api/auth/status' })
    const setCookie = (raw.headers['set-cookie'] ?? '') as string | string[]
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie]
    expect(cookies.join(';')).toContain('kf_csrf=')
    expect(cookies.join(';')).not.toContain('HttpOnly')
    // Security headers present on API responses.
    const csp = header(raw, 'content-security-policy')
    expect(csp).toContain("frame-ancestors 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(header(raw, 'x-content-type-options')).toBe('nosniff')
  })

  it('requires auth for protected endpoints and returns the error envelope', async () => {
    const client = new TestClient(app)
    const response = await client.get('/api/documents')
    expect(response.statusCode).toBe(401)
    expect(json(response)).toMatchObject({ error: { code: 'UNAUTHENTICATED', message: expect.any(String) } })
    const folders = await client.get('/api/folders')
    expect(folders.statusCode).toBe(401)
    const noCsrf = await client.post('/api/folders', { name: 'x' })
    expect(noCsrf.statusCode).toBe(403)
    expect(errorCode(noCsrf)).toBe('CSRF_FAILED')
  })

  it('blocks setup from a public address when no SETUP_TOKEN is configured', async () => {
    const raw = await app.inject({ method: 'GET', url: '/api/auth/status', remoteAddress: '8.8.8.8' })
    const status = json<{ setupRequired: boolean; setupAllowed: boolean; csrfToken: string }>(raw)
    expect(status.setupRequired).toBe(true)
    expect(status.setupAllowed).toBe(false)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      remoteAddress: '8.8.8.8',
      headers: {
        'x-csrf-token': status.csrfToken,
        cookie: `kf_csrf=${status.csrfToken}`,
      },
      payload: { username: 'owner', password: TEST_OWNER.password },
    })
    expect(setup.statusCode).toBe(403)
    expect(errorCode(setup)).toBe('FORBIDDEN')
  })
})

describe('first-run setup', () => {
  it('requires CSRF, validates the body and creates the single owner', async () => {
    const client = new TestClient(app)
    await client.status()
    // Missing CSRF header → 403.
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      headers: { cookie: `kf_csrf=${client.csrfToken}` },
      payload: { username: 'owner', password: TEST_OWNER.password },
    })
    expect(noCsrf.statusCode).toBe(403)
    expect(errorCode(noCsrf)).toBe('CSRF_FAILED')
    // Validation error with safe details.
    const bad = await client.post('/api/auth/setup', { username: 'ab', password: 'short' })
    expect(bad.statusCode).toBe(400)
    const badBody = json<{ error: { code: string; details: { path: string }[] } }>(bad)
    expect(badBody.error.code).toBe('VALIDATION_ERROR')
    expect(badBody.error.details.length).toBeGreaterThan(0)
    expect(bad.body).not.toContain(TEST_OWNER.password)
    // Successful setup.
    const preSetupCsrf = client.csrfToken
    const ok = await client.post('/api/auth/setup', TEST_OWNER)
    expect(ok.statusCode).toBe(200)
    const body = json<{ user: { id: string; username: string; role: string; createdAt: string }; csrfToken: string }>(ok)
    expect(body.user).toMatchObject({ username: TEST_OWNER.username, role: 'owner' })
    expect(body.csrfToken).toMatch(/^[0-9a-f]{64}$/)
    expect(body.csrfToken).not.toBe(preSetupCsrf) // rotated on setup
    expect(client.cookies.get('kf_session')).toMatch(/^[A-Za-z0-9_-]{20,}$/)
    const setCookie = (ok.headers['set-cookie'] ?? []) as string | string[]
    const sessionCookie = (Array.isArray(setCookie) ? setCookie : [setCookie]).find((value) => value.startsWith('kf_session='))
    expect(sessionCookie).toContain('HttpOnly')
    expect(sessionCookie).toContain('SameSite=Lax')
    expect(sessionCookie).toContain('Path=/')
    // Password hash is never exposed or stored in plaintext.
    const row = await ctx.pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE username = $1', [TEST_OWNER.username])
    expect(row.rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true)
    expect(ok.body).not.toContain('argon2')
    // Status now shows the authenticated user.
    const status = await client.status()
    expect(status.authenticated).toBe(true)
    expect(status.setupRequired).toBe(false)
    expect(status.user?.username).toBe(TEST_OWNER.username)
  })

  it('rejects a second setup attempt with 409', async () => {
    const client = new TestClient(app)
    await client.status()
    const again = await client.post('/api/auth/setup', { username: 'other', password: 'another-strong-password' })
    expect(again.statusCode).toBe(409)
    expect(errorCode(again)).toBe('CONFLICT')
    const users = await ctx.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM users')
    expect(Number(users.rows[0]?.count)).toBe(1)
  })

  it('seeds the 27 preset collections on setup', async () => {
    const response = await new TestClient(app).get('/api/collections')
    expect(response.statusCode).toBe(401) // still protected
    const client = new TestClient(app)
    await client.login()
    const list = await client.get('/api/collections')
    expect(list.statusCode).toBe(200)
    const body = json<{ items: { name: string; parentId: string | null; isSystem: boolean }[] }>(list)
    expect(body.items).toHaveLength(27)
    expect(body.items.filter((item) => item.parentId === null)).toHaveLength(5)
    expect(body.items.every((item) => item.isSystem)).toBe(true)
    expect(body.items.map((item) => item.name)).toContain('AI Agent')
  })
})

describe('login and logout', () => {
  it('rejects wrong credentials with a generic 401 and accepts correct ones', async () => {
    const client = new TestClient(app)
    await client.status()
    const wrong = await client.post('/api/auth/login', { username: TEST_OWNER.username, password: 'wrong-password-123' })
    expect(wrong.statusCode).toBe(401)
    expect(errorCode(wrong)).toBe('UNAUTHENTICATED')
    expect(wrong.body).not.toContain('用户名不存在')
    const unknown = await client.post('/api/auth/login', { username: 'nobody-here', password: 'whatever-password' })
    expect(unknown.statusCode).toBe(401)
    const ok = await client.login()
    expect(ok.statusCode).toBe(200)
    const body = json<{ user: { username: string }; csrfToken: string }>(ok)
    expect(body.user.username).toBe(TEST_OWNER.username)
    expect(body.csrfToken).toMatch(/^[0-9a-f]{64}$/)
    expect(client.cookies.get('kf_session')).toBeTruthy()
    // Session cookie is not readable by JS; CSRF cookie is.
    const status = await client.status()
    expect(status.authenticated).toBe(true)
    // Audit log contains login events without credentials.
    const audit = await client.get('/api/system/audit?limit=50')
    const actions = json<{ items: { action: string; metadata: Record<string, unknown> }[] }>(audit).items.map((item) => item.action)
    expect(actions).toContain('auth.login')
    expect(actions).toContain('auth.setup')
    expect(audit.body).not.toContain(TEST_OWNER.password)
  })

  it('logout requires auth and invalidates the session', async () => {
    const anonymous = new TestClient(app)
    await anonymous.status()
    const logout = await anonymous.post('/api/auth/logout')
    expect(logout.statusCode).toBe(401)
    expect(errorCode(logout)).toBe('UNAUTHENTICATED')
  })
})

describe('CSRF and origin enforcement', () => {
  let client: TestClient
  beforeAll(async () => {
    client = new TestClient(app)
    await client.login()
  })

  it('accepts a valid CSRF header and configured / same-host origins', async () => {
    const ok = await client.post('/api/folders', { name: 'CSRF 测试' })
    expect(ok.statusCode).toBe(200)
    const webOrigin = await client.request('POST', '/api/folders', {
      payload: { name: '来自前端开发源' },
      headers: { origin: 'http://localhost:5173' },
    })
    expect(webOrigin.statusCode).toBe(200)
    const sameHost = await client.request('POST', '/api/folders', {
      payload: { name: '同源请求' },
      headers: { origin: 'http://localhost:80' },
    })
    expect(sameHost.statusCode).toBe(200)
  })

  it('rejects missing, mismatched and stale CSRF tokens', async () => {
    const cookie = [...client.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
    const missing = await app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: { cookie },
      payload: { name: 'no-header' },
    })
    expect(missing.statusCode).toBe(403)
    expect(errorCode(missing)).toBe('CSRF_FAILED')
    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: { cookie, 'x-csrf-token': 'f'.repeat(64) },
      payload: { name: 'wrong-header' },
    })
    expect(mismatch.statusCode).toBe(403)
    expect(errorCode(mismatch)).toBe('CSRF_FAILED')
    const noCookie = await app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: { cookie: `kf_session=${client.cookies.get('kf_session')}`, 'x-csrf-token': client.csrfToken },
      payload: { name: 'no-csrf-cookie' },
    })
    expect(noCookie.statusCode).toBe(403)
    expect(errorCode(noCookie)).toBe('CSRF_FAILED')
  })

  it('rejects a foreign Origin even with a valid CSRF token', async () => {
    const response = await client.request('POST', '/api/folders', {
      payload: { name: 'evil' },
      headers: { origin: 'http://evil.example' },
    })
    expect(response.statusCode).toBe(403)
    expect(errorCode(response)).toBe('CSRF_FAILED')
  })
})

describe('password change and session revocation', () => {
  it('revokes other sessions, rotates CSRF and keeps the current session', async () => {
    const clientA = new TestClient(app)
    await clientA.login()
    const clientB = new TestClient(app)
    await clientB.login()
    expect((await clientB.get('/api/folders')).statusCode).toBe(200)

    const wrong = await clientA.post('/api/auth/change-password', { currentPassword: 'not-the-password', newPassword: 'new-strong-password-42' })
    expect(wrong.statusCode).toBe(400)
    expect(errorCode(wrong)).toBe('VALIDATION_ERROR')

    const oldCsrf = clientA.csrfToken
    const changed = await clientA.post('/api/auth/change-password', { currentPassword: TEST_OWNER.password, newPassword: 'new-strong-password-42' })
    expect(changed.statusCode).toBe(200)
    const body = json<{ ok: boolean; csrfToken: string }>(changed)
    expect(body.ok).toBe(true)
    expect(body.csrfToken).not.toBe(oldCsrf)
    expect(clientA.csrfToken).toBe(body.csrfToken)

    // Other sessions are revoked.
    const revoked = await clientB.get('/api/folders')
    expect(revoked.statusCode).toBe(401)
    // Current session works with the rotated CSRF token.
    expect((await clientA.post('/api/folders', { name: '改密后' })).statusCode).toBe(200)
    // The old CSRF token is no longer accepted.
    const stale = await app.inject({
      method: 'POST',
      url: '/api/folders',
      headers: {
        cookie: [...clientA.cookies.entries()].filter(([name]) => name !== 'kf_csrf').map(([name, value]) => `${name}=${value}`).concat(`kf_csrf=${oldCsrf}`).join('; '),
        'x-csrf-token': oldCsrf,
      },
      payload: { name: 'stale' },
    })
    expect(stale.statusCode).toBe(403)
    expect(errorCode(stale)).toBe('CSRF_FAILED')
    // Old password no longer works; new one does.
    const oldLogin = await new TestClient(app).login(TEST_OWNER.username, TEST_OWNER.password)
    expect(oldLogin.statusCode).toBe(401)
    const newLogin = await new TestClient(app).login(TEST_OWNER.username, 'new-strong-password-42')
    expect(newLogin.statusCode).toBe(200)

    // Logout invalidates the current session and clears cookies.
    const logout = await clientA.post('/api/auth/logout')
    expect(logout.statusCode).toBe(200)
    expect(json(logout)).toEqual({ ok: true })
    expect((await clientA.get('/api/folders')).statusCode).toBe(401)
    const after = await clientA.status()
    expect(after.authenticated).toBe(false)
    expect(after.user).toBeNull()
  })
})

describe('auth rate limiting', () => {
  it('returns 429 RATE_LIMITED after too many login attempts', async () => {
    // Build a second app on the same DB with rate limiting enabled (3 per window for auth).
    const limited = await createTestApp({ configOverrides: { rateLimitDisabled: false, authRateLimitMax: 2 }, seed: false })
    try {
      const setupClient = new TestClient(limited.app)
      await setupClient.status()
      const setup = await setupClient.post('/api/auth/setup', TEST_OWNER)
      expect(setup.statusCode).toBe(200)
      const attacker = new TestClient(limited.app)
      await attacker.status()
      const codes: number[] = []
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const response = await attacker.post('/api/auth/login', { username: 'owner', password: 'wrong-password-xx' })
        codes.push(response.statusCode)
        if (response.statusCode === 429) {
          expect(errorCode(response)).toBe('RATE_LIMITED')
          expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'RATE_LIMITED' } })
          break
        }
      }
      expect(codes).toContain(401)
      expect(codes).toContain(429)
    } finally {
      await limited.close()
    }
  })
})
