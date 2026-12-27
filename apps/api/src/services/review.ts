/**
 * Learning & review: cards, SM-2-style scheduling, review plans, due queue,
 * statistics and deterministic weekly summary.
 * Day/week boundaries use the DB session timezone (pinned to APP_TIMEZONE).
 */
import { randomUUID } from 'node:crypto'
import type {
  Card,
  DueQueueResponse,
  ReviewPlan,
  ReviewRating,
  ReviewResult,
  ReviewStats,
  WeeklySummary,
} from '@knowflow/shared'
import { REVIEW_AGAIN_DELAY_MINUTES, REVIEW_MASTERED_INTERVAL_DAYS } from '@knowflow/shared'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import type { DbPool, Queryable } from '@knowflow/database'
import { conflict, notFound, validationError } from '../errors.ts'
import { ilikePattern, num, toIso } from '../http.ts'

// ---------------------------------------------------------------------------
// Scheduling (pure, unit-tested)
// ---------------------------------------------------------------------------

export type SchedulerState = {
  intervalDays: number
  repetitions: number
  lapses: number
  easeFactor: number
}

export type ScheduleResult = SchedulerState & { dueAt: Date }

/**
 * SM-2-style scheduler. Ratings: 1 Again / 2 Hard / 3 Good / 4 Easy.
 * - Again: reset repetitions, +1 lapse, lower ease, due again in 10 minutes.
 * - Hard: shorter interval, ease -0.15.
 * - Good: classic SM-2 (1d, 6d, then interval * ease).
 * - Easy: longer interval, ease +0.15 (max 3.0).
 */
export function scheduleReview(state: SchedulerState, rating: ReviewRating, now: Date): ScheduleResult {
  const previousInterval = Math.max(0, state.intervalDays)
  const previousEase = Number.isFinite(state.easeFactor) && state.easeFactor > 0 ? state.easeFactor : 2.5
  const round2 = (value: number): number => Math.round(value * 100) / 100
  const clampInterval = (value: number): number => Math.min(3650, Math.max(1, Math.round(value)))
  let repetitions = state.repetitions
  let lapses = state.lapses
  let easeFactor = previousEase
  let intervalDays: number
  let dueAt: Date

  if (rating === 1) {
    repetitions = 0
    lapses += 1
    easeFactor = Math.max(1.3, previousEase - 0.2)
    intervalDays = 0
    dueAt = new Date(now.getTime() + REVIEW_AGAIN_DELAY_MINUTES * 60 * 1000)
  } else if (rating === 2) {
    repetitions += 1
    easeFactor = Math.max(1.3, previousEase - 0.15)
    intervalDays = repetitions === 1 ? 1 : clampInterval(previousInterval * 1.2)
    dueAt = new Date(now.getTime() + intervalDays * 86_400_000)
  } else if (rating === 3) {
    repetitions += 1
    intervalDays =
      repetitions === 1 ? 1 : repetitions === 2 ? 6 : clampInterval(Math.max(previousInterval, 1) * previousEase)
    dueAt = new Date(now.getTime() + intervalDays * 86_400_000)
  } else {
    repetitions += 1
    easeFactor = Math.min(3.0, previousEase + 0.15)
    intervalDays = repetitions === 1 ? 4 : clampInterval(Math.max(previousInterval * previousEase * 1.3, previousInterval + 1))
    dueAt = new Date(now.getTime() + intervalDays * 86_400_000)
  }
  return {
    intervalDays,
    repetitions,
    lapses,
    easeFactor: round2(easeFactor),
    dueAt,
  }
}

/** Consecutive review-day streak ending today (or yesterday if today has no review yet). */
export function computeStreakDays(dayStrings: string[], today: string): number {
  const days = new Set(dayStrings)
  if (days.size === 0) return 0
  const toDate = (value: string): Date => new Date(`${value}T00:00:00.000Z`)
  const addDays = (value: string, delta: number): string => {
    const date = toDate(value)
    date.setUTCDate(date.getUTCDate() + delta)
    return date.toISOString().slice(0, 10)
  }
  let cursor = today
  if (!days.has(cursor)) {
    const yesterday = addDays(today, -1)
    if (!days.has(yesterday)) return 0
    cursor = yesterday
  }
  let streak = 0
  while (days.has(cursor)) {
    streak += 1
    cursor = addDays(cursor, -1)
  }
  return streak
}

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

