/**
 * Thin pg helpers shared by the migration runner, CLIs and the API.
 */
import pg from 'pg'
import type { PoolClient, QueryResult, QueryResultRow } from 'pg'

export type DbPool = pg.Pool
export type { PoolClient }

export type Queryable = DbPool | PoolClient

const DEFAULT_TIMEZONE = 'Asia/Shanghai'

/** Validate an IANA timezone name before embedding it in pg connection options. */
export function assertValidTimezone(timezone: string): string {
  const allowed = new Set<string>(Intl.supportedValuesOf('timeZone'))
  allowed.add('UTC')
  if (!allowed.has(timezone)) {
    throw new Error(`无效的 APP_TIMEZONE: ${timezone}`)
  }
  return timezone
}

export type CreatePoolOptions = {
  max?: number
  timezone?: string
  connectionTimeoutMillis?: number
  applicationName?: string
}

/**
 * Create a pg Pool. The session timezone is pinned so review "today"/week
 * boundaries and date grouping are deterministic regardless of the server's
 * default timezone (Docker PostgreSQL defaults to UTC).
 */
export function createPool(databaseUrl: string, options: CreatePoolOptions = {}): DbPool {
  const timezone = assertValidTimezone(options.timezone ?? DEFAULT_TIMEZONE)
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: options.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 10_000,
    options: `-c timezone=${timezone}`,
    application_name: options.applicationName ?? 'knowflow',
  })
  return pool
}

/** Run `fn` inside a transaction, rolling back on any thrown error. */
export async function withTransaction<T>(pool: DbPool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // Ignore rollback errors; the original error is more useful.
    }
    throw error
  } finally {
    client.release()
  }
}

/** Run a parameterised query and return rows. */
export async function queryRows<T extends QueryResultRow = QueryResultRow>(
  db: Queryable,
  sql: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  const result: QueryResult<T> = await db.query<T>(sql, params as unknown[])
  return result.rows
}

/** Run a parameterised statement and return the first row (or undefined). */
export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  db: Queryable,
  sql: string,
  params: readonly unknown[] = [],
): Promise<T | undefined> {
  const rows = await queryRows<T>(db, sql, params)
  return rows[0]
}
