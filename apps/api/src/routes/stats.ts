/**
 * Dashboard and knowledge statistics routes.
 */
import type { FastifyInstance } from 'fastify'
import type { ApiContext } from '../context.ts'
import { getStatsKnowledge, getStatsOverview } from '../services/stats.ts'

export function registerStatsRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get('/api/stats/overview', async () => getStatsOverview(ctx))
  app.get('/api/stats/knowledge', async () => getStatsKnowledge(ctx.pool))
}