type CardRow = {
  id: string
  document_id: string
  document_title: string
  chunk_id: string | null
  front: string
  back: string
  question_type: string
  origin: 'ai' | 'user'
  source_quote: string | null
  due_at: Date | string | null
  interval_days: number
  repetitions: number
  lapses: number
  ease_factor: number
  last_reviewed_at: Date | string | null
  created_at: Date | string
  updated_at: Date | string
}

const CARD_SELECT = `SELECT kc.id, kc.document_id, d.title AS document_title, kc.chunk_id, kc.front, kc.back,
  kc.question_type, kc.origin, kc.source_quote, kc.due_at, kc.interval_days, kc.repetitions, kc.lapses,
  kc.ease_factor, kc.last_reviewed_at, kc.created_at, kc.updated_at
  FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id`

export function toCard(row: CardRow): Card {
  return {
    id: row.id,
    documentId: row.document_id,
    documentTitle: row.document_title,
    chunkId: row.chunk_id,
    front: row.front,
    back: row.back,
    questionType: row.question_type,
    origin: row.origin,
    sourceQuote: row.source_quote,
    dueAt: toIso(row.due_at),
    intervalDays: num(row.interval_days),
    repetitions: num(row.repetitions),
    lapses: num(row.lapses),
    easeFactor: Number(row.ease_factor),
    lastReviewedAt: toIso(row.last_reviewed_at),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  }
}

