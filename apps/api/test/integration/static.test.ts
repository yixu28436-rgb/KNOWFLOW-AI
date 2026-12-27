/**
 * Production-style static serving (SERVE_WEB=true): static assets, SPA fallback
 * for client-side routes, JSON 404 for unknown API routes and missing assets,
 * and no caching of authenticated API responses.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  TestClient,
  createTestApp,
  errorCode,
  header,
  json,
  type TestApp,
} from './helpers.ts'

let ctx: TestApp
let app: TestApp['app']
let webDir = ''

beforeAll(async () => {
  webDir = await mkdtemp(join(tmpdir(), 'kf-web-dist-'))
  await mkdir(join(webDir, 'assets'), { recursive: true })
  await writeFile(join(webDir, 'index.html'), '<!doctype html><html><head><title>KnowFlow AI</title></head><body><div id="root">SPA shell</div><script type="module" src="/assets/app.js"></script></body></html>')
  await writeFile(join(webDir, 'assets', 'app.js'), 'console.log("knowflow shell");')
  await writeFile(join(webDir, 'manifest.webmanifest'), '{"name":"KnowFlow AI"}')
  ctx = await createTestApp({ configOverrides: { serveWeb: true, webDistDir: webDir } })
  app = ctx.app
})

afterAll(async () => {
  await ctx.close()
  await rm(webDir, { recursive: true, force: true }).catch(() => undefined)
})

describe('static web serving and SPA fallback', () => {
  it('serves the built index, hashed assets and manifest without auth', async () => {
    const index = await app.inject({ method: 'GET', url: '/' })
    expect(index.statusCode).toBe(200)
    expect(header(index, 'content-type')).toContain('text/html')
    expect(index.body).toContain('SPA shell')
    expect(header(index, 'content-security-policy')).toContain("script-src 'self'")
    expect(header(index, 'x-content-type-options')).toBe('nosniff')
    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' })
    expect(asset.statusCode).toBe(200)
    expect(header(asset, 'content-type')).toContain('javascript')
    expect(asset.body).toContain('knowflow shell')
    const manifest = await app.inject({ method: 'GET', url: '/manifest.webmanifest' })
    expect(manifest.statusCode).toBe(200)
    expect(manifest.body).toContain('KnowFlow AI')
  })

  it('falls back to index.html for SPA routes but not for missing assets', async () => {
    for (const url of ['/documents', '/settings/models', '/review/123']) {
      const response = await app.inject({ method: 'GET', url })
      expect(response.statusCode, url).toBe(200)
      expect(header(response, 'content-type'), url).toContain('text/html')
      expect(response.body).toContain('SPA shell')
      expect(header(response, 'cache-control')).toBe('no-cache')
    }
    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing-abc123.js' })
    expect(missingAsset.statusCode).toBe(404)
    expect(errorCode(missingAsset)).toBe('NOT_FOUND')
    expect(header(missingAsset, 'content-type')).toContain('application/json')
    const missingManifest = await app.inject({ method: 'GET', url: '/missing.webmanifest' })
    expect(missingManifest.statusCode).toBe(404)
  })

  it('keeps API routes authoritative and returns JSON 404 for unknown API paths', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    expect(json(health)).toMatchObject({ status: 'ok' })
    // Unknown API path without auth is rejected by the auth hook...
    const unauth = await app.inject({ method: 'GET', url: '/api/does-not-exist' })
    expect(unauth.statusCode).toBe(401)
    // ...and with auth returns a JSON NOT_FOUND envelope, never the SPA shell.
    const client = new TestClient(app)
    await client.setupOwner()
    const unknown = await client.get('/api/does-not-exist')
    expect(unknown.statusCode).toBe(404)
    expect(errorCode(unknown)).toBe('NOT_FOUND')
    expect(header(unknown, 'content-type')).toContain('application/json')
    expect(unknown.body).not.toContain('SPA shell')
    // API JSON responses are not cached; file streaming keeps its private cache header.
    const status = await client.get('/api/auth/status')
    expect(header(status, 'cache-control')).toBe('no-store')
    // API routes are not swallowed by the static wildcard.
    const docs = await client.get('/api/documents')
    expect(docs.statusCode).toBe(200)
    expect(json(docs)).toMatchObject({ items: [], total: 0, page: 1, pageSize: 20 })
  })
})
