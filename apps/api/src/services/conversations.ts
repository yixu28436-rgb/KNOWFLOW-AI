/**
 * Conversations & RAG message handling.
 *
 * - Retrieval: hybrid (keyword terms + semantic) via retrieveForRag; lexical
 *   only when no embedding model/consent is available. If nothing relevant is
 *   found the chat model is NOT called and an honest "insufficient" assistant
 *   message is stored.
 * - The model receives only the question, the retrieved chunk text with S#
 *   markers, instructions, and a short conversation history. Originals are
 *   never sent. All cited markers are re-validated against the source map
 *   before anything is stored; invalid model output rolls back (no user or
 *   assistant message is persisted) and returns 502 AI_RESPONSE_INVALID.
 * - Facts and inferences are kept separate in metadata; assistant content is
 *   markdown built by the AI package from validated facts/inferences.
 */
import { randomUUID } from 'node:crypto'
import type {
  Citation,
  Conversation,
  ConversationDetail,
  Message,
  MessageMetadata,
  RagFact,
  SendMessageResponse,
} from '@knowflow/shared'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import type { DbPool } from '@knowflow/database'
import type { ApiContext } from '../context.ts'
import { AppError, isAppError, notFound, safeErrorMessage, validationError } from '../errors.ts'
import { writeAudit } from '../services/audit.ts'
import { getActiveModel } from './models.ts'
import { getExternalAiConsent } from './settings.ts'
import { retrieveForRag, type RagHit } from './search.ts'
import { AiCallError } from '../ai/errors.ts'
import type { RagSourceInput } from '../ai/types.ts'

export type ConversationContext = Pick<ApiContext, 'config' | 'pool' | 'ai' | 'runtimeLog'>

type ConversationRow = {
  id: string
  title: string
  mode: 'qa' | 'compare'
  created_at: Date | string
  updated_at: Date | string
  message_count?: string | number
}

type MessageRow = {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  metadata: MessageMetadata | null
  created_at: Date | string
}

type CitationRow = {
  id: string
  message_id: string
  document_id: string
  document_title: string
  chunk_id: string | null
  marker: string
  quote: string
  locator: Citation['locator']
  rank: number
}

function toConversation(row: ConversationRow): Conversation {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.message_count !== undefined ? { messageCount: Number(row.message_count) } : {}),
  }
}

function toCitation(row: CitationRow): Citation {
  return {
    id: row.id,
    marker: row.marker,
    documentId: row.document_id,
    documentTitle: row.document_title,
    chunkId: row.chunk_id ?? '',
    quote: row.quote,
    locator: row.locator ?? null,
  }
}

export async function listConversations(pool: DbPool): Promise<Conversation[]> {
  const rows = await queryRows<ConversationRow>(
    pool,
    `SELECT c.id, c.title, c.mode, c.created_at, c.updated_at,
            (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c ORDER BY c.updated_at DESC, c.id DESC`,
  )
  return rows.map(toConversation)
}

export async function createConversation(pool: DbPool, input: { title?: string; mode: 'qa' | 'compare' }): Promise<Conversation> {
  const id = randomUUID()
  const title = input.title?.trim() || '新对话'
  await pool.query('INSERT INTO conversations (id, title, mode) VALUES ($1, $2, $3)', [id, title, input.mode])
  const row = await queryOne<ConversationRow>(
    pool,
    'SELECT id, title, mode, created_at, updated_at, 0 AS message_count FROM conversations WHERE id = $1',
    [id],
  )
  if (!row) throw new Error('会话创建失败')
  return toConversation(row)
}

