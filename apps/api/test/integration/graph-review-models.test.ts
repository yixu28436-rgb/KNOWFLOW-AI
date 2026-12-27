/**
 * Integration tests for the knowledge graph (entity/relation CRUD + merge),
 * learning & review (SM-2 via API, plans, due queue, stats, weekly summary),
 * model configuration (default switching, key handling, validation) and
 * system endpoints. No AI calls are made (a chat model is configured for
 * config tests but never invoked).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  TestClient,
  createTestApp,
  errorCode,
  json,
  textFixture,
  type TestApp,
} from './helpers.ts'

let ctx: TestApp
let app: TestApp['app']
let client: TestClient
let etfId = ''
let doc1 = ''
let doc2 = ''
const cardIds: string[] = []

type Entity = { id: string; name: string; entityType: string; description: string | null; aliases: string[]; origin: string; confirmed: boolean }
type Relation = { id: string; sourceEntityId: string; targetEntityId: string; relationType: string; sourceEntityName?: string; targetEntityName?: string; origin: string; confirmed: boolean; evidenceChunkId: string | null }

async function createEntity(name: string, entityType = 'concept', extra: Record<string, unknown> = {}): Promise<Entity> {
  const response = await client.post('/api/graph/entities', { name, entityType, ...extra })
  expect(response.statusCode, response.body).toBe(200)
  return json<Entity>(response)
}

async function createRelation(sourceEntityId: string, targetEntityId: string, relationType: string): Promise<Relation> {
  const response = await client.post('/api/graph/relations', { sourceEntityId, targetEntityId, relationType })
  expect(response.statusCode, response.body).toBe(200)
  return json<Relation>(response)
}

async function listRelations(query = ''): Promise<Relation[]> {
  const response = await client.get(`/api/graph/relations${query}`)
  expect(response.statusCode, response.body).toBe(200)
  return json<{ items: Relation[] }>(response).items
}

async function createCard(documentId: string, front: string, back: string): Promise<{ id: string; origin: string; dueAt: string }> {
  const response = await client.post('/api/review/cards', { documentId, front, back })
  expect(response.statusCode, response.body).toBe(200)
  return json(response)
}

beforeAll(async () => {
  ctx = await createTestApp()
  app = ctx.app
  client = new TestClient(app)
  await client.setupOwner()
  const collections = json<{ items: { id: string; name: string }[] }>(await client.get('/api/collections')).items
  etfId = collections.find((item) => item.name === 'ETF')?.id ?? ''
  const upload = await client.upload('/api/documents/upload', [
    { filename: 'graph-doc.txt', content: textFixture('Alpha Beta Gamma knowledge graph content for review cards.') },
    { filename: 'review-doc.txt', content: textFixture('Second review document about spaced repetition schedules.') },
  ])
  const uploaded = json<{ uploaded: { id: string; originalFilename: string }[] }>(upload).uploaded
  doc1 = uploaded.find((doc) => doc.originalFilename === 'graph-doc.txt')?.id ?? ''
  doc2 = uploaded.find((doc) => doc.originalFilename === 'review-doc.txt')?.id ?? ''
  await ctx.worker.drain()
  const assign = await client.patch(`/api/documents/${doc1}`, { collectionIds: [etfId] })
  expect(assign.statusCode, assign.body).toBe(200)
})

afterAll(async () => {
  await ctx.close()
})

describe('knowledge graph entities and relations', () => {
  it('creates, validates and lists entities with normalised uniqueness', async () => {
    const alpha = await createEntity('  Alpha  ', 'concept', { description: '第一个实体', aliases: ['A1', 'A1'] })
    expect(alpha).toMatchObject({ name: 'Alpha', entityType: 'concept', origin: 'user', confirmed: true })
    expect(alpha.aliases).toEqual(['A1'])
    const beta = await createEntity('Beta', 'concept')
    const gamma = await createEntity('Gamma', 'other')
    // Duplicate (case-insensitive) same type is rejected; different type is allowed.
    const dup = await client.post('/api/graph/entities', { name: 'alpha', entityType: 'concept' })
    expect(dup.statusCode).toBe(409)
    expect(errorCode(dup)).toBe('DUPLICATE')
    const otherType = await createEntity('ALPHA', 'term')
    expect(otherType.entityType).toBe('term')
    // Validation.
    expect((await client.post('/api/graph/entities', { name: '', entityType: 'concept' })).statusCode).toBe(400)
    expect((await client.post('/api/graph/entities', { name: 'X', entityType: '' })).statusCode).toBe(400)
    // List + search.
    const all = json<{ items: Entity[] }>(await client.get('/api/graph/entities?limit=100'))
    expect(all.items.length).toBeGreaterThanOrEqual(4)
    const searched = json<{ items: Entity[] }>(await client.get('/api/graph/entities?q=alph'))
    expect(searched.items.map((item) => item.name).sort()).toEqual(['ALPHA', 'Alpha'])
    // Edit marks user/confirmed and validates uniqueness.
    const updated = await client.patch(`/api/graph/entities/${beta.id}`, { description: '贝塔', aliases: ['B'] })
    expect(updated.statusCode, updated.body).toBe(200)
    expect(json<Entity>(updated)).toMatchObject({ description: '贝塔', aliases: ['B'], origin: 'user', confirmed: true })
    const clash = await client.patch(`/api/graph/entities/${beta.id}`, { name: 'Alpha' })
    expect(clash.statusCode).toBe(409)
    expect((await client.patch(`/api/graph/entities/${beta.id}`, { name: 'Beta2' })).statusCode).toBe(200)
    await client.patch(`/api/graph/entities/${beta.id}`, { name: 'Beta' })
    // Save ids on the test module for later blocks via closure variables.
    alphaEntity = alpha.id
    betaEntity = beta.id
    gammaEntity = gamma.id
  })

  it('creates relations, rejects duplicates/self-loops, edits and deletes them', async () => {
    const created = await createRelation(alphaEntity, betaEntity, ' 相关 ')
    expect(created).toMatchObject({ relationType: '相关', origin: 'user', confirmed: true, sourceEntityName: 'Alpha', targetEntityName: 'Beta' })
    const dup = await client.post('/api/graph/relations', { sourceEntityId: alphaEntity, targetEntityId: betaEntity, relationType: '相关' })
    expect(dup.statusCode).toBe(409)
    expect(errorCode(dup)).toBe('DUPLICATE')
    const selfLoop = await client.post('/api/graph/relations', { sourceEntityId: alphaEntity, targetEntityId: alphaEntity, relationType: '自环' })
    expect(selfLoop.statusCode).toBe(400)
    const missing = await client.post('/api/graph/relations', { sourceEntityId: alphaEntity, targetEntityId: '00000000-0000-4000-8000-000000000000', relationType: 'x' })
    expect(missing.statusCode).toBe(400)
    // Listing by entity and globally.
    const byAlpha = await listRelations(`?entityId=${alphaEntity}`)
    expect(byAlpha.some((item) => item.id === created.id)).toBe(true)
    expect(byAlpha.every((item) => item.sourceEntityId === alphaEntity || item.targetEntityId === alphaEntity)).toBe(true)
    // PATCH marks the relation user-owned; a type conflict on the same endpoints is rejected.
    await createRelation(alphaEntity, gammaEntity, '影响')
    await createRelation(alphaEntity, betaEntity, '影响')
    const patched = await client.patch(`/api/graph/relations/${created.id}`, { relationType: '关联' })
    expect(patched.statusCode, patched.body).toBe(200)
    expect(json<Relation>(patched)).toMatchObject({ relationType: '关联', origin: 'user', confirmed: true })
    const conflict = await client.patch(`/api/graph/relations/${created.id}`, { relationType: '影响' })
    expect(conflict.statusCode).toBe(409)
    // Deleting an entity cascades its relations.
    const del = await client.delete(`/api/graph/entities/${gammaEntity}`)
    expect(del.statusCode, del.body).toBe(200)
    expect((await listRelations()).some((item) => item.sourceEntityId === gammaEntity)).toBe(false)
    expect((await client.delete(`/api/graph/entities/${gammaEntity}`)).statusCode).toBe(404)
    // Re-create Gamma for the merge test.
    gammaEntity = (await createEntity('Gamma', 'other')).id
  })

  it('merges entities: moves mentions/relations, dedupes conflicting relations, drops self-loops', async () => {
    const src = await createEntity('源实体', 'concept')
    const dst = await createEntity('目标实体', 'concept', { aliases: ['旧别名'] })
    const other = await createEntity('其他实体', 'concept')
    // src<->dst and shared relations that collide after merge.
    await createRelation(src.id, other.id, '关联')
    await createRelation(dst.id, other.id, '关联')
    await createRelation(src.id, dst.id, '指向')
    await createRelation(other.id, src.id, '反向')
    const before = (await listRelations()).length
    const merged = await client.post(`/api/graph/entities/${src.id}/merge`, { targetId: dst.id })
    expect(merged.statusCode, merged.body).toBe(200)
    const body = json<{ ok: boolean; mergedIntoId: string; entity: Entity }>(merged)
    expect(body.ok).toBe(true)
    expect(body.mergedIntoId).toBe(dst.id)
    expect(body.entity.aliases).toContain('源实体')
    expect(body.entity.aliases).toContain('旧别名')
    expect(body.entity.origin).toBe('user')
    // Source is gone; only one 关联 dst→other remains; no self-loops.
    const entities = json<{ items: Entity[] }>(await client.get('/api/graph/entities?q=源实体'))
    expect(entities.items.some((item) => item.id === src.id)).toBe(false)
    const relations = await listRelations()
    const mergedRelations = relations.filter((item) => item.sourceEntityId === dst.id || item.targetEntityId === dst.id)
    expect(mergedRelations.filter((item) => item.relationType === '关联' && item.sourceEntityId === dst.id && item.targetEntityId === other.id)).toHaveLength(1)
    expect(mergedRelations.filter((item) => item.relationType === '反向' && item.sourceEntityId === other.id && item.targetEntityId === dst.id)).toHaveLength(1)
    expect(mergedRelations.some((item) => item.relationType === '指向')).toBe(false)
    expect(mergedRelations.every((item) => item.sourceEntityId !== item.targetEntityId)).toBe(true)
    expect(relations.length).toBeLessThan(before)
    // Merge validation.
    expect((await client.post(`/api/graph/entities/${dst.id}/merge`, { targetId: dst.id })).statusCode).toBe(400)
    expect((await client.post(`/api/graph/entities/${dst.id}/merge`, { targetId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404)
    // Cleanup: delete the merged target and its relations.
    expect((await client.delete(`/api/graph/entities/${dst.id}`)).statusCode).toBe(200)
  })

  it('builds a graph response with namespaced nodes/edges, search and deterministic limits', async () => {
    // q matches entities even when no document mentions them.
    const graph = json<{ nodes: { id: string; type: string; label: string; entityId?: string }[]; edges: { id: string; type: string; source: string; target: string }[]; truncated: boolean }>(
      await client.get('/api/graph?q=Alpha'),
    )
    const entityNodes = graph.nodes.filter((node) => node.type === 'entity')
    expect(entityNodes.map((node) => node.label)).toContain('Alpha')
    expect(entityNodes.every((node) => node.id.startsWith('entity:'))).toBe(true)
    expect(typeof graph.truncated).toBe('boolean')
    // No mentions exist (no AI extraction here), so mention edges are absent.
    expect(graph.edges.some((edge) => edge.type === 'mentions')).toBe(false)
    // Node limit is enforced and flagged.
    const limited = json<{ nodes: unknown[]; truncated: boolean }>(await client.get('/api/graph?q=Alpha&limit=1'))
    expect(limited.nodes.length).toBeLessThanOrEqual(1)
    expect(limited.truncated).toBe(true)
    // Document filter returns the document node plus its confirmed collection hierarchy.
    const docGraph = json<{ nodes: { id: string; type: string }[]; edges: { type: string; origin?: string; confirmed?: boolean }[] }>(
      await client.get(`/api/graph?documentId=${doc1}`),
    )
    expect(docGraph.nodes.some((node) => node.id === `doc:${doc1}`)).toBe(true)
    expect(docGraph.nodes.some((node) => node.id === `collection:${etfId}`)).toBe(true)
    expect(docGraph.edges.some((edge) => edge.type === 'document_collection' && edge.origin === 'user' && edge.confirmed === true)).toBe(true)
    // Filters validate ids.
    expect((await client.get('/api/graph?documentId=00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
    expect((await client.get('/api/graph?limit=999')).statusCode).toBe(400)
    expect((await client.get('/api/graph/relations?entityId=bad')).statusCode).toBe(400)
  })
})

let alphaEntity = ''
let betaEntity = ''
let gammaEntity = ''

describe('learning and review', () => {
  it('creates user cards (due immediately) and paginates/filters them', async () => {
    const c1 = await createCard(doc1, 'Q1: What is Alpha?', 'A1: The first entity.')
    const c2 = await createCard(doc1, 'Q2: What is Beta?', 'A2: The second entity.')
    const c3 = await createCard(doc1, 'Q3: What is Gamma?', 'A3: The third entity.')
    const c4 = await createCard(doc2, 'Q4: What is spaced repetition?', 'A4: A review schedule.')
    cardIds.push(c1.id, c2.id, c3.id, c4.id)
    expect(c1.origin).toBe('user')
    expect(c1.dueAt).toBeTruthy()
    const listed = json<{ items: { id: string; documentTitle: string; origin: string; repetitions: number; intervalDays: number; easeFactor: number; dueAt: string | null }[]; total: number; page: number; pageSize: number }>(
      await client.get(`/api/review/cards?documentId=${doc1}`),
    )
    expect(listed.total).toBe(3)
    expect(listed.items.every((item) => item.origin === 'user' && item.repetitions === 0 && item.intervalDays === 0)).toBe(true)
    expect(listed.items[0]?.documentTitle).toBe('graph-doc')
    const searched = json<{ items: { id: string }[]; total: number }>(await client.get('/api/review/cards?q=Gamma'))
    expect(searched.items.map((item) => item.id)).toContain(c3.id)
    const paged = json<{ items: unknown[]; total: number; page: number; pageSize: number }>(await client.get('/api/review/cards?page=1&pageSize=2'))
    expect(paged.items).toHaveLength(2)
    expect(paged.total).toBe(4)
    // Validation: missing document / empty fields.
    expect((await client.post('/api/review/cards', { documentId: '00000000-0000-4000-8000-000000000000', front: 'f', back: 'b' })).statusCode).toBe(404)
    expect((await client.post('/api/review/cards', { documentId: doc1, front: '', back: 'b' })).statusCode).toBe(400)
    expect((await client.post('/api/review/cards', { documentId: doc1, front: 'f', back: 'b', chunkId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400)
  })

  it('plans scope the due queue and enforce daily limits', async () => {
    const created = await client.post('/api/review/plans', { name: 'ETF 复习计划', collectionIds: [etfId], dailyLimit: 2 })
    expect(created.statusCode, created.body).toBe(200)
    const plan = json<{ id: string; name: string; collectionIds: string[]; dailyLimit: number }>(created)
    expect(plan).toMatchObject({ name: 'ETF 复习计划', collectionIds: [etfId], dailyLimit: 2 })
    planId = plan.id
    // Due queue with plan: only doc1's cards (scoped to ETF), limited by dailyLimit.
    const due = json<{ items: { id: string; documentId: string }[]; plan?: { id: string }; totals: { due: number; new: number } }>(
      await client.get(`/api/review/due?planId=${planId}`),
    )
    expect(due.plan?.id).toBe(planId)
    expect(due.items).toHaveLength(2)
    expect(due.items.every((item) => item.documentId === doc1)).toBe(true)
    expect(due.totals).toEqual({ due: 3, new: 3 })
    // Without a plan: all 4 cards are due.
    const all = json<{ items: { id: string }[]; totals: { due: number; new: number } }>(await client.get('/api/review/due'))
    expect(all.items).toHaveLength(4)
    expect(all.totals).toEqual({ due: 4, new: 4 })
    // Plan CRUD validation.
    expect((await client.post('/api/review/plans', { name: '坏计划', collectionIds: ['00000000-0000-4000-8000-000000000000'] })).statusCode).toBe(400)
    expect((await client.post('/api/review/plans', { name: 'x', dailyLimit: 0 })).statusCode).toBe(400)
    expect((await client.get('/api/review/due?planId=00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
    const named = await client.patch(`/api/review/plans/${planId}`, { name: 'ETF 计划（改名）' })
    expect(named.statusCode, named.body).toBe(200)
    expect(json<{ name: string; dailyLimit: number }>(named)).toMatchObject({ name: 'ETF 计划（改名）', dailyLimit: 2 })
    expect(json<{ items: unknown[] }>(await client.get('/api/review/plans')).items).toHaveLength(1)
  })

  it('schedules reviews via SM-2 through the API and reflects them in the due queue', async () => {
    const first = await client.post(`/api/review/cards/${cardIds[0]}/review`, { rating: 3 })
    expect(first.statusCode, first.body).toBe(200)
    const firstBody = json<{ card: { repetitions: number; intervalDays: number; easeFactor: number; dueAt: string; lastReviewedAt: string }; nextDueAt: string; intervalDays: number }>(first)
    expect(firstBody.intervalDays).toBe(1)
    expect(firstBody.card).toMatchObject({ repetitions: 1, intervalDays: 1, easeFactor: 2.5 })
    expect(new Date(firstBody.nextDueAt).getTime()).toBeGreaterThan(Date.now())
    expect(firstBody.card.lastReviewedAt).toBeTruthy()
    // After one review, the plan-scoped daily limit leaves 1 slot and the card is no longer due.
    const due1 = json<{ items: { id: string }[]; totals: { due: number; new: number } }>(await client.get(`/api/review/due?planId=${planId}`))
    expect(due1.items.map((item) => item.id)).toEqual([cardIds[1]])
    expect(due1.totals).toEqual({ due: 2, new: 2 })
    // Hard (2): interval 1, ease 2.35. Daily limit (2) is now exhausted in scope.
    const second = await client.post(`/api/review/cards/${cardIds[1]}/review`, { rating: 2 })
    expect(second.statusCode, second.body).toBe(200)
    const secondBody = json<{ card: { repetitions: number; intervalDays: number; easeFactor: number }; intervalDays: number }>(second)
    expect(secondBody.intervalDays).toBe(1)
    expect(secondBody.card).toMatchObject({ repetitions: 1, intervalDays: 1, easeFactor: 2.35 })
    const due2 = json<{ items: unknown[]; totals: { due: number; new: number } }>(await client.get(`/api/review/due?planId=${planId}`))
    expect(due2.items).toEqual([]) // dailyLimit 2 reached in scope for today
    expect(due2.totals).toEqual({ due: 1, new: 1 })
    // Rating validation.
    expect((await client.post(`/api/review/cards/${cardIds[2]}/review`, { rating: 5 })).statusCode).toBe(400)
    expect((await client.post(`/api/review/cards/${cardIds[2]}/review`, { rating: 0 })).statusCode).toBe(400)
    expect((await client.post('/api/review/cards/00000000-0000-4000-8000-000000000000/review', { rating: 3 })).statusCode).toBe(404)
  })

  it('reports review stats and a deterministic weekly summary', async () => {
    const stats = json<{
      totalCards: number
      dueToday: number
      newCards: number
      learning: number
      mastered: number
      reviewedToday: number
      reviewedThisWeek: number
      streakDays: number
      dueByDay: { date: string; count: number }[]
    }>(await client.get('/api/review/stats'))
    expect(stats.totalCards).toBe(4)
    expect(stats.newCards).toBe(2) // card3 + card4 (card1/card2 have been reviewed)
    expect(stats.learning).toBe(2) // card1 + card2 have repetitions>0 and interval<21
    expect(stats.mastered).toBe(0)
    expect(stats.reviewedToday).toBe(2)
    expect(stats.reviewedThisWeek).toBe(2)
    expect(stats.streakDays).toBe(1)
    expect(stats.dueByDay).toHaveLength(7)
    // Today's bucket counts the two new cards (due immediately / overdue); tomorrow counts the two learning cards.
    expect(stats.dueByDay[0]?.count).toBe(2)
    expect(stats.dueByDay[1]?.count).toBe(2)
    expect(stats.dueToday).toBe(2)

    const summary = json<{
      weekStart: string
      weekEnd: string
      newDocuments: number
      cardsReviewed: number
      cardsCreated: number
      dueRemaining: number
      byCollection: { id: string; name: string; reviewed: number }[]
      summaryText: string
    }>(await client.get('/api/review/weekly-summary'))
    expect(summary.weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(summary.weekEnd).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(new Date(`${summary.weekEnd}T00:00:00.000Z`).getTime() - new Date(`${summary.weekStart}T00:00:00.000Z`).getTime()).toBe(6 * 86_400_000)
    expect(summary.newDocuments).toBe(2)
    expect(summary.cardsReviewed).toBe(2)
    expect(summary.cardsCreated).toBe(4)
    expect(summary.dueRemaining).toBe(2)
    expect(summary.byCollection).toEqual([{ id: etfId, name: 'ETF', reviewed: 2 }])
    expect(summary.summaryText).toContain('新增资料 2 份')
    expect(summary.summaryText).toContain('复习卡片 2 次')
    expect(summary.summaryText).toContain('新建卡片 4 张')
    expect(summary.summaryText).toContain('当前仍有 2 张卡片待复习')
    expect(summary.summaryText).toContain('ETF 2 次')
  })

  it('edits and deletes cards, and deleting a plan removes its scope', async () => {
    const edited = await client.patch(`/api/review/cards/${cardIds[2]}`, { front: '修改后的问题：Gamma', back: '修改后的答案' })
    expect(edited.statusCode, edited.body).toBe(200)
    expect(json<{ origin: string; front: string }>(edited)).toMatchObject({ origin: 'user', front: '修改后的问题：Gamma' })
    const found = json<{ items: { id: string }[] }>(await client.get('/api/review/cards?q=' + encodeURIComponent('修改后的问题')))
    expect(found.items.map((item) => item.id)).toContain(cardIds[2])
    const delCard = await client.delete(`/api/review/cards/${cardIds[3]}`)
    expect(delCard.statusCode, delCard.body).toBe(200)
    expect((await client.delete(`/api/review/cards/${cardIds[3]}`)).statusCode).toBe(404)
    const stats = json<{ totalCards: number; dueToday: number }>(await client.get('/api/review/stats'))
    expect(stats.totalCards).toBe(3)
    expect(stats.dueToday).toBe(1)
    // Raising the plan's daily limit makes the remaining scoped card due again.
    const raised = await client.patch(`/api/review/plans/${planId}`, { dailyLimit: 10 })
    expect(raised.statusCode, raised.body).toBe(200)
    expect(json<{ dailyLimit: number }>(raised).dailyLimit).toBe(10)
    const dueAfterRaise = json<{ items: { id: string }[]; totals: { due: number; new: number } }>(await client.get(`/api/review/due?planId=${planId}`))
    expect(dueAfterRaise.items.map((item) => item.id)).toEqual([cardIds[2]])
    expect(dueAfterRaise.totals).toEqual({ due: 1, new: 1 })
    // Deleting the plan: due endpoint then 404s for it; plan list empty.
    const delPlan = await client.delete(`/api/review/plans/${planId}`)
    expect(delPlan.statusCode).toBe(200)
    expect((await client.get(`/api/review/due?planId=${planId}`)).statusCode).toBe(404)
    expect(json<{ items: unknown[] }>(await client.get('/api/review/plans')).items).toEqual([])
    expect((await client.patch(`/api/review/plans/${planId}`, { name: 'x' })).statusCode).toBe(404)
  })
})

let planId = ''

describe('model configuration', () => {
  const API_KEY = 'sk-super-secret-model-key'

  it('encrypts keys, defaults one model per role and never leaks secrets', async () => {
    const noKey = await client.post('/api/models', { role: 'chat', provider: 'deepseek', label: 'DeepSeek', model: 'deepseek-chat' })
    expect(noKey.statusCode).toBe(400)
    expect(errorCode(noKey)).toBe('VALIDATION_ERROR')
    const deepseek = await client.post('/api/models', { role: 'chat', provider: 'deepseek', label: 'DeepSeek Chat', model: 'deepseek-chat', apiKey: API_KEY })
    expect(deepseek.statusCode, deepseek.body).toBe(200)
    const ds = json<{ id: string; baseUrl: string; isExternal: boolean; hasApiKey: boolean; isDefault: boolean; keyUnusable?: boolean }>(deepseek)
    expect(ds).toMatchObject({ baseUrl: 'https://api.deepseek.com/v1', isExternal: true, hasApiKey: true, isDefault: true, keyUnusable: false })
    expect(deepseek.body).not.toContain(API_KEY)
    expect(deepseek.body).not.toContain('ciphertext')
    const listing = await client.get('/api/models')
    expect(listing.body).not.toContain(API_KEY)
    expect(listing.body).not.toContain('v1.')
    // Second chat model is not default; switching default unsets the first.
    const local = await client.post('/api/models', {
      role: 'chat',
      provider: 'openai-compatible',
      label: 'Local Compatible',
      baseUrl: 'http://127.0.0.1:9999/v1',
      model: 'local-chat',
      isExternal: false,
    })
    expect(local.statusCode, local.body).toBe(200)
    const localModel = json<{ id: string; isDefault: boolean; isExternal: boolean; hasApiKey: boolean }>(local)
    expect(localModel).toMatchObject({ isDefault: false, isExternal: false, hasApiKey: false })
    const switched = await client.patch(`/api/models/${localModel.id}`, { isDefault: true })
    expect(switched.statusCode, switched.body).toBe(200)
    expect(json<{ isDefault: boolean }>(switched).isDefault).toBe(true)
    let models = json<{ items: { id: string; role: string; isDefault: boolean; enabled: boolean }[] }>(await client.get('/api/models')).items
    expect(models.filter((item) => item.role === 'chat' && item.isDefault).map((item) => item.id)).toEqual([localModel.id])
    // Explicitly unsetting the default promotes the other enabled model (exactly one default per role).
    const unset = await client.patch(`/api/models/${localModel.id}`, { isDefault: false })
    expect(unset.statusCode, unset.body).toBe(200)
    models = json<{ items: { id: string; role: string; isDefault: boolean; enabled: boolean }[] }>(await client.get('/api/models')).items
    expect(models.find((item) => item.id === ds.id)?.isDefault).toBe(true)
    expect(models.find((item) => item.id === localModel.id)?.isDefault).toBe(false)
    // Disabling the default promotes the other enabled model.
    const disableDefault = await client.patch(`/api/models/${ds.id}`, { enabled: false })
    expect(disableDefault.statusCode, disableDefault.body).toBe(200)
    models = json<{ items: { id: string; role: string; isDefault: boolean; enabled: boolean }[] }>(await client.get('/api/models')).items
    expect(models.find((item) => item.id === localModel.id)?.isDefault).toBe(true)
    expect(models.find((item) => item.id === ds.id)).toMatchObject({ enabled: false, isDefault: false })
    // Cannot unset the only enabled default model.
    const refuse = await client.patch(`/api/models/${localModel.id}`, { isDefault: false })
    expect(refuse.statusCode).toBe(409)
    expect(errorCode(refuse)).toBe('CONFLICT')
    // Deleting the default promotes any remaining enabled model (DeepSeek is disabled, so no default remains).
    const del = await client.delete(`/api/models/${localModel.id}`)
    expect(del.statusCode, del.body).toBe(200)
    models = json<{ items: { id: string; role: string; isDefault: boolean; enabled: boolean }[] }>(await client.get('/api/models')).items
    expect(models.find((item) => item.id === ds.id)?.isDefault).toBe(false)
    // Enabling it again with no default in place makes it the default.
    const enable = await client.patch(`/api/models/${ds.id}`, { enabled: true })
    expect(json<{ isDefault: boolean; enabled: boolean }>(enable)).toMatchObject({ isDefault: true, enabled: true })
    expect((await client.post('/api/models/00000000-0000-4000-8000-000000000000/test')).statusCode).toBe(404)
    expect((await client.patch('/api/models/00000000-0000-4000-8000-000000000000', { label: 'x' })).statusCode).toBe(404)
    expect((await client.delete('/api/models/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
  })

  it('validates providers, base URLs and API key state transitions', async () => {
    const base = { role: 'chat', provider: 'openai-compatible', label: 'X', model: 'm', isExternal: false }
    // URL validation: protocol, credentials, link-local/metadata, missing baseUrl.
    for (const baseUrl of ['ftp://example.com/v1', 'http://user:pass@127.0.0.1:9000/v1', 'http://169.254.169.254/v1', 'not a url']) {
      const response = await client.post('/api/models', { ...base, baseUrl })
      expect(response.statusCode, baseUrl).toBe(400)
    }
    expect((await client.post('/api/models', { ...base, baseUrl: '' })).statusCode).toBe(400)
    // Role/provider constraints.
    expect((await client.post('/api/models', { role: 'embedding', provider: 'deepseek', label: 'X', model: 'm', apiKey: 'k' })).statusCode).toBe(400)
    expect((await client.post('/api/models', { role: 'chat', provider: 'local', label: 'X', model: 'Xenova/bge-small-zh-v1.5' })).statusCode).toBe(400)
    expect((await client.post('/api/models', { role: 'embedding', provider: 'local', label: '本地', model: 'wrong-model' })).statusCode).toBe(400)
    // Local embedding model is accepted with no key/baseUrl and is external=false.
    const local = await client.post('/api/models', { role: 'embedding', provider: 'local', label: '本地 Embedding', model: 'Xenova/bge-small-zh-v1.5', isDefault: true })
    expect(local.statusCode, local.body).toBe(200)
    const localModel = json<{ id: string; baseUrl: string | null; isExternal: boolean; hasApiKey: boolean; isDefault: boolean; provider: string }>(local)
    // A default embedding model may already exist in some environments; either way this request must not create a second default.
    expect(localModel).toMatchObject({ baseUrl: null, isExternal: false, hasApiKey: false, provider: 'local' })
    const embeddingDefaults = json<{ items: { role: string; isDefault: boolean }[] }>(await client.get('/api/models')).items.filter((item) => item.role === 'embedding' && item.isDefault)
    expect(embeddingDefaults).toHaveLength(1)
    // External openai-compatible requires a key; local one does not.
    expect((await client.post('/api/models', { ...base, baseUrl: 'http://127.0.0.1:9000/v1', isExternal: true })).statusCode).toBe(400)
    const localCompat = await client.post('/api/models', { ...base, baseUrl: 'http://127.0.0.1:9000/v1' })
    expect(localCompat.statusCode, localCompat.body).toBe(200)
    const compatId = json<{ id: string }>(localCompat).id
    // Key transitions: set, clear, clear blocked when external.
    expect(json<{ hasApiKey: boolean }>(await client.patch(`/api/models/${compatId}`, { apiKey: 'sk-new-key' })).hasApiKey).toBe(true)
    expect(json<{ hasApiKey: boolean }>(await client.patch(`/api/models/${compatId}`, { apiKey: null })).hasApiKey).toBe(false)
    expect((await client.patch(`/api/models/${compatId}`, { isExternal: true })).statusCode).toBe(400)
    const externalized = await client.patch(`/api/models/${compatId}`, { isExternal: true, apiKey: 'sk-ext-key' })
    expect(externalized.statusCode, externalized.body).toBe(200)
    expect(json<{ isExternal: boolean; hasApiKey: boolean }>(externalized)).toMatchObject({ isExternal: true, hasApiKey: true })
    expect((await client.patch(`/api/models/${compatId}`, { apiKey: null })).statusCode).toBe(400)
    expect((await client.patch(`/api/models/${compatId}`, { baseUrl: 'ftp://bad' })).statusCode).toBe(400)
    // DeepSeek cannot be made local.
    const deepseek = json<{ items: { id: string; provider: string; role: string }[] }>(await client.get('/api/models')).items.find((item) => item.provider === 'deepseek')
    expect(deepseek).toBeTruthy()
    expect((await client.patch(`/api/models/${deepseek?.id}`, { isExternal: false })).statusCode).toBe(400)
    // Cleanup the models created here.
    await client.delete(`/api/models/${compatId}`)
    await client.delete(`/api/models/${localModel.id}`)
  })
})

describe('system endpoints', () => {
  it('reports health, queue, storage and AI configuration without secrets', async () => {
    const publicHealth = await new TestClient(app).get('/api/health')
    expect(publicHealth.statusCode).toBe(200)
    expect(json(publicHealth)).toMatchObject({ status: 'ok', database: 'ok', version: '0.1.0' })
    const response = await client.get('/api/system/health')
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{
      status: string
      version: string
      uptimeSec: number
      database: { ok: boolean; latencyMs: number }
      storage: { ok: boolean; driver: string; writable: boolean }
      queue: { queued: number; running: number; failed: number }
      ai: { chatConfigured: boolean; embeddingConfigured: boolean; externalAiConsent: boolean }
      memory: { rssBytes: number; heapUsedBytes: number }
    }>(response)
    expect(body.status).toBe('ok')
    expect(body.version).toBe('0.1.0')
    expect(body.database.ok).toBe(true)
    expect(body.database.latencyMs).toBeGreaterThanOrEqual(0)
    expect(body.storage).toMatchObject({ ok: true, driver: 'local', writable: true })
    expect(body.queue).toEqual({ queued: 0, running: 0, failed: 0 })
    expect(body.ai).toMatchObject({ chatConfigured: true, embeddingConfigured: false, externalAiConsent: false })
    expect(typeof body.memory.rssBytes).toBe('number')
    expect(response.body).not.toContain('postgresql://')
    expect(response.body).not.toContain('sk-super-secret')
    expect((await new TestClient(app).get('/api/system/health')).statusCode).toBe(401)
  })

  it('exposes redacted audit and runtime logs', async () => {
    const audit = await client.get('/api/system/audit?limit=200')
    expect(audit.statusCode).toBe(200)
    const items = json<{ items: { id: string; action: string; entityType: string | null; entityId: string | null; metadata: Record<string, unknown>; createdAt: string }[] }>(audit).items
    expect(items.length).toBeGreaterThan(5)
    const actions = items.map((item) => item.action)
    for (const expected of ['auth.setup', 'document.upload', 'graph.entity.create', 'graph.entity.merge', 'graph.relation.create', 'review.card.create', 'review.card.review', 'review.plan.create', 'model.create', 'model.update', 'model.delete']) {
      if (expected === 'model.test') continue // tested in ai.test.ts
      expect(actions, expected).toContain(expected)
    }
    expect(audit.body).not.toContain('sk-super-secret')
    expect(audit.body).not.toContain('spaced repetition')
    expect((await client.get('/api/system/audit?limit=0')).statusCode).toBe(400)
    const logs = await client.get('/api/system/logs?limit=200')
    expect(logs.statusCode).toBe(200)
    const logItems = json<{ items: { id: string; level: string; message: string; createdAt: string }[] }>(logs).items
    expect(logItems.length).toBeGreaterThan(0)
    for (const item of logItems) {
      expect(['info', 'warn', 'error']).toContain(item.level)
      expect(item.id).toBeTruthy()
      expect(item.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    }
    expect(logs.body).not.toContain('spaced repetition')
    expect(logs.body).not.toContain('sk-super-secret')
    expect((await new TestClient(app).get('/api/system/audit')).statusCode).toBe(401)
  })
})