async function getCard(db: Queryable, id: string): Promise<Card | null> {
  const row = await queryOne<CardRow>(db, `${CARD_SELECT} WHERE kc.id = $1`, [id])
  return row ? toCard(row) : null
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

export type ListCardsParams = {
  documentId?: string
  collectionId?: string
  q?: string
  page: number
  pageSize: number
}

export async function listCards(db: Queryable, params: ListCardsParams): Promise<{ items: Card[]; total: number; page: number; pageSize: number }> {
  const conditions: string[] = ["d.deleted_at IS NULL", 'kc.suspended = false']
  const values: unknown[] = []
  const add = (value: unknown): string => {
    values.push(value)
    return `$${values.length}`
  }
  if (params.documentId) conditions.push(`kc.document_id = ${add(params.documentId)}`)
  if (params.collectionId) {
    conditions.push(
      `EXISTS (SELECT 1 FROM document_collections dc WHERE dc.document_id = kc.document_id AND dc.collection_id = ${add(
        params.collectionId,
      )} AND dc.confirmed)`,
    )
  }
  if (params.q) {
    const pattern = add(ilikePattern(params.q))
    conditions.push(`(kc.front ILIKE ${pattern} OR kc.back ILIKE ${pattern})`)
  }
  const where = conditions.join(' AND ')
  const countRow = await queryOne<{ count: string }>(
    db,
    `SELECT count(*)::text AS count FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id WHERE ${where}`,
    values,
  )
  const limitPlaceholder = add(params.pageSize)
  const offsetPlaceholder = add((params.page - 1) * params.pageSize)
  const rows = await queryRows<CardRow>(
    db,
    `${CARD_SELECT} WHERE ${where} ORDER BY kc.created_at DESC, kc.id DESC LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
    values,
  )
  return { items: rows.map(toCard), total: Number(countRow?.count ?? 0), page: params.page, pageSize: params.pageSize }
}

export async function createCard(
  db: DbPool,
  input: { documentId: string; front: string; back: string; sourceQuote?: string; chunkId?: string },
): Promise<Card> {
  return withTransaction(db, async (client) => {
    const doc = await queryOne<{ id: string; deleted_at: Date | null }>(client, 'SELECT id, deleted_at FROM documents WHERE id = $1', [input.documentId])
    if (!doc) throw notFound('文档不存在')
    if (doc.deleted_at) throw conflict('文档在回收站中，请先恢复后再创建卡片')
    if (input.chunkId) {
      const chunk = await queryOne<{ id: string }>(
        client,
        'SELECT id FROM document_chunks WHERE id = $1 AND document_id = $2',
        [input.chunkId, input.documentId],
      )
      if (!chunk) throw validationError('来源片段不存在或不属于该文档', [{ path: 'chunkId', message: '无效的 chunkId' }])
    }
    const id = randomUUID()
    // New cards are due immediately.
    await client.query(
      `INSERT INTO knowledge_cards (id, document_id, chunk_id, front, back, question_type, origin, source_quote, due_at)
       VALUES ($1, $2, $3, $4, $5, 'qa', 'user', $6, now())`,
      [id, input.documentId, input.chunkId ?? null, input.front, input.back, input.sourceQuote?.trim() || null],
    )
    const card = await getCard(client, id)
    if (!card) throw new Error('卡片创建失败')
    return card
  })
}

export async function updateCard(db: DbPool, id: string, input: { front?: string; back?: string }): Promise<Card> {
  return withTransaction(db, async (client) => {
    const existing = await queryOne<CardRow>(client, `${CARD_SELECT} WHERE kc.id = $1 FOR UPDATE OF kc`, [id])
    if (!existing) throw notFound('卡片不存在')
    if (input.front === undefined && input.back === undefined) return toCard(existing)
    // Editing any card makes it user-owned so AI re-extraction never deletes it.
    await client.query(
      `UPDATE knowledge_cards SET front = COALESCE($2, front), back = COALESCE($3, back), origin = 'user' WHERE id = $1`,
      [id, input.front ?? null, input.back ?? null],
    )
    const card = await getCard(client, id)
    if (!card) throw notFound('卡片不存在')
    return card
  })
}

export async function deleteCard(db: DbPool, id: string): Promise<void> {
  const result = await db.query('DELETE FROM knowledge_cards WHERE id = $1', [id])
  if ((result.rowCount ?? 0) === 0) throw notFound('卡片不存在')
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

type PlanRow = {
  id: string
  name: string
  daily_limit: number
  created_at: Date | string
  updated_at: Date | string
}

async function plansWithCollections(db: Queryable, onlyId?: string): Promise<ReviewPlan[]> {
  const plans = await queryRows<PlanRow>(
    db,
    `SELECT id, name, daily_limit, created_at, updated_at FROM review_plans ${onlyId ? 'WHERE id = $1' : ''} ORDER BY created_at ASC, id ASC`,
    onlyId ? [onlyId] : [],
  )
  if (plans.length === 0) return []
  const ids = plans.map((plan) => plan.id)
  const rows = await queryRows<{ plan_id: string; collection_id: string }>(
    db,
    `SELECT plan_id, collection_id FROM review_plan_collections WHERE plan_id = ANY($1::uuid[]) ORDER BY collection_id ASC`,
    [ids],
  )
  const byPlan = new Map<string, string[]>()
  for (const row of rows) {
    const list = byPlan.get(row.plan_id) ?? []
    list.push(row.collection_id)
    byPlan.set(row.plan_id, list)
  }
  return plans.map((plan) => ({
    id: plan.id,
    name: plan.name,
    collectionIds: byPlan.get(plan.id) ?? [],
    dailyLimit: num(plan.daily_limit),
    createdAt: toIso(plan.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(plan.updated_at) ?? new Date().toISOString(),
  }))
}

export async function listPlans(db: Queryable): Promise<ReviewPlan[]> {
  return plansWithCollections(db)
}

export async function getPlan(db: Queryable, id: string): Promise<ReviewPlan | null> {
  const plans = await plansWithCollections(db, id)
  return plans[0] ?? null
}

async function validateCollectionIds(client: Queryable, collectionIds: string[]): Promise<string[]> {
  const unique = [...new Set(collectionIds)]
  if (unique.length === 0) return []
  const rows = await queryRows<{ id: string }>(client, 'SELECT id FROM collections WHERE id = ANY($1::uuid[])', [unique])
  const found = new Set(rows.map((row) => row.id))
  const missing = unique.filter((id) => !found.has(id))
  if (missing.length > 0) {
    throw validationError('部分分类不存在', [{ path: 'collectionIds', message: '存在无效的分类 ID', missing }])
  }
  return unique
}

export async function createPlan(db: DbPool, input: { name: string; collectionIds?: string[]; dailyLimit?: number }): Promise<ReviewPlan> {
  return withTransaction(db, async (client) => {
    const collectionIds = await validateCollectionIds(client, input.collectionIds ?? [])
    const id = randomUUID()
    await client.query('INSERT INTO review_plans (id, name, daily_limit) VALUES ($1, $2, $3)', [id, input.name, input.dailyLimit ?? 20])
    for (const collectionId of collectionIds) {
      await client.query('INSERT INTO review_plan_collections (plan_id, collection_id) VALUES ($1, $2)', [id, collectionId])
    }
    const plan = await getPlan(client, id)
    if (!plan) throw new Error('复习计划创建失败')
    return plan
  })
}

export async function updatePlan(
  db: DbPool,
  id: string,
  input: { name?: string; collectionIds?: string[]; dailyLimit?: number },
): Promise<ReviewPlan> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<{ id: string }>(client, 'SELECT id FROM review_plans WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('复习计划不存在')
    if (input.name !== undefined) await client.query('UPDATE review_plans SET name = $2 WHERE id = $1', [id, input.name])
    if (input.dailyLimit !== undefined) await client.query('UPDATE review_plans SET daily_limit = $2 WHERE id = $1', [id, input.dailyLimit])
    if (input.collectionIds !== undefined) {
      const collectionIds = await validateCollectionIds(client, input.collectionIds)
      await client.query('DELETE FROM review_plan_collections WHERE plan_id = $1', [id])
      for (const collectionId of collectionIds) {
        await client.query('INSERT INTO review_plan_collections (plan_id, collection_id) VALUES ($1, $2)', [id, collectionId])
      }
    }
    await client.query('UPDATE review_plans SET updated_at = now() WHERE id = $1', [id])
    const plan = await getPlan(client, id)
    if (!plan) throw notFound('复习计划不存在')
    return plan
  })
}

export async function deletePlan(db: DbPool, id: string): Promise<void> {
  const result = await db.query('DELETE FROM review_plans WHERE id = $1', [id])
  if ((result.rowCount ?? 0) === 0) throw notFound('复习计划不存在')
}

// ---------------------------------------------------------------------------
// Due queue
// ---------------------------------------------------------------------------

/** SQL fragment: card's document belongs to one of the confirmed collections. */
function scopeClause(collectionIds: string[], values: unknown[]): string | null {
  if (collectionIds.length === 0) return null
  values.push(collectionIds)
  return `EXISTS (SELECT 1 FROM document_collections dc WHERE dc.document_id = kc.document_id AND dc.confirmed AND dc.collection_id = ANY($${values.length}::uuid[]))`
}

export async function getDueQueue(db: Queryable, input: { planId?: string; limit?: number }): Promise<DueQueueResponse> {
  let plan: ReviewPlan | undefined
  if (input.planId) {
    const found = await getPlan(db, input.planId)
    if (!found) throw notFound('复习计划不存在')
    plan = found
  }
  const scopeIds = plan?.collectionIds ?? []

  const totalsValues: unknown[] = []
  const scope = scopeClause(scopeIds, totalsValues)
  const totalsRow = await queryOne<{ due: number; new: number }>(
    db,
    `SELECT
       count(*) FILTER (WHERE kc.due_at IS NULL OR kc.due_at <= now())::int AS due,
       count(*) FILTER (WHERE kc.repetitions = 0 AND (kc.due_at IS NULL OR kc.due_at <= now()))::int AS "new"
     FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
     WHERE d.deleted_at IS NULL AND kc.suspended = false ${scope ? `AND ${scope}` : ''}`,
    totalsValues,
  )

  let effectiveLimit = input.limit ?? plan?.dailyLimit ?? 20
  effectiveLimit = Math.min(100, Math.max(1, effectiveLimit))
  if (plan) {
    const reviewedValues: unknown[] = []
    const reviewedScope = scopeClause(scopeIds, reviewedValues)
    const reviewedRow = await queryOne<{ count: string }>(
      db,
      `SELECT count(*)::text AS count FROM review_logs rl
       JOIN knowledge_cards kc ON kc.id = rl.card_id
       JOIN documents d ON d.id = kc.document_id
       WHERE rl.reviewed_at >= date_trunc('day', now()) ${reviewedScope ? `AND ${reviewedScope}` : ''}`,
      reviewedValues,
    )
    const remaining = plan.dailyLimit - Number(reviewedRow?.count ?? 0)
    effectiveLimit = Math.max(0, Math.min(effectiveLimit, remaining))
  }

  const values: unknown[] = []
  const scopeWhere = scopeClause(scopeIds, values)
  let items: Card[] = []
  if (effectiveLimit > 0) {
    const limitPlaceholder = `$${values.length + 1}`
    values.push(effectiveLimit)
    const rows = await queryRows<CardRow>(
      db,
      `${CARD_SELECT}
       WHERE d.deleted_at IS NULL AND kc.suspended = false
         AND (kc.due_at IS NULL OR kc.due_at <= now())
         ${scopeWhere ? `AND ${scopeWhere}` : ''}
       ORDER BY kc.due_at ASC NULLS FIRST, kc.created_at ASC, kc.id ASC
       LIMIT ${limitPlaceholder}`,
      values,
    )
    items = rows.map(toCard)
  }
  return {
    items,
    ...(plan ? { plan } : {}),
    totals: { due: num(totalsRow?.due), new: num(totalsRow?.new) },
  }
}

// ---------------------------------------------------------------------------
// Review a card
// ---------------------------------------------------------------------------

export async function reviewCard(db: DbPool, id: string, rating: ReviewRating): Promise<ReviewResult> {
  return withTransaction(db, async (client) => {
    const locked = await client.query<CardRow & { suspended: boolean }>(
      `${CARD_SELECT} WHERE kc.id = $1 FOR UPDATE OF kc`,
      [id],
    )
    const row = locked.rows[0]
    if (!row) throw notFound('卡片不存在')
    const doc = await queryOne<{ deleted_at: Date | null }>(client, 'SELECT deleted_at FROM documents WHERE id = $1', [row.document_id])
    if (!doc || doc.deleted_at) throw conflict('关联文档在回收站中，无法复习该卡片')
    const now = new Date()
    const next = scheduleReview(
      {
        intervalDays: num(row.interval_days),
        repetitions: num(row.repetitions),
        lapses: num(row.lapses),
        easeFactor: Number(row.ease_factor),
      },
      rating,
      now,
    )
    await client.query(
      `UPDATE knowledge_cards SET interval_days = $2, repetitions = $3, lapses = $4, ease_factor = $5,
         due_at = $6, last_reviewed_at = $7 WHERE id = $1`,
      [id, next.intervalDays, next.repetitions, next.lapses, next.easeFactor, next.dueAt, now],
    )
    await client.query(
      `INSERT INTO review_logs (id, card_id, rating, reviewed_at, interval_days, ease_factor, repetitions, lapses, due_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomUUID(), id, rating, now, next.intervalDays, next.easeFactor, next.repetitions, next.lapses, next.dueAt],
    )
    const updated = await getCard(client, id)
    if (!updated) throw notFound('卡片不存在')
    return { card: updated, nextDueAt: next.dueAt.toISOString(), intervalDays: next.intervalDays }
  })
}

