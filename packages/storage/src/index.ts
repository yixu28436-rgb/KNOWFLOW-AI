/**
 * @knowflow/storage: content-addressed storage adapters (local + optional S3).
 */
export * from './types.ts'
export { LocalStorageAdapter } from './local.ts'
export type { S3StorageConfig } from './s3.ts'

import type { StorageAdapter } from './types.ts'
import { LocalStorageAdapter } from './local.ts'
import type { S3StorageConfig } from './s3.ts'

export type StorageFactoryConfig =
  | { driver: 'local'; dataDir: string }
  | { driver: 's3'; s3: S3StorageConfig }

/** Create the configured adapter; S3 SDK is imported lazily. */
export async function createStorageAdapter(config: StorageFactoryConfig): Promise<StorageAdapter> {
  if (config.driver === 's3') {
    const { S3StorageAdapter } = await import('./s3.ts')
    return new S3StorageAdapter(config.s3)
  }
  return new LocalStorageAdapter(config.dataDir)
}
