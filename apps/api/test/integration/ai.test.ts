/**
 * AI / RAG integration tests using the real @knowflow/ai-core + @knowflow/rag
 * packages and a local OpenAI-compatible stub server (real HTTP, prompts,
 * JSON validation, pgvector embeddings, RRF/RAG orchestration). No external
 * network calls are made and no API keys leave the machine.
 *
 * Covers: model config + encrypted key no-leak, full ingest extraction
 * (summary/keyPoints/keywords/terms/keyData/categories/tags/cards/entities/
 * relations), semantic + hybrid search with real vectors, user-confirmed data
 * preservation across AI re-runs, honest AI failure visibility, RAG citations
 * validated and persisted, invalid citations rejected (502, rollback),
 * insufficient-evidence handling (no model call), external AI consent gating,
 * model test endpoint, and audit of external calls.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AiStub } from './ai-stub.ts'
import {
  TestClient,
  createTestApp,
  errorCode,
  json,
  textFixture,
  type TestApp,
} from './helpers.ts'

const QUANTUM_TEXT =
  'Quantum computing uses qubits. Quantum entanglement is a key resource for quantum networks.\n\nQuantum algorithms may change cryptography.'
const FINANCE_TEXT =
  'ETF diversification reduces risk. Asset allocation matters for long-term returns. ETF fees are usually low.'

let stub: AiStub
let ctx: TestApp
let app: TestApp['app']
let client: TestClient
let etfId = ''
let topId = ''
let chatModelId = ''
let embeddingModelId = ''
let quantumDocId = ''
let financeDocId = ''
let aiTagId = ''
let userCardId = ''
let secondAiCardFront = ''

type DocDetail = {
  id: string
  title: string
  processingStatus: string
  aiStatus: string
  processingError: string | null
  summary: string | null
  keyPoints: string[]
  keywords: string[]
  terms: { term: string; explanation?: string }[]
  keyData: { label: string; value: string; evidence?: string }[]
  analysisModel: string | null
  analyzedAt: string | null
  collections: { id: string; name: string; origin: string; confirmed: boolean }[]
  tags: { id: string; name: string; origin: string; confirmed: boolean }[]
}

type CardItem = {
  id: string
  documentId: string
  front: string
  back: string
  origin: string
  sourceQuote: string | null
  dueAt: string | null
  repetitions: number
}

type Citation = {
  id: string
  marker: string
  documentId: string
  documentTitle: string
  chunkId: string
  quote: string
  locator: { page?: number; lineStart?: number } | null
}

type MessageItem = {
  id: string
  role: string
  content: string
  metadata: Record<string, unknown> | null
  citations: Citation[]
}

const GENERIC_EXTRACTION = {
  summary: '通用摘要：资料的核心内容。',
  keyPoints: [{ text: '资料的核心观点。', sources: ['C1'] }],
  keywords: ['资料'],
  terms: [],
  keyData: [],
  categories: [],
  tags: [],
  cards: [],
  entities: [],
  relations: [],
}

function promptText(request: { messages?: { content?: unknown }[] }): string {
  return (request.messages ?? []).map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))).join('\n')
}

/** Extraction responder for the first AI run. */
function firstExtraction(request: { messages?: { content?: unknown }[] }): string {
  if (!promptText(request).includes('Quantum computing uses qubits.')) return JSON.stringify(GENERIC_EXTRACTION)
  return JSON.stringify({
    summary: '量子计算使用量子比特，量子纠缠是量子网络的关键资源。',
    keyPoints: [
      { text: 'Quantum computing uses qubits.', sources: ['C1'] },
      { text: 'Quantum entanglement is a key resource for quantum networks.', sources: ['C1'] },
    ],
    keywords: ['quantum computing', 'qubits', 'entanglement'],
    terms: [{ term: 'qubit', explanation: '量子比特，量子信息的基本单位', sources: ['C1'] }],
    keyData: [{ label: '核心资源', value: '量子纠缠', evidence: 'Quantum entanglement is a key resource', sources: ['C1'] }],
    categories: [{ collectionId: etfId, confidence: 0.86, reason: '测试分类映射' }],
    tags: ['量子计算', 'quantum'],
    cards: [
      {
        front: 'AI：量子计算使用什么？',
        back: 'qubits（量子比特）',
        questionType: 'qa',
        sources: ['C1'],
        quote: 'Quantum computing uses qubits.',
      },
    ],
    entities: [
      { name: 'Quantum Computing', entityType: 'concept', description: '量子计算', aliases: ['量子计算'], sources: ['C1'] },
      { name: 'Qubit', entityType: 'concept', description: '量子比特', sources: ['C1'] },
    ],
    relations: [
      { source: 'Quantum Computing', target: 'Qubit', relationType: '使用', evidence: 'uses qubits', sources: ['C1'], confidence: 0.9 },
    ],
  })
}

