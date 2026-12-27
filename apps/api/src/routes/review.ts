/**
 * Learning & review routes: cards, plans, due queue, review submission,
 * stats and weekly summary.
 */
import type { FastifyInstance } from 'fastify'
import {
  reviewCardCreateSchema,
  reviewCardListQuerySchema,
  reviewCardPatchSchema,
  reviewDueQuerySchema,
  reviewPlanCreateSchema,
  reviewPlanPatchSchema,
  reviewRateSchema,
} from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { parseBody, parseQuery, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  createCard,
  createPlan,
  deleteCard,
  deletePlan,
  getDueQueue,
  getReviewStats,
  getWeeklySummary,
  listCards,
  listPlans,
  reviewCard,
  updateCard,
  updatePlan,
} from '../services/review.ts'

export function registerReviewRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { pool, runtimeLog } = ctx
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null
  const idParam = (request: { params: unknown }): string => parseUuidParam((request.params as { id?: string }).id, 'ID')

  // --- Cards --------------------------------------------------------------

  app.get('/api/review/cards', async (request) => {
    const query = parseQuery(reviewCardListQuerySchema, request.query)
    return listCards(pool, {
      documentId: query.documentId,
      collectionId: query.collectionId,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    })
  })

  app.post('/api/review/cards', async (request) => {
    const body = parseBody(reviewCardCreateSchema, request.body)
    const card = await createCard(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'review.card.create', entityType: 'card', entityId: card.id, metadata: { documentId: card.documentId } }, runtimeLog)
    return card
  })

  app.patch('/api/review/cards/:id', async (request) => {
    const id = idParam(request)
    const body = parseBody(reviewCardPatchSchema, request.body)
    const card = await updateCard(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'review.card.update', entityType: 'card', entityId: id, metadata: { fields: Object.keys(body) } }, runtimeLog)
    return card
  })

  app.delete('/api/review/cards/:id', async (request) => {
    const id = idParam(request)
    await deleteCard(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'review.card.delete', entityType: 'card', entityId: id }, runtimeLog)
    return { ok: true }
  })

  app.post('/api/review/cards/:id/review', async (request) => {
    const id = idParam(request)
    const body = parseBody(reviewRateSchema, request.body)
    const result = await reviewCard(pool, id, body.rating)
    await writeAudit(
      pool,
      { userId: userId(request), action: 'review.card.review', entityType: 'card', entityId: id, metadata: { rating: body.rating, intervalDays: result.intervalDays } },
      runtimeLog,
    )
    return result
  })

  // --- Plans --------------------------------------------------------------

  app.get('/api/review/plans', async () => ({ items: await listPlans(pool) }))

  app.post('/api/review/plans', async (request) => {
    const body = parseBody(reviewPlanCreateSchema, request.body)
    const plan = await createPlan(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'review.plan.create', entityType: 'review_plan', entityId: plan.id, metadata: { collectionCount: plan.collectionIds.length, dailyLimit: plan.dailyLimit } }, runtimeLog)
    return plan
  })

  app.patch('/api/review/plans/:id', async (request) => {
    const id = idParam(request)
    const body = parseBody(reviewPlanPatchSchema, request.body)
    const plan = await updatePlan(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'review.plan.update', entityType: 'review_plan', entityId: id, metadata: { fields: Object.keys(body) } }, runtimeLog)
    return plan
  })

  app.delete('/api/review/plans/:id', async (request) => {
    const id = idParam(request)
    await deletePlan(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'review.plan.delete', entityType: 'review_plan', entityId: id }, runtimeLog)
    return { ok: true }
  })

  // --- Due queue / stats / summary ---------------------------------------

  app.get('/api/review/due', async (request) => {
    const query = parseQuery(reviewDueQuerySchema, request.query)
    return getDueQueue(pool, { planId: query.planId, limit: query.limit })
  })

  app.get('/api/review/stats', async () => getReviewStats(pool))

  app.get('/api/review/weekly-summary', async () => getWeeklySummary(pool))
}
