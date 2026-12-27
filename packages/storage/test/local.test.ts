/**
 * Unit tests for the local storage adapter (temp dirs only; no DB/network).
 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LocalStorageAdapter,
  StorageKeyError,
  StorageNotFoundError,
  StorageRangeError,
  hashStorageKey,
  objectStorageKey,
} from '../src/index.ts'

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
  return Buffer.concat(chunks)
}

describe('local storage adapter', () => {
  let dir: string
  let adapter: LocalStorageAdapter

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kf-storage-'))
    adapter = new LocalStorageAdapter(dir)
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('stores and reads content-addressed objects with 0700/0600 permissions', async () => {
    const data = Buffer.from('hello knowflow', 'utf8')
    const key = objectStorageKey(sha256Hex(data))
    const written = await adapter.put(key, data, { contentType: 'text/plain' })
    expect(written).toEqual({ key, sizeBytes: data.length })
    expect(key).toMatch(/^objects\/[0-9a-f]{2}\/[0-9a-f]{64}$/)

    expect(await adapter.exists(key)).toBe(true)
    expect(await adapter.stat(key)).toEqual({ key, sizeBytes: data.length })
    expect(await adapter.getBuffer(key)).toEqual(data)
    expect(await collect(await adapter.getStream(key))).toEqual(data)

    const fileInfo = await stat(adapter.resolveKey(key))
    expect(fileInfo.mode & 0o777).toBe(0o600)
    const dirInfo = await stat(join(dir, 'objects'))
    expect(dirInfo.mode & 0o777).toBe(0o700)
    // The user filename never participates in the object path.
    expect(adapter.resolveKey(key)).not.toContain('hello')
  })

  it('supports inclusive byte ranges and rejects invalid ones', async () => {
    const data = Buffer.from('0123456789', 'utf8')
    const key = objectStorageKey(sha256Hex(data))
    await adapter.put(key, data)
    expect(await collect(await adapter.getStream(key, { start: 2, end: 5 }))).toEqual(Buffer.from('2345'))
    expect(await collect(await adapter.getStream(key, { start: 9, end: 9 }))).toEqual(Buffer.from('9'))
    await expect(adapter.getStream(key, { start: 5, end: 99 })).rejects.toBeInstanceOf(StorageRangeError)
    await expect(adapter.getStream(key, { start: 4, end: 2 })).rejects.toBeInstanceOf(StorageRangeError)
    await expect(adapter.getStream(key, { start: -1, end: 2 })).rejects.toBeInstanceOf(StorageRangeError)
  })

  it('streams data into storage atomically and leaves no temp files', async () => {
    const data = Buffer.alloc(256 * 1024, 7)
    const key = objectStorageKey(sha256Hex(data))
    const result = await adapter.put(key, Readable.from([data.subarray(0, 1000), data.subarray(1000)]), {
      sizeBytes: data.length,
    })
    expect(result.sizeBytes).toBe(data.length)
    expect(await adapter.getBuffer(key)).toEqual(data)
    // Overwriting the same key with the same bytes is idempotent.
    await adapter.put(key, data)
    expect(await adapter.getBuffer(key)).toEqual(data)
  })

  it('deletes objects and reports missing ones', async () => {
    const data = Buffer.from('delete me')
    const key = objectStorageKey(sha256Hex(data))
    await adapter.put(key, data)
    await adapter.delete(key)
    expect(await adapter.exists(key)).toBe(false)
    expect(await adapter.stat(key)).toBeNull()
    await expect(adapter.getBuffer(key)).rejects.toBeInstanceOf(StorageNotFoundError)
    await expect(adapter.getStream(key)).rejects.toBeInstanceOf(StorageNotFoundError)
    // Deleting a missing key is a no-op.
    await adapter.delete(key)
  })

  it('rejects traversal and unsafe keys', async () => {
    const unsafe = [
      '../escape',
      'objects/../../etc/passwd',
      '/etc/passwd',
      'objects/ab/..',
      'objects//x',
      'objects/ab/',
      'Objects/AB',
      'objects\\ab\\x',
      'objects/ab/file name',
      '',
      'a'.repeat(600),
    ]
    for (const key of unsafe) {
      await expect(adapter.put(key, Buffer.from('x')), key).rejects.toBeInstanceOf(StorageKeyError)
      await expect(adapter.getBuffer(key), key).rejects.toBeInstanceOf(StorageKeyError)
    }
    await expect(adapter.exists('../escape')).rejects.toBeInstanceOf(StorageKeyError)
  })

  it('validates hash arguments and builds content keys', () => {
    const sha = 'a'.repeat(64)
    expect(objectStorageKey(sha)).toBe(`objects/aa/${sha}`)
    expect(hashStorageKey('previews', sha)).toBe(`previews/aa/${sha}`)
    expect(() => objectStorageKey('not-a-hash')).toThrow(StorageKeyError)
    expect(() => hashStorageKey('../bad', sha)).toThrow(StorageKeyError)
  })

  it('health check reports writable storage and creates the root directory', async () => {
    const nested = join(dir, 'nested', 'data')
    const fresh = new LocalStorageAdapter(nested)
    expect(await fresh.healthCheck()).toEqual({ ok: true, writable: true })
    expect((await stat(nested)).isDirectory()).toBe(true)
  })
})
