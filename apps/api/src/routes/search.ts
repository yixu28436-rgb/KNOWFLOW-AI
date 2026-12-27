/**
 * Search routes: search (keyword/semantic/hybrid), search history.
 * Every successful search is recorded in search_history (query/mode/time only).
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { searchHistoryQuerySchema, searchQuerySchema } from '@knowflow/shared'
import type { SearchHistoryItem } from '@knowflow/shared'
import { queryRows } from '@knowflow/database'
import type { ApiContext } from '../context.ts'
import { AppError } from '../errors.ts'
import { parseQuery } from '../http.ts'
import { runSearch } from '../services/search.ts'

export function registerSearchRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { pool } = ctx

  app.get('/api/search', async (request) => {
    const query = parseQuery(searchQuerySchema, request.query)
    const q = (query.q ?? '').trim()
    if (!q) throw new AppError('EMPTY_QUERY')
    const { response, actualMode } = await runSearch(ctx, {
      q,
      mode: query.mode,
      type: query.type,
      collectionId: query.collectionId,
      tagId: query.tagId,
      folderId: query.folderId,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    })
    // History stores only the query text, the mode actually executed and a timestamp.
    await pool.query('INSERT INTO search_history (id, query, mode) VALUES ($1, $2, $3)', [randomUUID(), q.slice(0, 500), actualMode])
    await pool.query(
      `DELETE FROM search_history WHERE id NOT IN (SELECT id FROM search_history ORDER BY created_at DESC, id DESC LIMIT 200)`,
    )
    return response
  })

  app.get('/api/search/history', async (request) => {
    const query = parseQuery(searchHistoryQuerySchema, request.query)
    const rows = await queryRows<{ id: string; query: string; mode: string; created_at: Date | string }>(
      pool,
      'SELECT id, query, mode, created_at FROM search_history ORDER BY created_at DESC, id DESC LIMIT $1',
      [query.limit],
    )
    const items: SearchHistoryItem[] = rows.map((row) => ({
      id: row.id,
      query: row.query,
      mode: row.mode,
      createdAt: new Date(row.created_at).toISOString(),
    }))
    return { items }
  })

  app.delete('/api/search/history', async () => {
    await pool.query('DELETE FROM search_history')
    return { ok: true }
  })
}
