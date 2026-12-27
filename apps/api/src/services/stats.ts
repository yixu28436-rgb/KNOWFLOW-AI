/**
 * Dashboard and knowledge statistics — all values come from real SQL queries.
 *
 * `pendingOrganize` (documented definition): active documents that are not
 * `ready`, OR whose AI analysis is `pending`/`processing`/`failed`, OR that
 * have no user-confirmed collection. Empty database => zeros.
 */
import type { StatsKnowledge, StatsOverview, SearchHistoryItem } from '@knowflow/shared'
import { queryOne, queryRows } from '@knowflow/database'
import type { DbPool } from '@knowflow/database'
import type { ApiContext } from '../context.ts'
import { num, toIso } from '../http.ts'
import { listDocuments } from './documents.ts'
import { getActiveModel, getConfiguredRoles } from './models.ts'
import { getExternalAiConsent } from './settings.ts'

type StatsContext = Pick<ApiContext, 'pool' | 'config'>

export async function getStatsOverview(ctx: StatsContext): Promise<StatsOverview> {
  const { pool, config } = ctx

  const docRow = await queryOne<{
    total: number
    ready: number
    processing: number
    failed: number
    trash: number
    pending_organize: number
  }>(
    pool,
    `SELECT
       count(*) FILTER (WHERE deleted_at IS NULL)::int AS total,
       count(*) FILTER (WHERE deleted_at IS NULL AND processing_status = 'ready')::int AS ready,
       count(*) FILTER (WHERE deleted_at IS NULL AND processing_status IN ('queued', 'processing'))::int AS processing,
       count(*) FILTER (WHERE deleted_at IS NULL AND processing_status = 'failed')::int AS failed,
       count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trash,
       count(*) FILTER (
         WHERE deleted_at IS NULL AND (
           processing_status <> 'ready'
           OR ai_status IN ('pending', 'processing', 'failed')
           OR NOT EXISTS (
             SELECT 1 FROM document_collections dc WHERE dc.document_id = documents.id AND dc.confirmed
           )
         )
       )::int AS pending_organize
     FROM documents`,
  )

  // Top-level collections with counts aggregated over their subtree (active docs only).
  const collectionRows = await queryRows<{ id: string; name: string; count: number }>(
    pool,
    `WITH RECURSIVE roots AS (
       SELECT c.id AS top_id, c.id AS node_id FROM collections c WHERE c.parent_id IS NULL
       UNION ALL
       SELECT r.top_id, c.id FROM collections c JOIN roots r ON c.parent_id = r.node_id
     )
     SELECT r.top_id AS id, c.name, count(DISTINCT d.id)::int AS count
     FROM roots r
     JOIN collections c ON c.id = r.top_id
     LEFT JOIN document_collections dc ON dc.collection_id = r.node_id AND dc.confirmed
     LEFT JOIN documents d ON d.id = dc.document_id AND d.deleted_at IS NULL
     GROUP BY r.top_id, c.name, c.sort_order
     ORDER BY c.sort_order ASC, lower(c.name) ASC`,
  )

  const recent = await listDocuments(pool, { trash: false, sort: 'recent', page: 1, pageSize: 5 })

  const updatedRows = await queryRows<{ id: string; title: string; updated_at: Date | string }>(
    pool,
    'SELECT id, title, updated_at FROM documents WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT 5',
  )
  const searchRows = await queryRows<{ id: string; query: string; mode: string; created_at: Date | string }>(
    pool,
    'SELECT id, query, mode, created_at FROM search_history ORDER BY created_at DESC, id DESC LIMIT 5',
  )
  const recentSearches: SearchHistoryItem[] = searchRows.map((row) => ({
    id: row.id,
    query: row.query,
    mode: row.mode,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  }))

  const cardRow = await queryOne<{ total: number; due_today: number; reviewed_today: number }>(
    pool,
    `SELECT
       (SELECT count(*) FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
         WHERE kc.suspended = false AND d.deleted_at IS NULL)::int AS total,
       (SELECT count(*) FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
         WHERE kc.suspended = false AND d.deleted_at IS NULL AND (kc.due_at IS NULL OR kc.due_at <= now()))::int AS due_today,
       (SELECT count(*) FROM review_logs rl WHERE rl.reviewed_at >= date_trunc('day', now()))::int AS reviewed_today`,
  )
  const taskRows = await queryRows<{ status: string; count: string }>(
    pool,
    "SELECT status, count(*)::text AS count FROM processing_jobs WHERE status IN ('queued', 'running', 'failed') GROUP BY status",
  )
  const tasks = { queued: 0, running: 0, failed: 0 }
  for (const row of taskRows) {
    if (row.status === 'queued') tasks.queued = Number(row.count)
    if (row.status === 'running') tasks.running = Number(row.count)
    if (row.status === 'failed') tasks.failed = Number(row.count)
  }

  const roles = await getConfiguredRoles(pool)
  const consent = await getExternalAiConsent(pool)
  let embeddingModel: string | null = null
  try {
    const model = await getActiveModel(pool, config, 'embedding')
    embeddingModel = model?.model ?? null
  } catch {
    embeddingModel = null
  }

  const storageRow = await queryOne<{ used: string }>(pool, 'SELECT COALESCE(sum(size_bytes), 0)::text AS used FROM file_objects')

  return {
    documents: {
      total: num(docRow?.total),
      ready: num(docRow?.ready),
      processing: num(docRow?.processing),
      failed: num(docRow?.failed),
      pendingOrganize: num(docRow?.pending_organize),
      trash: num(docRow?.trash),
    },
    collections: collectionRows.map((row) => ({ id: row.id, name: row.name, count: num(row.count) })),
    recentDocuments: recent.items,
    recentlyUpdated: updatedRows.map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    })),
    recentSearches,
    cards: {
      total: num(cardRow?.total),
      dueToday: num(cardRow?.due_today),
      reviewedToday: num(cardRow?.reviewed_today),
    },
    tasks,
    ai: {
      chatConfigured: roles.chat,
      embeddingConfigured: roles.embedding,
      embeddingModel,
      externalAiConsent: consent,
    },
    storage: { driver: config.storageDriver, usedBytes: num(storageRow?.used) },
  }
}