// ---------------------------------------------------------------------------
// Stats & weekly summary
// ---------------------------------------------------------------------------

export async function getReviewStats(db: Queryable): Promise<ReviewStats> {
  const counts = await queryOne<{
    total: number
    due_today: number
    new_cards: number
    learning: number
    mastered: number
    reviewed_today: number
    reviewed_week: number
  }>(
    db,
    `SELECT
       count(*) FILTER (WHERE kc.suspended = false)::int AS total,
       count(*) FILTER (WHERE kc.suspended = false AND (kc.due_at IS NULL OR kc.due_at <= now()))::int AS due_today,
       count(*) FILTER (WHERE kc.suspended = false AND kc.repetitions = 0)::int AS new_cards,
       count(*) FILTER (WHERE kc.suspended = false AND kc.repetitions > 0 AND kc.interval_days < $1)::int AS learning,
       count(*) FILTER (WHERE kc.suspended = false AND kc.interval_days >= $1)::int AS mastered,
       (SELECT count(*) FROM review_logs rl WHERE rl.reviewed_at >= date_trunc('day', now()))::int AS reviewed_today,
       (SELECT count(*) FROM review_logs rl WHERE rl.reviewed_at >= date_trunc('week', now()))::int AS reviewed_week
     FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
     WHERE d.deleted_at IS NULL`,
    [REVIEW_MASTERED_INTERVAL_DAYS],
  )
  const dayRows = await queryRows<{ day: string }>(
    db,
    `SELECT DISTINCT reviewed_at::date::text AS day FROM review_logs
     WHERE reviewed_at >= now() - interval '400 days' ORDER BY day DESC`,
  )
  const todayRow = await queryOne<{ today: string }>(db, 'SELECT current_date::text AS today')
  const streakDays = computeStreakDays(
    dayRows.map((row) => row.day),
    todayRow?.today ?? new Date().toISOString().slice(0, 10),
  )
  const dueByDayRows = await queryRows<{ date: string; count: number }>(
    db,
    `WITH days AS (
       SELECT generate_series(current_date, current_date + 6, interval '1 day')::date AS day
     )
     SELECT to_char(days.day, 'YYYY-MM-DD') AS date, count(kc.id)::int AS count
     FROM days
     LEFT JOIN (
       SELECT kc.id, kc.due_at,
              CASE WHEN kc.due_at IS NULL OR kc.due_at <= now() THEN current_date ELSE kc.due_at::date END AS bucket
       FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
       WHERE d.deleted_at IS NULL AND kc.suspended = false
     ) kc ON kc.bucket = days.day
     GROUP BY days.day ORDER BY days.day ASC`,
  )
  return {
    totalCards: num(counts?.total),
    dueToday: num(counts?.due_today),
    newCards: num(counts?.new_cards),
    learning: num(counts?.learning),
    mastered: num(counts?.mastered),
    reviewedToday: num(counts?.reviewed_today),
    reviewedThisWeek: num(counts?.reviewed_week),
    streakDays,
    dueByDay: dueByDayRows.map((row) => ({ date: row.date, count: num(row.count) })),
  }
}

