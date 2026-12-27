/**
 * Optional S3-compatible storage adapter (MinIO, AWS S3, R2, ...).
 * Only loaded when STORAGE_DRIVER=s3 so local installs do not import the SDK.
 * The same content-addressed keys as the local adapter are used.
 */
import { Readable } from 'node:stream'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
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

export type S3StorageConfig = {
  endpoint?: string
  region: string
  bucket: string
  accessKeyId?: string
  secretAccessKey?: string
  forcePathStyle: boolean
}

function statusOf(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null) {
    const maybe = error as { $metadata?: { httpStatusCode?: number }; name?: string }
    return maybe.$metadata?.httpStatusCode
  }
  return undefined
}

function nameOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name?: unknown }).name)
    : ''
}

export class S3StorageAdapter implements StorageAdapter {
  readonly driver = 's3' as const
  readonly bucket: string
  private readonly client: S3Client

  constructor(config: S3StorageConfig) {
    if (!config.bucket) throw new StorageKeyError('S3_BUCKET 未配置')
    this.bucket = config.bucket
    const hasCredentials = Boolean(config.accessKeyId && config.secretAccessKey)
    this.client = new S3Client({
      region: config.region || 'us-east-1',
      endpoint: config.endpoint || undefined,
      forcePathStyle: config.forcePathStyle,
      ...(hasCredentials
        ? { credentials: { accessKeyId: config.accessKeyId as string, secretAccessKey: config.secretAccessKey as string } }
        : {}),
    })
  }

  async put(
    key: string,
    data: Buffer | Uint8Array | Readable,
    meta?: StoragePutMeta,
  ): Promise<{ key: string; sizeBytes: number }> {
    assertSafeStorageKey(key)
    let sizeBytes = meta?.sizeBytes
    if (!sizeBytes && (Buffer.isBuffer(data) || data instanceof Uint8Array)) {
      sizeBytes = data.byteLength
    }
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: meta?.contentType,
        ContentLength: sizeBytes,
        Metadata: meta?.sha256 ? { sha256: meta.sha256 } : undefined,
      }),
    )
    if (sizeBytes === undefined) {
      const info = await this.stat(key)
      sizeBytes = info?.sizeBytes ?? 0
    }
    return { key, sizeBytes }
  }

  async getStream(key: string, range?: ByteRange): Promise<Readable> {
    assertSafeStorageKey(key)
    if (range && (range.start < 0 || range.end < range.start || !Number.isInteger(range.start) || !Number.isInteger(range.end))) {
      throw new StorageRangeError()
    }
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
        }),
      )
      if (!response.Body) throw new StorageNotFoundError(key)
      return response.Body as unknown as Readable
    } catch (error) {
      if (error instanceof StorageRangeError) throw error
      const status = statusOf(error)
      if (status === 404 || nameOf(error) === 'NoSuchKey') throw new StorageNotFoundError(key)
      if (status === 416) throw new StorageRangeError()
      throw error
    }
  }

  async getBuffer(key: string): Promise<Buffer> {
    assertSafeStorageKey(key)
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      if (!response.Body) throw new StorageNotFoundError(key)
      const bytes = await (response.Body as unknown as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray()
      return Buffer.from(bytes)
    } catch (error) {
      const status = statusOf(error)
      if (status === 404 || nameOf(error) === 'NoSuchKey') throw new StorageNotFoundError(key)
      throw error
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeStorageKey(key)
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null
  }

  async stat(key: string): Promise<StorageObjectStat | null> {
    assertSafeStorageKey(key)
    try {
      const response = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))
      const size = Number(response.ContentLength ?? 0)
      return { key, sizeBytes: Number.isFinite(size) ? size : 0 }
    } catch (error) {
      const status = statusOf(error)
      if (status === 404 || nameOf(error) === 'NotFound' || nameOf(error) === 'NoSuchKey') return null
      throw error
    }
  }

  async healthCheck(): Promise<StorageHealth> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }))
      return { ok: true, writable: true }
    } catch {
      return { ok: false, writable: false, message: 'S3 存储不可用或凭据无效' }
    }
  }
}
