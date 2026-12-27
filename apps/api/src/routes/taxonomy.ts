/**
 * Folders, collections and tags routes (flat lists; frontend builds trees).
 */
import type { FastifyInstance } from 'fastify'
import {
  collectionCreateSchema,
  collectionPatchSchema,
  folderCreateSchema,
  folderPatchSchema,
  forceQuerySchema,
  tagCreateSchema,
  tagPatchSchema,
} from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { parseBody, parseQuery, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  createCollection,
  createFolder,
  createTag,
  deleteCollection,
  deleteFolder,
  deleteTag,
  listCollections,
  listFolders,
  listTags,
  updateCollection,
  updateFolder,
  updateTag,
} from '../services/taxonomy.ts'

export function registerTaxonomyRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { pool, runtimeLog } = ctx
  const userId = (request: { auth?: { user: { id: string } } }): string | null => request.auth?.user.id ?? null

  // --- Folders ------------------------------------------------------------

  app.get('/api/folders', async () => ({ items: await listFolders(pool) }))

  app.post('/api/folders', async (request) => {
    const body = parseBody(folderCreateSchema, request.body)
    const folder = await createFolder(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'folder.create', entityType: 'folder', entityId: folder.id, metadata: { parentId: folder.parentId } }, runtimeLog)
    return folder
  })

  app.patch('/api/folders/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '文件夹 ID')
    const body = parseBody(folderPatchSchema, request.body)
    const folder = await updateFolder(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'folder.update', entityType: 'folder', entityId: id, metadata: { fields: Object.keys(body), parentId: folder.parentId } }, runtimeLog)
    return folder
  })

  app.delete('/api/folders/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '文件夹 ID')
    await deleteFolder(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'folder.delete', entityType: 'folder', entityId: id }, runtimeLog)
    return { ok: true }
  })

  // --- Collections --------------------------------------------------------

  app.get('/api/collections', async () => ({ items: await listCollections(pool) }))

  app.post('/api/collections', async (request) => {
    const body = parseBody(collectionCreateSchema, request.body)
    const collection = await createCollection(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'collection.create', entityType: 'collection', entityId: collection.id, metadata: { parentId: collection.parentId } }, runtimeLog)
    return collection
  })

  app.patch('/api/collections/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '分类 ID')
    const body = parseBody(collectionPatchSchema, request.body)
    const collection = await updateCollection(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'collection.update', entityType: 'collection', entityId: id, metadata: { fields: Object.keys(body), parentId: collection.parentId } }, runtimeLog)
    return collection
  })

  app.delete('/api/collections/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '分类 ID')
    const query = parseQuery(forceQuerySchema, request.query)
    const result = await deleteCollection(pool, id, { force: query.force })
    await writeAudit(pool, { userId: userId(request), action: 'collection.delete', entityType: 'collection', entityId: id, metadata: { forced: result.forced, relationsRemoved: result.relationsRemoved } }, runtimeLog)
    return { ok: true, relationsRemoved: result.relationsRemoved }
  })

  // --- Tags ---------------------------------------------------------------

  app.get('/api/tags', async () => ({ items: await listTags(pool) }))

  app.post('/api/tags', async (request) => {
    const body = parseBody(tagCreateSchema, request.body)
    const tag = await createTag(pool, body)
    await writeAudit(pool, { userId: userId(request), action: 'tag.create', entityType: 'tag', entityId: tag.id }, runtimeLog)
    return tag
  })

  app.patch('/api/tags/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '标签 ID')
    const body = parseBody(tagPatchSchema, request.body)
    const tag = await updateTag(pool, id, body)
    await writeAudit(pool, { userId: userId(request), action: 'tag.update', entityType: 'tag', entityId: id }, runtimeLog)
    return tag
  })

  app.delete('/api/tags/:id', async (request) => {
    const id = parseUuidParam((request.params as { id?: string }).id, '标签 ID')
    const query = parseQuery(forceQuerySchema, request.query)
    const result = await deleteTag(pool, id, { force: query.force })
    await writeAudit(pool, { userId: userId(request), action: 'tag.delete', entityType: 'tag', entityId: id, metadata: { forced: result.forced, relationsRemoved: result.relationsRemoved } }, runtimeLog)
    return { ok: true, relationsRemoved: result.relationsRemoved }
  })
}
