/**
 * Auth persistence: single owner account and server-side sessions.
 * Tokens are stored only as HMAC-SHA256 hashes keyed by SESSION_SECRET.
 */
import { randomUUID } from 'node:crypto'
import type { User } from '@knowflow/shared'
import type { Queryable } from '@knowflow/database'
import { hmacHex } from '../security/crypto.ts'

export type UserRow = {
  id: string
  username: string
  password_hash: string
  role: string
  created_at: Date | string
}

export type SessionRow = {
  session_id: string
  csrf_hash: string
  expires_at: Date | string
  id: string
  username: string
  role: string
  created_at: Date | string
}

export function toUser(row: Pick<UserRow, 'id' | 'username' | 'role' | 'created_at'>): User {
  return {
    id: row.id,
    username: row.username,
    role: 'owner',
    createdAt: new Date(row.created_at).toISOString(),
  }
}

export async function countUsers(db: Queryable): Promise<number> {
  const result = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM users')
  return Number(result.rows[0]?.count ?? 0)
}

export async function findUserByUsername(db: Queryable, username: string): Promise<UserRow | null> {
  const result = await db.query<UserRow>(
    'SELECT id, username, password_hash, role, created_at FROM users WHERE lower(username) = lower($1) LIMIT 1',
    [username],
  )
  return result.rows[0] ?? null
}

export async function findUserById(db: Queryable, id: string): Promise<UserRow | null> {
  const result = await db.query<UserRow>('SELECT id, username, password_hash, role, created_at FROM users WHERE id = $1', [id])
  return result.rows[0] ?? null
}

export type CreateSessionParams = {
  userId: string
  token: string
  csrfToken: string
  sessionSecret: string
  ttlDays: number
  userAgent?: string | null
  ip?: string | null
}

export async function createSession(db: Queryable, params: CreateSessionParams): Promise<string> {
  const id = randomUUID()
  const tokenHash = hmacHex(params.sessionSecret, params.token)
  const csrfHash = hmacHex(params.sessionSecret, params.csrfToken)
  const expiresAt = new Date(Date.now() + params.ttlDays * 24 * 60 * 60 * 1000)
  await db.query(
    `INSERT INTO sessions (id, user_id, token_hash, csrf_hash, user_agent, ip, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      params.userId,
      tokenHash,
      csrfHash,
      params.userAgent ? params.userAgent.slice(0, 300) : null,
      params.ip ? params.ip.slice(0, 64) : null,
      expiresAt,
    ],
  )
  return id
}

/** Look up a valid (non-expired) session by raw token. */
export async function findSessionByToken(db: Queryable, sessionSecret: string, token: string): Promise<SessionRow | null> {
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) return null
  const tokenHash = hmacHex(sessionSecret, token)
  const result = await db.query<SessionRow>(
    `SELECT s.id AS session_id, s.csrf_hash, s.expires_at,
            u.id, u.username, u.role, u.created_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()
     LIMIT 1`,
    [tokenHash],
  )
  return result.rows[0] ?? null
}

export async function deleteSession(db: Queryable, sessionId: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE id = $1', [sessionId])
}

/** Revoke every session for a user except the current one (password change). */
export async function deleteOtherSessions(db: Queryable, userId: string, keepSessionId: string): Promise<number> {
  const result = await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [userId, keepSessionId])
  return result.rowCount ?? 0
}

export async function deleteAllSessions(db: Queryable): Promise<void> {
  await db.query('DELETE FROM sessions')
}

export async function updateSessionCsrf(db: Queryable, sessionId: string, csrfToken: string, sessionSecret: string): Promise<void> {
  await db.query('UPDATE sessions SET csrf_hash = $2 WHERE id = $1', [sessionId, hmacHex(sessionSecret, csrfToken)])
}

export async function deleteExpiredSessions(db: Queryable): Promise<void> {
  await db.query('DELETE FROM sessions WHERE expires_at <= now()')
}
