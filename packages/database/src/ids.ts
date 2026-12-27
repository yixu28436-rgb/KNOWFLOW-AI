/**
 * Deterministic UUID generation for seeded rows. Stable UUIDs let seed data,
 * backups and imports refer to the same preset collections across installs.
 */
import { createHash } from 'node:crypto'

/**
 * Derive a UUID-shaped identifier from a namespaced string. Uses SHA-256 and
 * sets the version-5 / RFC-4122 variant bits so the result is a valid UUID.
 */
export function stableUuid(key: string): string {
  const digest = createHash('sha256').update(`knowflow:${key}`, 'utf8').digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Stable id for a preset collection given the full path ("top/child"). */
export function collectionSeedId(path: string): string {
  return stableUuid(`collection:${path}`)
}

/** Stable id for the built-in local embedding model row. */
export const BUILTIN_EMBEDDING_MODEL_ID = stableUuid('model:local-embedding')