export async function getConversation(pool: DbPool, id: string): Promise<ConversationDetail | null> {
  const row = await queryOne<ConversationRow>(
    pool,
    `SELECT c.id, c.title, c.mode, c.created_at, c.updated_at,
            (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c WHERE c.id = $1`,
    [id],
  )
  if (!row) return null
  const messages = await queryRows<MessageRow>(
    pool,
    'SELECT id, conversation_id, role, content, metadata, created_at FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC, id ASC',
    [id],
  )
  const messageIds = messages.map((message) => message.id)
  const citationsByMessage = new Map<string, Citation[]>()
  if (messageIds.length > 0) {
    const citationRows = await queryRows<CitationRow>(
      pool,
      `SELECT ci.id, ci.message_id, ci.document_id, d.title AS document_title, ci.chunk_id, ci.marker, ci.quote, ci.locator, ci.rank
       FROM citations ci JOIN documents d ON d.id = ci.document_id
       WHERE ci.message_id = ANY($1::uuid[]) ORDER BY ci.message_id ASC, ci.rank ASC, ci.created_at ASC`,
      [messageIds],
    )
    for (const citation of citationRows) {
      const list = citationsByMessage.get(citation.message_id) ?? []
      list.push(toCitation(citation))
      citationsByMessage.set(citation.message_id, list)
    }
  }
  const mappedMessages: Message[] = messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    metadata: message.metadata ?? null,
    citations: citationsByMessage.get(message.id) ?? [],
    createdAt: new Date(message.created_at).toISOString(),
  }))
  return { ...toConversation(row), messages: mappedMessages }
}

export async function updateConversationTitle(pool: DbPool, id: string, title: string): Promise<Conversation> {
  const result = await pool.query('UPDATE conversations SET title = $2 WHERE id = $1', [id, title])
  if ((result.rowCount ?? 0) === 0) throw notFound('会话不存在')
  const row = await queryOne<ConversationRow>(
    pool,
    `SELECT c.id, c.title, c.mode, c.created_at, c.updated_at,
            (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c WHERE c.id = $1`,
    [id],
  )
  if (!row) throw notFound('会话不存在')
  return toConversation(row)
}

export async function deleteConversation(pool: DbPool, id: string): Promise<void> {
  const result = await pool.query('DELETE FROM conversations WHERE id = $1', [id])
  if ((result.rowCount ?? 0) === 0) throw notFound('会话不存在')
}

const INSUFFICIENT_TEXT =
  '未在知识库中找到与该问题相关的资料，无法基于你的知识库回答。\n\n建议：更换关键词或问题表述后重试；确认相关资料已上传并完成解析（文档状态为「可用」）；如果配置了 Embedding 模型，语义检索会提高召回率。'

const SOURCE_MAX_CHARS = 2000
const RAG_CONTEXT_BUDGET_CHARS = 12_000
const HISTORY_MESSAGES = 6
const HISTORY_MAX_CHARS = 1200