/** Extraction responder for the second AI run (changed content, AI-owned rows only). */
function secondExtraction(request: { messages?: { content?: unknown }[] }): string {
  if (!promptText(request).includes('Quantum computing uses qubits.')) return JSON.stringify({ ...GENERIC_EXTRACTION, summary: '第二版通用摘要。' })
  return JSON.stringify({
    summary: '第二版摘要：量子网络与量子计算。',
    keyPoints: [{ text: '第二版核心观点：量子纠缠支撑量子网络。', sources: ['C1'] }],
    keywords: ['第二版', 'quantum network'],
    terms: [],
    keyData: [],
    categories: [],
    tags: ['量子计算', '量子网络'],
    cards: [
      {
        front: '第二版 AI 卡片：量子纠缠的作用？',
        back: '量子网络的关键资源。',
        questionType: 'qa',
        sources: ['C1'],
        quote: 'Quantum entanglement is a key resource for quantum networks.',
      },
    ],
    entities: [
      { name: 'Quantum Computing', entityType: 'concept', description: '量子计算（第二版）', aliases: ['量子计算'], sources: ['C1'] },
      { name: 'Quantum Network', entityType: 'concept', description: '量子网络', sources: ['C1'] },
    ],
    relations: [
      { source: 'Quantum Computing', target: 'Quantum Network', relationType: '应用于', sources: ['C1'], confidence: 0.8 },
    ],
  })
}

function ragAnswer(): string {
  return JSON.stringify({
    facts: [
      { text: 'Quantum computing uses qubits.', sources: ['S1'], quote: 'Quantum computing uses qubits.' },
    ],
    inferences: [{ text: '量子计算可能影响密码学领域。', sources: ['S1'] }],
    insufficient: false,
    note: '仅基于提供的资料片段。',
  })
}

function listCards(documentId: string): Promise<{ items: CardItem[] }> {
  return client.get(`/api/review/cards?documentId=${documentId}&pageSize=100`).then((response) => {
    expect(response.statusCode, response.body).toBe(200)
    return json(response)
  })
}

beforeAll(async () => {
  stub = await new AiStub().start()
  ctx = await createTestApp()
  app = ctx.app
  client = new TestClient(app)
  await client.setupOwner()
  const collections = json<{ items: { id: string; name: string; parentId: string | null }[] }>(await client.get('/api/collections')).items
  etfId = collections.find((item) => item.name === 'ETF')?.id ?? ''
  topId = collections.find((item) => item.name === '投资与金融')?.id ?? ''

  // Register the local stub as an OpenAI-compatible chat + embedding model (local, not external).
  const chat = await client.post('/api/models', {
    role: 'chat',
    provider: 'openai-compatible',
    label: 'Stub Chat',
    baseUrl: `${stub.url}/v1`,
    model: 'stub-chat',
    apiKey: 'sk-stub-chat-secret',
    isExternal: false,
  })
  expect(chat.statusCode, chat.body).toBe(200)
  chatModelId = json<{ id: string; hasApiKey: boolean; isExternal: boolean; isDefault: boolean }>(chat).id
  expect(json<{ hasApiKey: boolean; isExternal: boolean; isDefault: boolean }>(chat)).toMatchObject({ hasApiKey: true, isExternal: false, isDefault: true })
  const embedding = await client.post('/api/models', {
    role: 'embedding',
    provider: 'openai-compatible',
    label: 'Stub Embedding',
    baseUrl: `${stub.url}/v1`,
    model: 'stub-embed',
    apiKey: 'sk-stub-embed-secret',
    isExternal: false,
  })
  expect(embedding.statusCode, embedding.body).toBe(200)
  embeddingModelId = json<{ id: string }>(embedding).id

  stub.setChatResponder(firstExtraction)
  const upload = await client.upload('/api/documents/upload', [
    { filename: 'quantum-notes.txt', content: textFixture(QUANTUM_TEXT) },
    { filename: 'finance-notes.txt', content: textFixture(FINANCE_TEXT) },
  ])
  expect(upload.statusCode, upload.body).toBe(200)
  const uploaded = json<{ uploaded: { id: string; originalFilename: string; aiStatus: string; embeddingStatus?: string }[]; jobIds: string[] }>(upload)
  expect(uploaded.uploaded).toHaveLength(2)
  for (const doc of uploaded.uploaded) {
    if (doc.originalFilename === 'quantum-notes.txt') quantumDocId = doc.id
    if (doc.originalFilename === 'finance-notes.txt') financeDocId = doc.id
  }
  expect(quantumDocId).toBeTruthy()
  expect(financeDocId).toBeTruthy()
})

