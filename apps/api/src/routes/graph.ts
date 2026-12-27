/**
 * Knowledge graph routes: graph data, entities and relations CRUD + merge.
 */
import type { FastifyInstance } from 'fastify'
import {
  graphEntityCreateSchema,
  graphEntityListQuerySchema,
  graphEntityMergeSchema,
  graphEntityPatchSchema,
  graphQuerySchema,
  graphRelationCreateSchema,
  graphRelationListQuerySchema,
  graphRelationPatchSchema,
} from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { parseBody, parseQuery, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  createEntity,
  createRelation,
  deleteEntity,
  deleteRelation,
  getGraph,
  listEntities,
  listRelations,
  mergeEntities,
  updateEntity,
  updateRelation,
} from '../services/graph.ts'

export function registerGraphRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { pool, runtimeLog } = ctx
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null
  const idParam = (request: { params: unknown }, label: string): string => parseUuidParam((request.params as { id?: string }).id, label)

  app.get('/api/graph', async (request) => {
    const query = parseQuery(graphQuerySchema, request.query)
    return getGraph(pool, {
      q: query.q,
      collectionId: query.collectionId,
      documentId: query.documentId,
      limit: query.limit,
    })
  })

  // --- Entities -----------------------------------------------------------

  app.get('/api/graph/entities', async (request) => {
    const query = parseQuery(graphEntityListQuerySchema, request.query)
    return { items: await listEntities(pool, { q: query.q, limit: query.limit }) }
  })

  app.post('/api/graph/entities', async (request) => {
    const body = parseBody(graphEntityCreateSchema, request.body)
    const entity = await createEntity(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'graph.entity.create', entityType: 'entity', entityId: entity.id, metadata: { entityType: entity.entityType } }, runtimeLog)
    return entity
  })

  app.patch('/api/graph/entities/:id', async (request) => {
    const id = idParam(request, '实体 ID')
    const body = parseBody(graphEntityPatchSchema, request.body)
    const entity = await updateEntity(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'graph.entity.update', entityType: 'entity', entityId: id, metadata: { fields: Object.keys(body) } }, runtimeLog)
    return entity
  })

  app.delete('/api/graph/entities/:id', async (request) => {
    const id = idParam(request, '实体 ID')
    const removed = await deleteEntity(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'graph.entity.delete', entityType: 'entity', entityId: id, metadata: removed }, runtimeLog)
    return { ok: true, ...removed }
  })

  app.post('/api/graph/entities/:id/merge', async (request) => {
    const sourceId = idParam(request, '实体 ID')
    const body = parseBody(graphEntityMergeSchema, request.body)
    const entity = await mergeEntities(pool, sourceId, body.targetId)
    await writeAudit(pool, { userId: userId(request), action: 'graph.entity.merge', entityType: 'entity', entityId: body.targetId, metadata: { sourceId, targetId: body.targetId } }, runtimeLog)
    return { ok: true, mergedIntoId: body.targetId, entity }
  })

  // --- Relations ----------------------------------------------------------

  app.get('/api/graph/relations', async (request) => {
    const query = parseQuery(graphRelationListQuerySchema, request.query)
    return { items: await listRelations(pool, { entityId: query.entityId, limit: query.limit }) }
  })

  app.post('/api/graph/relations', async (request) => {
    const body = parseBody(graphRelationCreateSchema, request.body)
    const relation = await createRelation(pool, body)
    await writeAudit(
      pool,
      { userId: userId(request), action: 'graph.relation.create', entityType: 'relation', entityId: relation.id, metadata: { sourceEntityId: relation.sourceEntityId, targetEntityId: relation.targetEntityId } },
      runtimeLog,
    )
    return relation
  })

  app.patch('/api/graph/relations/:id', async (request) => {
    const id = idParam(request, '关系 ID')
    const body = parseBody(graphRelationPatchSchema, request.body)
    const relation = await updateRelation(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'graph.relation.update', entityType: 'relation', entityId: id, metadata: { fields: Object.keys(body), confirmed: relation.confirmed } }, runtimeLog)
    return relation
  })

  app.delete('/api/graph/relations/:id', async (request) => {
    const id = idParam(request, '关系 ID')
    await deleteRelation(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'graph.relation.delete', entityType: 'relation', entityId: id }, runtimeLog)
    return { ok: true }
  })
}
