import type { User } from '@knowflow/shared'

export type AuthContext = {
  user: User
  sessionId: string
  csrfHash: string
}

export type SessionRecord = {
  sessionId: string
  csrfHash: string
  expiresAt: Date
  user: User
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth onRequest hook for authenticated API requests. */
    auth?: AuthContext
  }
}
