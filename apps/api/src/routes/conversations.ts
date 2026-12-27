/**
 * Conversation / RAG routes. No streaming in v1.
 */
import type { FastifyInstance } from 'fastify'
import {
  conversationCreateSchema,
  conversationMessageSchema,
  conversationPatchSchema,
} from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { notFound } from '../errors.ts'
import { parseBody, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  sendConversationMessage,
  updateConversationTitle,
} from '../services/conversations.ts'

export function registerConversationRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { config, pool, runtimeLog } = ctx
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null
  const idParam = (request: { params: unknown }): string => parseUuidParam((request.params as { id?: string }).id, '会话 ID')
  // AI messages can be expensive; rate limit per IP (disabled in non-prod E2E via RATE_LIMIT_DISABLED).
  const messageLimit = { max: config.rateLimitDisabled ? 1_000_000 : 60, timeWindow: 60_000 }

  app.get('/api/conversations', async () => ({ items: await listConversations(pool) }))

  app.post('/api/conversations', async (request) => {
    const body = parseBody(conversationCreateSchema, request.body ?? {})
    const conversation = await createConversation(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'conversation.create', entityType: 'conversation', entityId: conversation.id, metadata: { mode: conversation.mode } }, runtimeLog)
    return conversation
  })

  app.get('/api/conversations/:id', async (request) => {
    const conversation = await getConversation(pool, idParam(request))
    if (!conversation) throw notFound('会话不存在')
    return conversation
  })

  app.patch('/api/conversations/:id', async (request) => {
    const id = idParam(request)
    const body = parseBody(conversationPatchSchema, request.body)
    if (body.title === undefined) {
      const conversation = await getConversation(pool, id)
      if (!conversation) throw notFound('会话不存在')
      const { messages: _messages, ...summary } = conversation
      return summary
    }
    const conversation = await updateConversationTitle(pool, id, body.title)
    await writeAudit(pool, { userId: userId(request), action: 'conversation.update', entityType: 'conversation', entityId: id }, runtimeLog)
    return conversation
  })

  app.delete('/api/conversations/:id', async (request) => {
    const id = idParam(request)
    await deleteConversation(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'conversation.delete', entityType: 'conversation', entityId: id }, runtimeLog)
    return { ok: true }
  })

  app.post('/api/conversations/:id/messages', { config: { rateLimit: messageLimit } }, async (request) => {
    const id = idParam(request)
    const body = parseBody(conversationMessageSchema, request.body)
    return sendConversationMessage(ctx, id, body, userId(request))
  })
}