afterAll(async () => {
  await ctx.close()
  await stub.close()
})

describe('model configuration', () => {
  it('never returns API keys or ciphertext and reports hasApiKey only', async () => {
    const response = await client.get('/api/models')
    expect(response.statusCode).toBe(200)
    expect(response.body).not.toContain('sk-stub')
    expect(response.body).not.toContain('ciphertext')
    const items = json<{ items: { id: string; hasApiKey: boolean; keyUnusable?: boolean; isDefault: boolean; isExternal: boolean; role: string }[] }>(response).items
    const chat = items.find((item) => item.id === chatModelId)
    expect(chat).toMatchObject({ role: 'chat', hasApiKey: true, isDefault: true, isExternal: false })
    expect(chat?.keyUnusable).toBe(false)
    const embedding = items.find((item) => item.id === embeddingModelId)
    expect(embedding).toMatchObject({ role: 'embedding', hasApiKey: true, isDefault: true })
    // Ciphertext is stored encrypted at rest, never plaintext.
    const stored = await ctx.pool.query<{ api_key_ciphertext: string }>('SELECT api_key_ciphertext FROM model_configs WHERE id = $1', [chatModelId])
    expect(stored.rows[0]?.api_key_ciphertext).toMatch(/^v1\./)
    expect(stored.rows[0]?.api_key_ciphertext).not.toContain('sk-stub')
  })
})

describe('AI extraction during ingest', () => {
  it('runs embeddings and extraction in the worker and stores validated analysis with evidence', async () => {
    const processed = await ctx.worker.drain()
    expect(processed).toBeGreaterThanOrEqual(2)
    const detail = json<DocDetail>(await client.get(`/api/documents/${quantumDocId}`))
    expect(detail).toMatchObject({
      processingStatus: 'ready',
      aiStatus: 'ready',
      processingError: null,
      analysisModel: 'stub-chat',
      summary: '量子计算使用量子比特，量子纠缠是量子网络的关键资源。',
    })
    expect(detail.analyzedAt).toBeTruthy()
    expect(detail.keyPoints).toEqual(['Quantum computing uses qubits.', 'Quantum entanglement is a key resource for quantum networks.'])
    expect(detail.keywords).toContain('qubits')
    expect(detail.terms[0]).toMatchObject({ term: 'qubit' })
    expect(detail.keyData[0]).toMatchObject({ label: '核心资源', value: '量子纠缠' })
    // AI taxonomy suggestions are unconfirmed AI rows; they are stored in the same tables.
    expect(detail.collections).toEqual([{ id: etfId, name: 'ETF', origin: 'ai', confirmed: false }])
    const tagNames = detail.tags.map((tag) => tag.name).sort()
    expect(tagNames).toEqual(['quantum', '量子计算'].sort())
    expect(detail.tags.every((tag) => tag.origin === 'ai' && tag.confirmed === false)).toBe(true)
    aiTagId = detail.tags.find((tag) => tag.name === '量子计算')?.id ?? ''
    expect(aiTagId).toBeTruthy()

    // AI cards: origin ai, source quote, due immediately (new cards are due now).
    const cards = await listCards(quantumDocId)
    const aiCard = cards.items.find((card) => card.origin === 'ai')
    expect(aiCard).toBeTruthy()
    expect(aiCard).toMatchObject({ front: 'AI：量子计算使用什么？', back: 'qubits（量子比特）', sourceQuote: 'Quantum computing uses qubits.' })
    expect(aiCard?.dueAt).toBeTruthy()
    expect(aiCard?.repetitions).toBe(0)

    // Entities, mentions and relations (AI, unconfirmed) exist in the graph.
    const entities = json<{ items: { id: string; name: string; entityType: string; origin: string; confirmed: boolean }[] }>(
      await client.get('/api/graph/entities?q=Quantum'),
    )
    const entityNames = entities.items.map((item) => item.name)
    expect(entityNames).toContain('Quantum Computing')
    expect(entities.items.every((item) => item.origin === 'ai' && item.confirmed === false)).toBe(true)
    const relations = json<{ items: { id: string; relationType: string; origin: string; confirmed: boolean; evidenceChunkId: string | null }[] }>(
      await client.get('/api/graph/relations'),
    )
    const relation = relations.items.find((item) => item.relationType === '使用')
    expect(relation).toMatchObject({ origin: 'ai', confirmed: false })
    expect(relation?.evidenceChunkId).toBeTruthy()
    const graph = json<{ nodes: { id: string; type: string; label: string }[]; edges: { type: string; source: string; target: string; origin?: string; confirmed?: boolean }[] }>(
      await client.get(`/api/graph?documentId=${quantumDocId}`),
    )
    const nodeIds = new Set(graph.nodes.map((node) => node.id))
    expect(nodeIds.has(`doc:${quantumDocId}`)).toBe(true)
    expect([...nodeIds].some((id) => id.startsWith('entity:'))).toBe(true)
    expect(graph.edges.some((edge) => edge.type === 'mentions')).toBe(true)
    expect(graph.edges.some((edge) => edge.type === 'entity_relation' && edge.origin === 'ai' && edge.confirmed === false)).toBe(true)

    // The chat model was called with C# chunk markers; prompts are not stored in logs/audit.
    expect(stub.chatCalls.length).toBeGreaterThanOrEqual(2)
    expect(stub.embedCalls.length).toBeGreaterThanOrEqual(2)
    expect(promptText(stub.chatCalls[0] ?? {})).toContain('<chunks>')
    const logs = await client.get('/api/system/logs?limit=200')
    expect(logs.body).not.toContain('Quantum computing uses qubits')
    // Internal embedding rows exist for both docs' chunks.
    const embeddingRows = await ctx.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM embeddings WHERE model_config_id = $1', [embeddingModelId])
    expect(Number(embeddingRows.rows[0]?.count)).toBeGreaterThanOrEqual(2)
  })
})