export async function getWeeklySummary(db: Queryable): Promise<WeeklySummary> {
  const bounds = await queryOne<{ week_start: string; week_end: string; next_week: string }>(
    db,
    `SELECT date_trunc('week', now())::date::text AS week_start,
            (date_trunc('week', now()) + interval '6 days')::date::text AS week_end,
            (date_trunc('week', now()) + interval '7 days')::date::text AS next_week`,
  )
  const weekStart = bounds?.week_start ?? new Date().toISOString().slice(0, 10)
  const weekEnd = bounds?.week_end ?? weekStart
  const nextWeek = bounds?.next_week ?? weekStart
  const values = [weekStart, nextWeek]

  const counts = await queryOne<{ new_documents: number; cards_reviewed: number; cards_created: number }>(
    db,
    `SELECT
       (SELECT count(*) FROM documents WHERE deleted_at IS NULL AND imported_at >= $1::date AND imported_at < $2::date)::int AS new_documents,
       (SELECT count(*) FROM review_logs WHERE reviewed_at >= $1::date AND reviewed_at < $2::date)::int AS cards_reviewed,
       (SELECT count(*) FROM knowledge_cards WHERE created_at >= $1::date AND created_at < $2::date)::int AS cards_created`,
    values,
  )
  const dueRow = await queryOne<{ count: string }>(
    db,
    `SELECT count(*)::text AS count FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
     WHERE d.deleted_at IS NULL AND kc.suspended = false AND (kc.due_at IS NULL OR kc.due_at <= now())`,
  )
  const collectionRows = await queryRows<{ id: string; name: string; reviewed: number }>(
    db,
    `SELECT c.id, c.name, count(rl.id)::int AS reviewed
     FROM review_logs rl
     JOIN knowledge_cards kc ON kc.id = rl.card_id
     JOIN documents d ON d.id = kc.document_id AND d.deleted_at IS NULL
     JOIN document_collections dc ON dc.document_id = kc.document_id AND dc.confirmed
     JOIN collections c ON c.id = dc.collection_id
     WHERE rl.reviewed_at >= $1::date AND rl.reviewed_at < $2::date
     GROUP BY c.id, c.name
     ORDER BY reviewed DESC, lower(c.name) ASC, c.id ASC
     LIMIT 10`,
    values,
  )
  const newDocuments = num(counts?.new_documents)
  const cardsReviewed = num(counts?.cards_reviewed)
  const cardsCreated = num(counts?.cards_created)
  const dueRemaining = num(dueRow?.count)
  const byCollection = collectionRows.map((row) => ({ id: row.id, name: row.name, reviewed: num(row.reviewed) }))

  // Deterministic, data-only summary (no AI involved).
  const parts: string[] = []
  if (newDocuments === 0 && cardsReviewed === 0 && cardsCreated === 0) {
    parts.push(`本周（${weekStart} 至 ${weekEnd}）暂无新增资料与复习记录`)
  } else {
    parts.push(`本周（${weekStart} 至 ${weekEnd}）新增资料 ${newDocuments} 份，复习卡片 ${cardsReviewed} 次，新建卡片 ${cardsCreated} 张`)
  }
  parts.push(`当前仍有 ${dueRemaining} 张卡片待复习`)
  let summaryText = `${parts.join('；')}。`
  if (byCollection.length > 0) {
    summaryText += `分类复习：${byCollection.map((item) => `${item.name} ${item.reviewed} 次`).join('、')}。`
  }
  return {
    weekStart,
    weekEnd,
    newDocuments,
    cardsReviewed,
    cardsCreated,
    dueRemaining,
    byCollection,
    summaryText,
  }
}
