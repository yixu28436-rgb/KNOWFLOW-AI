/**
 * Local filesystem storage adapter.
 *
 * Layout: `<dataDir>/objects/<sha[0:2]>/<sha256>` (keys come from the caller).
 * - Directories are created 0700, files are written 0600.
 * - Writes go to a same-directory temp file and are renamed into place so a
 *   crash cannot leave a partially written object at the final key.
 * - Keys are validated and resolved paths are checked to stay under dataDir;
 *   user filenames are never part of a path.
 */
import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, chmod, mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  StorageKeyError,
  StorageNotFoundError,
  StorageRangeError,
  assertSafeStorageKey,
} from './types.ts'
import type {
  ByteRange,
  StorageAdapter,
  StorageHealth,
  StorageObjectStat,
  StoragePutMeta,
} from './types.ts'

const DIR_MODE = 0o700
const FILE_MODE = 0o600

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT'
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly driver = 'local' as const
  readonly rootDir: string

  constructor(dataDir: string) {
    if (!dataDir || isAbsolute(dataDir) === false) {
      // Relative paths are resolved by the caller; accept them for tests but make absolute.
      this.rootDir = resolve(dataDir)
    } else {
      this.rootDir = resolve(dataDir)
    }
  }

  /** Resolve a safe key to an absolute path inside rootDir. */
  resolveKey(key: string): string {
    assertSafeStorageKey(key)
    const target = resolve(this.rootDir, key)
    const rel = relative(this.rootDir, target)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.startsWith(`..${sep}`)) {
      throw new StorageKeyError('存储键越界')
    }
    return target
  }

  private async ensureDir(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true, mode: DIR_MODE })
    // mkdir's mode does not tighten pre-existing directories; enforce it.
    try {
      await chmod(dir, DIR_MODE)
    } catch {
      // chmod may be unsupported on some filesystems; directory still exists.
    }
  }

  async put(
    key: string,
    data: Buffer | Uint8Array | Readable,
    _meta?: StoragePutMeta,
  ): Promise<{ key: string; sizeBytes: number }> {
    assertSafeStorageKey(key)
    const target = this.resolveKey(key)
    const dir = dirname(target)
    await this.ensureDir(dir)
    const tmpPath = `${target}.tmp-${randomBytes(8).toString('hex')}`
    try {
      if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
        await writeFile(tmpPath, data, { mode: FILE_MODE, flag: 'wx' })
      } else {
        const handle = await open(tmpPath, 'wx', FILE_MODE)
        try {
          await pipeline(data, handle.createWriteStream())
        } finally {
          await handle.close().catch(() => undefined)
        }
      }
      await chmod(tmpPath, FILE_MODE).catch(() => undefined)
      await rename(tmpPath, target)
      await chmod(target, FILE_MODE).catch(() => undefined)
      const info = await stat(target)
      return { key, sizeBytes: info.size }
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined)
      throw error
    }
  }

  async getStream(key: string, range?: ByteRange): Promise<Readable> {
    const target = this.resolveKey(key)
    let info
    try {
      info = await stat(target)
    } catch (error) {
      if (isNotFound(error)) throw new StorageNotFoundError(key)
      throw error
    }
    if (!info.isFile()) throw new StorageNotFoundError(key)
    if (range) {
      if (
        !Number.isInteger(range.start) ||
        !Number.isInteger(range.end) ||
        range.start < 0 ||
        range.end < range.start ||
        range.end >= info.size
      ) {
        throw new StorageRangeError()
      }
      return createReadStream(target, { start: range.start, end: range.end })
    }
    return createReadStream(target)
  }

  async getBuffer(key: string): Promise<Buffer> {
    const target = this.resolveKey(key)
    try {
      return await readFile(target)
    } catch (error) {
      if (isNotFound(error)) throw new StorageNotFoundError(key)
      throw error
    }
  }

  async delete(key: string): Promise<void> {
    const target = this.resolveKey(key)
    await rm(target, { force: true })
  }

  async exists(key: string): Promise<boolean> {
    const target = this.resolveKey(key)
    try {
      await access(target)
      return true
    } catch {
      return false
    }
  }

  async stat(key: string): Promise<StorageObjectStat | null> {
    const target = this.resolveKey(key)
    try {
      const info = await stat(target)
      if (!info.isFile()) return null
      return { key, sizeBytes: info.size }
    } catch (error) {
      if (isNotFound(error)) return null
      throw error
    }
  }

  async healthCheck(): Promise<StorageHealth> {
    try {
      await this.ensureDir(this.rootDir)
      const probe = resolve(this.rootDir, `.healthcheck-${randomBytes(6).toString('hex')}`)
      await writeFile(probe, 'ok', { mode: FILE_MODE, flag: 'wx' })
      await unlink(probe)
      return { ok: true, writable: true }
    } catch {
      return { ok: false, writable: false, message: '存储目录不可写' }
    }
  }
}