describe('semantic and hybrid search with real embeddings', () => {
  it('semantic search ranks the topically matching document first', async () => {
    const response = await client.get('/api/search?q=quantum&mode=semantic')
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ mode: string; results: { documentId: string; matchedBy: string; locator: { lineStart?: number } | null; relevance: number; snippet: string }[]; total: number }>(response)
    expect(body.mode).toBe('semantic')
    expect(body.results.length).toBeGreaterThan(0)
    expect(body.results[0]?.documentId).toBe(quantumDocId)
    expect(body.results[0]?.matchedBy).toBe('semantic')
    expect(body.results[0]?.relevance).toBeGreaterThan(0.9)
    expect(body.results[0]?.locator).toBeTruthy()
    expect(body.results[0]?.snippet.length).toBeGreaterThan(0)

    const finance = json<{ results: { documentId: string }[] }>(await client.get('/api/search?q=ETF%20diversification&mode=semantic'))
    expect(finance.results[0]?.documentId).toBe(financeDocId)
  })

  it('hybrid fuses lexical + semantic via RRF and reports matchedBy truthfully', async () => {
    const response = await client.get('/api/search?q=quantum&mode=hybrid')
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ mode: string; results: { documentId: string; chunkId: string | null; matchedBy: string; locator: unknown; relevance: number }[] }>(response)
    expect(body.mode).toBe('hybrid')
    const top = body.results.find((item) => item.documentId === quantumDocId)
    expect(top).toBeTruthy()
    expect(top?.locator).toBeTruthy()
    expect(['hybrid', 'semantic', 'keyword']).toContain(top?.matchedBy)
    expect(body.results.some((item) => item.matchedBy === 'hybrid')).toBe(true)
    // Filters still apply in hybrid mode.
    const filtered = json<{ results: { documentId: string }[] }>(await client.get(`/api/search?q=quantum&mode=hybrid&collectionId=${etfId}`))
    // AI-suggested (unconfirmed) collection does not count for filters, so no results yet.
    expect(filtered.results.some((item) => item.documentId === financeDocId)).toBe(false)
  })
})