function truncateForModel(value: string, max: number): string {
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

function buildSources(hits: RagHit[]): RagSourceInput[] {
  const sources: RagSourceInput[] = []
  let budget = RAG_CONTEXT_BUDGET_CHARS
  for (const hit of hits) {
    if (budget <= 0 || sources.length >= 8) break
    const content = hit.content.length > SOURCE_MAX_CHARS ? hit.content.slice(0, SOURCE_MAX_CHARS) : hit.content
    if (content.length > budget) {
      // Keep at least one source even if it exceeds the budget; otherwise stop.
      if (sources.length > 0) break
    }
    const marker = `S${sources.length + 1}`
    sources.push({
      marker,
      chunkId: hit.chunkId,
      documentId: hit.documentId,
      documentTitle: hit.documentTitle,
      content,
      locator: hit.locator,
      headingPath: hit.headingPath,
    })
    budget -= content.length
  }
  return sources
}

/** Deterministic markdown fallback if the AI package returns an empty markdown body. */
function renderFallbackMarkdown(answer: { facts: RagFact[]; inferences: RagFact[]; insufficient: boolean; note?: string }): string {
  const lines: string[] = []
  if (answer.facts.length > 0) {
    lines.push('### 基于资料的事实', '')
    for (const fact of answer.facts) lines.push(`- ${fact.text} ${fact.sources.map((marker) => `[${marker}]`).join(' ')}`)
    lines.push('')
  }
  if (answer.inferences.length > 0) {
    lines.push('### 推论（AI 推断，非原文事实）', '')
    for (const inference of answer.inferences) lines.push(`- ${inference.text} ${inference.sources.map((marker) => `[${marker}]`).join(' ')}`)
    lines.push('')
  }
  if (answer.insufficient) lines.push('资料不足，以上内容可能不完整。', '')
  if (answer.note) lines.push(`> 说明：${answer.note}`, '')
  return lines.join('\n').trim() || '未能从资料中得出可引用的结论。'
}

export type SendMessageInput = {
  question: string
  documentIds?: string[]
  mode?: 'qa' | 'compare'
}

export async function sendConversationMessage(
  ctx: ConversationContext,
  conversationId: string,
  input: SendMessageInput,
  authUserId: string | null = null,
): Promise<SendMessageResponse> {
  const { pool, config, ai, runtimeLog } = ctx
  const conversation = await queryOne<ConversationRow>(
    pool,
    'SELECT id, title, mode, created_at, updated_at FROM conversations WHERE id = $1',
    [conversationId],
  )
  if (!conversation) throw notFound('会话不存在')
  const mode = input.mode ?? conversation.mode
  const question = input.question.trim()

  // Restrict retrieval to selected documents (all must exist and be active).
  let documentIds: string[] | undefined
  if (input.documentIds && input.documentIds.length > 0) {
    const unique = [...new Set(input.documentIds)]
    const rows = await queryRows<{ id: string }>(pool, 'SELECT id FROM documents WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL', [unique])
    if (rows.length !== unique.length) {
      throw validationError('部分文档不存在或位于回收站中', [{ path: 'documentIds', message: '包含无效的文档 ID' }])
    }
    documentIds = unique
  }

  // --- Model availability & external consent (clear 409/403 before retrieval) ---
  let model
  try {
    model = await getActiveModel(pool, config, 'chat')
  } catch (error) {
    throw error
  }
  if (!model) throw new AppError('NO_CHAT_MODEL')
  if (model.isExternal && !(await getExternalAiConsent(pool))) throw new AppError('EXTERNAL_AI_CONSENT_REQUIRED')

  const hits = await retrieveForRag(ctx, { question, documentIds, limit: 8 })
  const sources = buildSources(hits)

  // History: last few messages, truncated; never treated as citable sources.
  const historyRows = await queryRows<{ role: 'user' | 'assistant'; content: string }>(
    pool,
    `SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [conversationId, HISTORY_MESSAGES],
  )
  const history = historyRows
    .reverse()
    .map((row) => ({ role: row.role, content: truncateForModel(row.content, HISTORY_MAX_CHARS) }))
    .filter((row) => row.content.length > 0)

  const userId: string | null = authUserId
  let assistantContent: string
  let metadata: MessageMetadata
  let answerCitations: { marker: string; chunkId: string; documentId: string; quote: string; locator: Citation['locator'] }[] = []
  let insufficient = false

  if (sources.length === 0) {
    insufficient = true
    assistantContent = INSUFFICIENT_TEXT
    metadata = {
      facts: [],
      inferences: [],
      insufficient: true,
      provider: null,
      model: null,
      usage: null,
      mode,
      citations: 0,
    }
  } else {
    if (model.isExternal) {
      await writeAudit(
        pool,
        {
          userId,
          action: 'ai.external_call',
          entityType: 'conversation',
          entityId: conversationId,
          metadata: {
            task: 'rag.answer',
            provider: model.provider,
            model: model.model,
            sources: sources.length,
            chars: question.length + sources.reduce((sum, source) => sum + source.content.length, 0),
          },
        },
        runtimeLog,
      )
    }
    let output
    try {
      output = await ai.generateAnswer(model, {
        question,
        sources,
        mode,
        history: history.length > 0 ? history : undefined,
      })
    } catch (error) {
      if (isAppError(error)) throw error
      throw new AiCallError('AI_PROVIDER_ERROR', safeErrorMessage(error, 300) || 'AI 问答失败', true)
    }
    const sourceByMarker = new Map(sources.map((source) => [source.marker, source]))
    // Re-validate every marker and citation against our source map (defense in depth).
    for (const item of [...output.answer.facts, ...output.answer.inferences]) {
      for (const marker of item.sources) {
        if (!sourceByMarker.has(marker)) throw AiCallError.invalid('回答引用了未提供的来源')
      }
    }
    for (const citation of output.citations) {
      const source = sourceByMarker.get(citation.marker)
      if (!source || source.chunkId !== citation.chunkId || source.documentId !== citation.documentId) {
        throw AiCallError.invalid('引用与来源映射不一致')
      }
      if (!citation.quote || !citation.quote.trim()) throw AiCallError.invalid('引用缺少可验证的引文')
      answerCitations.push({
        marker: citation.marker,
        chunkId: citation.chunkId,
        documentId: citation.documentId,
        quote: citation.quote,
        locator: citation.locator ?? null,
      })
    }
    // De-duplicate citations by marker+chunk+quote.
    const seen = new Set<string>()
    answerCitations = answerCitations.filter((citation) => {
      const key = `${citation.marker}|${citation.chunkId}|${citation.quote}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    insufficient = output.answer.insufficient === true
    assistantContent = (output.markdown || '').trim() || renderFallbackMarkdown(output.answer)
    metadata = {
      facts: output.answer.facts,
      inferences: output.answer.inferences,
      ...(output.answer.note ? { note: output.answer.note } : {}),
      insufficient,
      provider: model.provider,
      model: output.model || model.model,
      usage: output.usage ?? null,
      mode,
      citations: answerCitations.length,
    }
  }

  // --- Persist user + assistant messages, citations, conversation title/mode ---
  const userMessageId = randomUUID()
  const assistantMessageId = randomUUID()
  const now = new Date()
  const citationRows = answerCitations.map((citation, index) => ({
    id: randomUUID(),
    marker: citation.marker,
    documentId: citation.documentId,
    documentTitle: sources.find((source) => source.marker === citation.marker)?.documentTitle ?? '',
    chunkId: citation.chunkId,
    quote: citation.quote,
    locator: citation.locator,
    rank: index,
  }))
  await withTransaction(pool, async (client) => {
    const existing = await queryOne<{ count: string }>(client, 'SELECT count(*)::text AS count FROM messages WHERE conversation_id = $1', [conversationId])
    const isFirst = Number(existing?.count ?? 0) === 0
    await client.query(
      'INSERT INTO messages (id, conversation_id, role, content, metadata, created_at) VALUES ($1, $2, $3, $4, NULL, $5)',
      [userMessageId, conversationId, 'user', question, now],
    )
    await client.query(
      'INSERT INTO messages (id, conversation_id, role, content, metadata, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)',
      [assistantMessageId, conversationId, 'assistant', assistantContent, JSON.stringify(metadata), new Date(now.getTime() + 1)],
    )
    for (const row of citationRows) {
      await client.query(
        `INSERT INTO citations (id, message_id, document_id, chunk_id, marker, quote, locator, verified, rank)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, true, $8)`,
        [
          row.id,
          assistantMessageId,
          row.documentId,
          row.chunkId,
          row.marker,
          row.quote,
          JSON.stringify(row.locator ?? sources.find((source) => source.marker === row.marker)?.locator ?? null),
          row.rank,
        ],
      )
    }
    let nextTitle = conversation.title
    if (isFirst && (!nextTitle || nextTitle === '新对话')) {
      nextTitle = question.replace(/\s+/g, ' ').slice(0, 30) || '新对话'
    }
    await client.query('UPDATE conversations SET title = $2, mode = $3, updated_at = now() WHERE id = $1', [conversationId, nextTitle, mode])
  })

  const messageCitations: Citation[] = citationRows.map((row) => ({
    id: row.id,
    marker: row.marker,
    documentId: row.documentId,
    documentTitle: row.documentTitle,
    chunkId: row.chunkId,
    quote: row.quote,
    locator: row.locator ?? null,
  }))

  await writeAudit(
    pool,
    {
      userId,
      action: 'conversation.message',
      entityType: 'conversation',
      entityId: conversationId,
      metadata: { mode, insufficient, citations: answerCitations.length, provider: model.provider, model: metadata.model ?? null },
    },
    runtimeLog,
  )

  return {
    userMessage: {
      id: userMessageId,
      role: 'user',
      content: question,
      metadata: null,
      citations: [],
      createdAt: now.toISOString(),
    },
    assistantMessage: {
      id: assistantMessageId,
      role: 'assistant',
      content: assistantContent,
      metadata,
      citations: messageCitations,
      createdAt: new Date(now.getTime() + 1).toISOString(),
    },
  }
}
