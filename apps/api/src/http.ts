/**
 * Small HTTP validation helpers shared by route modules.
 */
import type { ZodError, ZodType } from 'zod'
import { validationError } from './errors.ts'

/** Convert Zod issues into safe, content-free details. */
export function zodIssues(error: ZodError): { path: string; message: string }[] {
  return error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
  }))
}

/** Parse a JSON body with a Zod schema; throws a VALIDATION_ERROR envelope. */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {})
  if (!result.success) {
    throw validationError('请求参数不合法', zodIssues(result.error))
  }
  return result.data
}

/** Parse query-string values with a Zod schema. */
export function parseQuery<T>(schema: ZodType<T>, query: unknown): T {
  const result = schema.safeParse(query ?? {})
  if (!result.success) {
    throw validationError('查询参数不合法', zodIssues(result.error))
  }
  return result.data
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** Validate a path parameter that must be a UUID. */
export function parseUuidParam(value: unknown, label = 'ID'): string {
  if (!isUuid(value)) throw validationError(`${label} 格式不合法`)
  return value
}

/** Build a LIMIT/OFFSET pair from page/pageSize. */
export function pageBounds(page: number, pageSize: number): { limit: number; offset: number } {
  return { limit: pageSize, offset: (page - 1) * pageSize }
}

/** Escape LIKE/ILIKE wildcards in user input (`\` is PostgreSQL's default escape). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

/** Wrap a string with %...% for ILIKE. */
export function ilikePattern(value: string): string {
  return `%${escapeLike(value)}%`
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

/** Convert a numeric DB column (bigint/int returned as string) to a JS number. */
export function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  if (typeof value === 'bigint') return Number(value)
  return fallback
}

/** Trim and bound a JSON metadata blob's depth is not needed; JSONB handles it. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