describe('user-confirmed data survives AI re-runs', () => {
  it('confirms collection/tag/card, re-runs AI and keeps user-owned rows while replacing AI suggestions', async () => {
    // Confirm the AI collection + AI tag via the user call (replaces relations with origin user/confirmed true).
    const patched = await client.patch(`/api/documents/${quantumDocId}`, { collectionIds: [etfId], tagIds: [aiTagId] })
    expect(patched.statusCode, patched.body).toBe(200)
    const confirmed = json<DocDetail>(patched)
    expect(confirmed.collections).toEqual([{ id: etfId, name: 'ETF', origin: 'user', confirmed: true }])
    expect(confirmed.tags).toEqual([{ id: aiTagId, name: '量子计算', origin: 'user', confirmed: true }])

    // User edits an AI card: it becomes user-owned and must never be deleted by AI.
    const cards = await listCards(quantumDocId)
    const aiCard = cards.items.find((card) => card.origin === 'ai')
    expect(aiCard).toBeTruthy()
    userCardId = aiCard?.id ?? ''
    const edited = await client.patch(`/api/review/cards/${userCardId}`, { front: '用户编辑后的卡片问题' })
    expect(edited.statusCode, edited.body).toBe(200)
    expect(json<CardItem>(edited)).toMatchObject({ front: '用户编辑后的卡片问题', origin: 'user' })

    // AI re-run with different AI-owned content.
    stub.reset()
    stub.setChatResponder(secondExtraction)
    const process = await client.post(`/api/documents/${quantumDocId}/process`, { mode: 'ai' })
    expect(process.statusCode, process.body).toBe(202)
    await ctx.worker.drain()
    expect(stub.embedCalls.length).toBe(0) // ai mode does not regenerate embeddings

    const detail = json<DocDetail>(await client.get(`/api/documents/${quantumDocId}`))
    expect(detail).toMatchObject({ processingStatus: 'ready', aiStatus: 'ready', summary: '第二版摘要：量子网络与量子计算。' })
    expect(detail.keyPoints).toEqual(['第二版核心观点：量子纠缠支撑量子网络。'])
    // User-confirmed collection/tag survive; AI-owned suggestions are replaced.
    expect(detail.collections).toEqual([{ id: etfId, name: 'ETF', origin: 'user', confirmed: true }])
    const tags = detail.tags
    expect(tags).toHaveLength(2)
    expect(tags.find((tag) => tag.name === '量子计算')).toEqual({ id: aiTagId, name: '量子计算', origin: 'user', confirmed: true })
    expect(tags.find((tag) => tag.name === '量子网络')).toMatchObject({ name: '量子网络', origin: 'ai', confirmed: false })
    // The AI card was replaced; the user-edited card is preserved.
    const cardsAfter = await listCards(quantumDocId)
    expect(cardsAfter.items.find((card) => card.id === userCardId)).toMatchObject({ front: '用户编辑后的卡片问题', origin: 'user' })
    const secondAiCard = cardsAfter.items.find((card) => card.origin === 'ai')
    expect(secondAiCard?.front).toBe('第二版 AI 卡片：量子纠缠的作用？')
    secondAiCardFront = secondAiCard?.front ?? ''
    expect(cardsAfter.items).toHaveLength(2)
    // Entities/relations were replaced for this document.
    const relations = json<{ items: { relationType: string; origin: string; confirmed: boolean }[] }>(await client.get('/api/graph/relations'))
    expect(relations.items.some((item) => item.relationType === '应用于' && item.origin === 'ai')).toBe(true)
    expect(relations.items.some((item) => item.relationType === '使用')).toBe(false)
    // Graph now shows the confirmed collection + its ancestor hierarchy.
    const graph = json<{ nodes: { id: string; type: string }[]; edges: { type: string; origin?: string; confirmed?: boolean }[] }>(
      await client.get(`/api/graph?documentId=${quantumDocId}`),
    )
    expect(graph.nodes.some((node) => node.id === `collection:${etfId}`)).toBe(true)
    expect(graph.nodes.some((node) => node.id === `collection:${topId}`)).toBe(true)
    expect(graph.edges.some((edge) => edge.type === 'document_collection' && edge.origin === 'user' && edge.confirmed === true)).toBe(true)
    expect(graph.edges.some((edge) => edge.type === 'collection_parent')).toBe(true)
    // Search filter now includes the document through its confirmed collection.
    const filtered = json<{ results: { documentId: string }[] }>(await client.get(`/api/search?q=quantum&mode=hybrid&collectionId=${etfId}`))
    expect(filtered.results.some((item) => item.documentId === quantumDocId)).toBe(true)
  })

  it('marks AI failures visibly (partial + aiStatus failed) without overwriting old analysis, and recovers on retry', async () => {
    // Invalid extraction output: missing required fields -> validator retries once, then throws.
    stub.reset()
    stub.setChatResponder(() => JSON.stringify({ summary: '', keyPoints: 'not-an-array' }))
    const process = await client.post(`/api/documents/${quantumDocId}/process`, { mode: 'ai' })
    expect(process.statusCode, process.body).toBe(202)
    await ctx.worker.drain()
    let detail = json<DocDetail>(await client.get(`/api/documents/${quantumDocId}`))
    expect(detail.aiStatus).toBe('failed')
    expect(detail.processingStatus).toBe('partial')
    expect(String(detail.processingError)).toContain('AI 分析失败')
    // Old AI analysis is retained on failure (no partial/fake replacement).
    expect(detail.summary).toBe('第二版摘要：量子网络与量子计算。')
    const jobs = json<{ items: { id: string; status: string; error: string | null; attempts: number }[] }>(await client.get(`/api/jobs?documentId=${quantumDocId}&type=ai`))
    expect(jobs.items[0]?.status).toBe('failed')
    expect(jobs.items[0]?.error).toContain('未通过校验')
    // At least one correction retry was attempted.
    expect(stub.chatCalls.length).toBeGreaterThanOrEqual(2)

    // Retry after fixing the model output: job succeeds, document returns to ready.
    stub.setChatResponder(secondExtraction)
    const retry = await client.post(`/api/jobs/${jobs.items[0]?.id}/retry`)
    expect(retry.statusCode, retry.body).toBe(200)
    await ctx.worker.drain()
    detail = json<DocDetail>(await client.get(`/api/documents/${quantumDocId}`))
    expect(detail).toMatchObject({ aiStatus: 'ready', processingStatus: 'ready', processingError: null })
    const cards = await listCards(quantumDocId)
    expect(cards.items.find((card) => card.id === userCardId)).toBeTruthy()
    // The AI card replacement on retry did not duplicate rows.
    expect(cards.items.filter((card) => card.origin === 'ai')).toHaveLength(1)
    expect(secondAiCardFront).toBeTruthy()
  })
})