export async function getStatsKnowledge(pool: DbPool): Promise<StatsKnowledge> {
  const typeRows = await queryRows<{ type: string; count: number }>(
    pool,
    `SELECT extension AS type, count(*)::int AS count FROM documents WHERE deleted_at IS NULL
     GROUP BY extension ORDER BY count DESC, extension ASC`,
  )
  const collectionRows = await queryRows<{ id: string; name: string; parent_id: string | null; count: number }>(
    pool,
    `SELECT c.id, c.name, c.parent_id, count(d.id)::int AS count
     FROM collections c
     LEFT JOIN document_collections dc ON dc.collection_id = c.id AND dc.confirmed
     LEFT JOIN documents d ON d.id = dc.document_id AND d.deleted_at IS NULL
     GROUP BY c.id
     ORDER BY c.sort_order ASC, lower(c.name) ASC`,
  )
  const monthRows = await queryRows<{ month: string; count: number }>(
    pool,
    `WITH months AS (
       SELECT generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') AS m
     )
     SELECT to_char(m, 'YYYY-MM') AS month, count(d.id)::int AS count
     FROM months m
     LEFT JOIN documents d ON d.deleted_at IS NULL AND date_trunc('month', d.imported_at) = m.m
     GROUP BY m.m ORDER BY m.m ASC`,
  )
  const cardRow = await queryOne<{ total: number; due: number; reviewed_week: number }>(
    pool,
    `SELECT
       (SELECT count(*) FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
         WHERE kc.suspended = false AND d.deleted_at IS NULL)::int AS total,
       (SELECT count(*) FROM knowledge_cards kc JOIN documents d ON d.id = kc.document_id
         WHERE kc.suspended = false AND d.deleted_at IS NULL AND (kc.due_at IS NULL OR kc.due_at <= now()))::int AS due,
       (SELECT count(*) FROM review_logs rl WHERE rl.reviewed_at >= date_trunc('week', now()))::int AS reviewed_week`,
  )
  const tagRows = await queryRows<{ id: string; name: string; count: number }>(
    pool,
    `SELECT t.id, t.name, count(d.id)::int AS count
     FROM tags t
     JOIN document_tags dt ON dt.tag_id = t.id AND dt.confirmed
     JOIN documents d ON d.id = dt.document_id AND d.deleted_at IS NULL
     GROUP BY t.id, t.name
     ORDER BY count DESC, lower(t.name) ASC, t.id ASC
     LIMIT 10`,
  )
  const sizeRow = await queryOne<{ total: string }>(
    pool,
    'SELECT COALESCE(sum(size_bytes), 0)::text AS total FROM documents WHERE deleted_at IS NULL',
  )
  return {
    byType: typeRows.map((row) => ({ type: row.type, count: num(row.count) })),
    byCollection: collectionRows.map((row) => ({
      id: row.id,
      name: row.name,
      count: num(row.count),
      parentId: row.parent_id,
    })),
    importsByMonth: monthRows.map((row) => ({ month: row.month, count: num(row.count) })),
    cards: {
      total: num(cardRow?.total),
      due: num(cardRow?.due),
      reviewedThisWeek: num(cardRow?.reviewed_week),
    },
    topTags: tagRows.map((row) => ({ id: row.id, name: row.name, count: num(row.count) })),
    totalSizeBytes: num(sizeRow?.total),
  }
}