describe('RAG conversations', () => {
  let validConversationId = ''
  let insufficientConversationId = ''
  let invalidConversationId = ''
  let externalConversationId = ''

  it('answers with validated citations, stores messages/citations, and sends only retrieved sources', async () => {
    stub.reset()
    stub.setChatResponder(() => ragAnswer())
    const created = await client.post('/api/conversations', { mode: 'qa' })
    expect(created.statusCode, created.body).toBe(200)
    validConversationId = json<{ id: string }>(created).id
    const response = await client.post(`/api/conversations/${validConversationId}/messages`, {
      question: 'What does quantum computing use?',
      documentIds: [quantumDocId],
    })
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ userMessage: MessageItem; assistantMessage: MessageItem }>(response)
    expect(body.userMessage.role).toBe('user')
    expect(body.userMessage.content).toBe('What does quantum computing use?')
    expect(body.assistantMessage.role).toBe('assistant')
    expect(body.assistantMessage.content).toContain('Quantum computing uses qubits.')
    expect(body.assistantMessage.content).toContain('[S1]')
    expect(body.assistantMessage.metadata).toMatchObject({
      insufficient: false,
      provider: 'openai-compatible',
      model: 'stub-chat',
      mode: 'qa',
      citations: 1,
    })
    expect((body.assistantMessage.metadata?.facts as { text: string }[])[0]?.text).toBe('Quantum computing uses qubits.')
    expect((body.assistantMessage.metadata?.inferences as { text: string }[])[0]?.text).toContain('密码学')
    expect(body.assistantMessage.citations).toHaveLength(1)
    const citation = body.assistantMessage.citations[0]
    expect(citation).toMatchObject({
      marker: 'S1',
      documentId: quantumDocId,
      documentTitle: 'quantum-notes',
      quote: 'Quantum computing uses qubits.',
    })
    expect(citation?.chunkId).toBeTruthy()
    expect(citation?.locator).toMatchObject({ lineStart: expect.any(Number) })

    // Model request contains instructions + retrieved chunk text + question (never the whole original file path).
    expect(stub.chatCalls.length).toBe(1)
    const sent = promptText(stub.chatCalls[0] ?? {})
    expect(sent).toContain('Quantum computing uses qubits.')
    expect(sent).toContain('What does quantum computing use?')
    expect(sent).toContain('S1')
    // Only the selected document's chunk was included.
    expect(sent).not.toContain('ETF diversification')

    // Persisted conversation: messages + validated citations + auto title.
    const detail = json<{ id: string; title: string; messages: MessageItem[]; mode: string }>(await client.get(`/api/conversations/${validConversationId}`))
    expect(detail.messages).toHaveLength(2)
    expect(detail.messages[1]?.citations).toHaveLength(1)
    expect(detail.messages[1]?.citations[0]).toMatchObject({ marker: 'S1', documentId: quantumDocId, quote: 'Quantum computing uses qubits.' })
    expect(detail.messages[1]?.citations[0]?.id).toBe(citation?.id)
    expect(detail.title).toBe('What does quantum computing use?'.slice(0, 30))
    expect(detail.mode).toBe('qa')
    // Audit recorded the message without content.
    const audit = await client.get('/api/system/audit?limit=100')
    expect(audit.body).toContain('conversation.message')
    expect(audit.body).not.toContain('What does quantum computing use?')
  })

  it('returns an honest insufficient answer without calling the model when nothing relevant is found', async () => {
    stub.reset()
    stub.setChatResponder(() => JSON.stringify({ facts: [{ text: 'should not be used', sources: ['S99'] }], inferences: [], insufficient: false }))
    const created = await client.post('/api/conversations', { mode: 'qa' })
    insufficientConversationId = json<{ id: string }>(created).id
    const response = await client.post(`/api/conversations/${insufficientConversationId}/messages`, { question: 'xyzzy plugh' })
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ assistantMessage: MessageItem }>(response)
    expect(body.assistantMessage.metadata).toMatchObject({ insufficient: true, citations: 0 })
    expect(body.assistantMessage.citations).toEqual([])
    expect(body.assistantMessage.content).toContain('未在知识库中找到')
    expect(stub.chatCalls.length).toBe(0) // no model call without sources
    const detail = json<{ messages: MessageItem[] }>(await client.get(`/api/conversations/${insufficientConversationId}`))
    expect(detail.messages).toHaveLength(2)
    expect(detail.messages[0]?.content).toBe('xyzzy plugh')
    expect(detail.messages[1]?.metadata).toMatchObject({ insufficient: true })
  })

  it('rejects fabricated citations with 502 AI_RESPONSE_INVALID and rolls back the exchange', async () => {
    stub.reset()
    stub.setChatResponder(() =>
      JSON.stringify({
        facts: [{ text: '编造的结论', sources: ['S99'], quote: '不存在的引文' }],
        inferences: [],
        insufficient: false,
      }),
    )
    const created = await client.post('/api/conversations', { mode: 'qa' })
    invalidConversationId = json<{ id: string }>(created).id
    const response = await client.post(`/api/conversations/${invalidConversationId}/messages`, {
      question: 'What does quantum computing use?',
      documentIds: [quantumDocId],
    })
    expect(response.statusCode).toBe(502)
    expect(errorCode(response)).toBe('AI_RESPONSE_INVALID')
    // One correction retry happened, then the request failed.
    expect(stub.chatCalls.length).toBeGreaterThanOrEqual(2)
    // Nothing was stored (user message rolled back too).
    const detail = json<{ messages: MessageItem[] }>(await client.get(`/api/conversations/${invalidConversationId}`))
    expect(detail.messages).toEqual([])
    const citations = await ctx.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM citations WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = $1)', [invalidConversationId])
    expect(Number(citations.rows[0]?.count)).toBe(0)

    // A non-verbatim quote (source exists but quote not in chunk) is also rejected.
    stub.reset()
    stub.setChatResponder(() =>
      JSON.stringify({
        facts: [{ text: '结论', sources: ['S1'], quote: '这是一段原文中不存在的引文。' }],
        inferences: [],
        insufficient: false,
      }),
    )
    const second = await client.post(`/api/conversations/${invalidConversationId}/messages`, {
      question: 'What does quantum computing use?',
      documentIds: [quantumDocId],
    })
    expect(second.statusCode).toBe(502)
    expect(errorCode(second)).toBe('AI_RESPONSE_INVALID')
    expect(json<{ messages: MessageItem[] }>(await client.get(`/api/conversations/${invalidConversationId}`)).messages).toEqual([])
  })

  it('gates external models behind externalAiConsent and audits external calls', async () => {
    // Register an external chat model pointing at the local stub and make it the default.
    const external = await client.post('/api/models', {
      role: 'chat',
      provider: 'openai-compatible',
      label: 'External Stub Chat',
      baseUrl: `${stub.url}/v1`,
      model: 'stub-chat-external',
      apiKey: 'sk-external-secret',
      isExternal: true,
      isDefault: true,
    })
    expect(external.statusCode, external.body).toBe(200)
    const externalId = json<{ id: string; isExternal: boolean; isDefault: boolean }>(external).id
    expect(json<{ isExternal: boolean; isDefault: boolean }>(external)).toMatchObject({ isExternal: true, isDefault: true })
    // Old chat model is no longer default.
    const models = json<{ items: { id: string; role: string; isDefault: boolean }[] }>(await client.get('/api/models')).items
    expect(models.filter((item) => item.role === 'chat' && item.isDefault)).toHaveLength(1)
    expect(models.find((item) => item.id === chatModelId)?.isDefault).toBe(false)

    // Consistency: both the test endpoint and RAG refuse without consent.
    const testRefused = await client.post(`/api/models/${externalId}/test`)
    expect(testRefused.statusCode).toBe(403)
    expect(errorCode(testRefused)).toBe('EXTERNAL_AI_CONSENT_REQUIRED')
    stub.reset()
    stub.setChatResponder(() => ragAnswer())
    const created = await client.post('/api/conversations', { mode: 'qa' })
    externalConversationId = json<{ id: string }>(created).id
    const refused = await client.post(`/api/conversations/${externalConversationId}/messages`, {
      question: 'What does quantum computing use?',
      documentIds: [quantumDocId],
    })
    expect(refused.statusCode).toBe(403)
    expect(errorCode(refused)).toBe('EXTERNAL_AI_CONSENT_REQUIRED')
    expect(stub.chatCalls.length).toBe(0)
    expect(json<{ messages: MessageItem[] }>(await client.get(`/api/conversations/${externalConversationId}`)).messages).toEqual([])

    // Enable consent: external model test + RAG call succeed and are audited.
    const consent = await client.patch('/api/settings', { externalAiConsent: true })
    expect(consent.statusCode, consent.body).toBe(200)
    expect(json<{ externalAiConsent: boolean; externalAiConsentAt: string | null }>(consent)).toMatchObject({ externalAiConsent: true })
    expect(json<{ externalAiConsentAt: string | null }>(consent).externalAiConsentAt).toBeTruthy()

    const testOk = await client.post(`/api/models/${externalId}/test`)
    expect(testOk.statusCode, testOk.body).toBe(200)
    expect(json<{ ok: boolean; message: string; latencyMs: number }>(testOk)).toMatchObject({ ok: true, latencyMs: expect.any(Number) })
    expect(stub.chatCalls.length).toBeGreaterThanOrEqual(1)

    stub.reset()
    const allowed = await client.post(`/api/conversations/${externalConversationId}/messages`, {
      question: 'What does quantum computing use?',
      documentIds: [quantumDocId],
    })
    expect(allowed.statusCode, allowed.body).toBe(200)
    const body = json<{ assistantMessage: MessageItem }>(allowed)
    expect(body.assistantMessage.metadata).toMatchObject({ provider: 'openai-compatible', model: 'stub-chat-external' })
    expect(body.assistantMessage.citations).toHaveLength(1)
    // Audit/consent events recorded without prompts or keys.
    const audit = await client.get('/api/system/audit?limit=100')
    expect(audit.body).toContain('ai.external_consent')
    expect(audit.body).toContain('ai.external_call')
    expect(audit.body).toContain('model.test')
    expect(audit.body).not.toContain('sk-external-secret')
    expect(audit.body).not.toContain('What does quantum computing use?')

    // Disabling consent blocks external calls again.
    const off = await client.patch('/api/settings', { externalAiConsent: false })
    expect(json<{ externalAiConsent: boolean }>(off).externalAiConsent).toBe(false)
    const blocked = await client.post(`/api/conversations/${externalConversationId}/messages`, { question: 'What does quantum computing use?' })
    expect(blocked.statusCode).toBe(403)
    expect(errorCode(blocked)).toBe('EXTERNAL_AI_CONSENT_REQUIRED')
  })

  it('supports conversation rename/delete and lists message counts', async () => {
    const list = json<{ items: { id: string; messageCount?: number }[] }>(await client.get('/api/conversations'))
    const entry = list.items.find((item) => item.id === validConversationId)
    expect(entry?.messageCount).toBe(2)
    const renamed = await client.patch(`/api/conversations/${validConversationId}`, { title: '量子计算问答' })
    expect(renamed.statusCode, renamed.body).toBe(200)
    expect(json<{ title: string }>(renamed).title).toBe('量子计算问答')
    expect((await client.patch('/api/conversations/00000000-0000-4000-8000-000000000000', { title: 'x' })).statusCode).toBe(404)
    const deleted = await client.delete(`/api/conversations/${insufficientConversationId}`)
    expect(deleted.statusCode, deleted.body).toBe(200)
    expect((await client.get(`/api/conversations/${insufficientConversationId}`)).statusCode).toBe(404)
    // Citations of the deleted conversation are gone (cascade).
    const citeCount = await ctx.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM citations WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = $1)', [validConversationId])
    expect(Number(citeCount.rows[0]?.count)).toBe(1)
  })
})
