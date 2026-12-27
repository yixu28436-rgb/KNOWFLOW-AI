/**
 * Knowledge graph: manual entity/relation CRUD, entity merge, and graph data
 * assembly (documents, entities, tags, collections, mentions, taxonomy links,
 * entity relations, collection hierarchy and explainable related-document
 * edges). AI-created unconfirmed data is never overwritten by user actions and
 * user-confirmed relations are never overwritten by AI.
 */
import { randomUUID } from 'node:crypto'
import type {
  Entity,
  GraphEdge,
  GraphNode,
  GraphResponse,
  Origin,
  Relation,
} from '@knowflow/shared'
import { normalizeEntityName, normalizeDisplayName } from '@knowflow/shared'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import type { DbPool, Queryable } from '@knowflow/database'
import { conflict, duplicate, notFound, validationError } from '../errors.ts'
import { ilikePattern, num, toIso } from '../http.ts'
import { getRelatedDocuments, getRelatedPairs } from './related.ts'

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

type EntityRow = {
  id: string
  name: string
  normalized_name: string
  entity_type: string
  description: string | null
  aliases: unknown
  origin: Origin
  confirmed: boolean
  created_at: Date | string
  updated_at: Date | string
  mention_count?: string | number
}

const ENTITY_COLUMNS = 'e.id, e.name, e.normalized_name, e.entity_type, e.description, e.aliases, e.origin, e.confirmed, e.created_at, e.updated_at'

function aliasesFrom(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
}

function toEntity(row: EntityRow): Entity {
  return {
    id: row.id,
    name: row.name,
    entityType: row.entity_type,
    description: row.description,
    aliases: aliasesFrom(row.aliases),
    origin: row.origin,
    confirmed: row.confirmed,
    ...(row.mention_count !== undefined ? { mentionCount: num(row.mention_count) } : {}),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  }
}

function cleanAliases(input: string[], name: string): string[] {
  const seen = new Set<string>([normalizeEntityName(name)])
  const out: string[] = []
  for (const raw of input) {
    const display = normalizeDisplayName(raw)
    const normalized = normalizeEntityName(display)
    if (!display || !normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(display)
    if (out.length >= 20) break
  }
  return out
}

async function getEntity(db: Queryable, id: string): Promise<Entity | null> {
  const row = await queryOne<EntityRow>(
    db,
    `SELECT ${ENTITY_COLUMNS},
            (SELECT count(*) FROM document_entity_mentions m JOIN documents d ON d.id = m.document_id
              WHERE m.entity_id = e.id AND d.deleted_at IS NULL) AS mention_count
     FROM entities e WHERE e.id = $1`,
    [id],
  )
  return row ? toEntity(row) : null
}

export async function listEntities(db: Queryable, input: { q?: string; limit: number }): Promise<Entity[]> {
  const values: unknown[] = []
  let where = ''
  if (input.q) {
    values.push(ilikePattern(input.q))
    where = `WHERE (e.name ILIKE $1 OR e.aliases::text ILIKE $1)`
  }
  values.push(input.limit)
  const rows = await queryRows<EntityRow>(
    db,
    `SELECT ${ENTITY_COLUMNS},
            (SELECT count(*) FROM document_entity_mentions m JOIN documents d ON d.id = m.document_id
              WHERE m.entity_id = e.id AND d.deleted_at IS NULL) AS mention_count
     FROM entities e ${where}
     ORDER BY (e.origin = 'user') DESC, lower(e.name) ASC, e.id ASC
     LIMIT $${values.length}`,
    values,
  )
  return rows.map(toEntity)
}

export async function createEntity(
  db: DbPool,
  input: { name: string; entityType: string; description?: string | null; aliases?: string[] },
): Promise<Entity> {
  const name = normalizeDisplayName(input.name)
  const entityType = normalizeDisplayName(input.entityType)
  const normalized = normalizeEntityName(name)
  if (!name || !entityType) throw validationError('实体名称和类型不能为空')
  const aliases = cleanAliases(input.aliases ?? [], name)
  const description = input.description?.trim() || null
  return withTransaction(db, async (client) => {
    const clash = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM entities WHERE normalized_name = $1 AND entity_type = $2',
      [normalized, entityType],
    )
    if (clash) throw duplicate('已存在同名同类型的实体', { existingId: clash.id })
    const id = randomUUID()
    await client.query(
      `INSERT INTO entities (id, name, normalized_name, entity_type, description, aliases, origin, confirmed)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'user', true)`,
      [id, name, normalized, entityType, description, JSON.stringify(aliases)],
    )
    const entity = await getEntity(client, id)
    if (!entity) throw new Error('实体创建失败')
    return entity
  })
}

export async function updateEntity(
  db: DbPool,
  id: string,
  input: { name?: string; entityType?: string; description?: string | null; aliases?: string[] },
): Promise<Entity> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<EntityRow>(client, 'SELECT * FROM entities WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('实体不存在')
    const name = input.name !== undefined ? normalizeDisplayName(input.name) : locked.name
    const entityType = input.entityType !== undefined ? normalizeDisplayName(input.entityType) : locked.entity_type
    const normalized = normalizeEntityName(name)
    if (!name || !entityType) throw validationError('实体名称和类型不能为空')
    const clash = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM entities WHERE normalized_name = $1 AND entity_type = $2 AND id <> $3',
      [normalized, entityType, id],
    )
    if (clash) throw duplicate('已存在同名同类型的实体', { existingId: clash.id })
    const description = input.description !== undefined ? input.description?.trim() || null : locked.description
    const aliases = input.aliases !== undefined ? cleanAliases(input.aliases, name) : aliasesFrom(locked.aliases)
    // Any user edit marks the entity user-owned/confirmed so AI never overwrites it.
    await client.query(
      `UPDATE entities SET name = $2, normalized_name = $3, entity_type = $4, description = $5, aliases = $6::jsonb,
         origin = 'user', confirmed = true WHERE id = $1`,
      [id, name, normalized, entityType, description, JSON.stringify(aliases)],
    )
    const entity = await getEntity(client, id)
    if (!entity) throw notFound('实体不存在')
    return entity
  })
}

export async function deleteEntity(db: DbPool, id: string): Promise<{ relationsRemoved: number; mentionsRemoved: number }> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<{ id: string }>(client, 'SELECT id FROM entities WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('实体不存在')
    const relations = await queryOne<{ count: string }>(
      client,
      'SELECT count(*)::text AS count FROM relations WHERE source_entity_id = $1 OR target_entity_id = $1',
      [id],
    )
    const mentions = await queryOne<{ count: string }>(
      client,
      'SELECT count(*)::text AS count FROM document_entity_mentions WHERE entity_id = $1',
      [id],
    )
    await client.query('DELETE FROM entities WHERE id = $1', [id])
    return { relationsRemoved: Number(relations?.count ?? 0), mentionsRemoved: Number(mentions?.count ?? 0) }
  })
}

export async function mergeEntities(db: DbPool, sourceId: string, targetId: string): Promise<Entity> {
  if (sourceId === targetId) throw validationError('不能将实体合并到自身')
  return withTransaction(db, async (client) => {
    const locked = await client.query<EntityRow>(
      'SELECT * FROM entities WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [[sourceId, targetId]],
    )
    const source = locked.rows.find((row) => row.id === sourceId)
    const target = locked.rows.find((row) => row.id === targetId)
    if (!source || !target) throw notFound('待合并的实体不存在')
    const targetName = target.name
    const targetNorm = target.normalized_name
    const targetType = target.entity_type

    // --- Mentions: move and dedupe ---
    await client.query(
      `INSERT INTO document_entity_mentions (document_id, entity_id)
       SELECT document_id, $2 FROM document_entity_mentions WHERE entity_id = $1
       ON CONFLICT DO NOTHING`,
      [sourceId, targetId],
    )
    await client.query('DELETE FROM document_entity_mentions WHERE entity_id = $1', [sourceId])

    // --- Relations: rewrite endpoints, merge duplicates, drop self loops ---
    const relations = await queryRows<{
      id: string
      source_entity_id: string
      target_entity_id: string
      relation_type: string
      evidence_chunk_id: string | null
      evidence_document_id: string | null
      confidence: number | null
      origin: Origin
      confirmed: boolean
    }>(
      client,
      'SELECT id, source_entity_id, target_entity_id, relation_type, evidence_chunk_id, evidence_document_id, confidence, origin, confirmed FROM relations WHERE source_entity_id = $1 OR target_entity_id = $1 ORDER BY created_at ASC, id ASC',
      [sourceId],
    )
    for (const relation of relations) {
      const newSource = relation.source_entity_id === sourceId ? targetId : relation.source_entity_id
      const newTarget = relation.target_entity_id === sourceId ? targetId : relation.target_entity_id
      if (newSource === newTarget) {
        await client.query('DELETE FROM relations WHERE id = $1', [relation.id])
        continue
      }
      if (newSource === relation.source_entity_id && newTarget === relation.target_entity_id) continue
      const existing = await queryOne<{ id: string; origin: Origin; confirmed: boolean; evidence_chunk_id: string | null; evidence_document_id: string | null; confidence: number | null }>(
        client,
        'SELECT id, origin, confirmed, evidence_chunk_id, evidence_document_id, confidence FROM relations WHERE source_entity_id = $1 AND target_entity_id = $2 AND relation_type = $3 AND id <> $4 FOR UPDATE',
        [newSource, newTarget, relation.relation_type, relation.id],
      )
      if (existing) {
        // Merge evidence/ownership into the surviving relation.
        const sourceIsUserOwned = relation.origin === 'user' || relation.confirmed
        if (sourceIsUserOwned || (!existing.confirmed && existing.origin === 'ai' && sourceIsUserOwned)) {
          await client.query(
            `UPDATE relations SET origin = CASE WHEN $2 OR origin = 'user' THEN 'user' ELSE origin END,
               confirmed = confirmed OR $2,
               evidence_chunk_id = COALESCE(evidence_chunk_id, $3),
               evidence_document_id = COALESCE(evidence_document_id, $4),
               confidence = COALESCE(confidence, $5)
             WHERE id = $1`,
            [existing.id, sourceIsUserOwned, relation.evidence_chunk_id, relation.evidence_document_id, relation.confidence],
          )
        } else {
          await client.query(
            `UPDATE relations SET evidence_chunk_id = COALESCE(evidence_chunk_id, $2),
               evidence_document_id = COALESCE(evidence_document_id, $3), confidence = COALESCE(confidence, $4)
             WHERE id = $1`,
            [existing.id, relation.evidence_chunk_id, relation.evidence_document_id, relation.confidence],
          )
        }
        await client.query('DELETE FROM relations WHERE id = $1', [relation.id])
      } else {
        await client.query('UPDATE relations SET source_entity_id = $2, target_entity_id = $3 WHERE id = $1', [relation.id, newSource, newTarget])
      }
    }

    // --- Merge entity metadata into target; the target keeps its identity ---
    const mergedAliases = cleanAliases([...aliasesFrom(target.aliases), ...aliasesFrom(source.aliases), source.name], targetName)
    const mergedDescription = target.description?.trim() || source.description?.trim() || null
    const mergedOrigin: Origin = target.origin === 'user' || source.origin === 'user' ? 'user' : 'ai'
    await client.query(
      `UPDATE entities SET normalized_name = $2, entity_type = $3, description = $4, aliases = $5::jsonb,
         origin = $6, confirmed = $7 WHERE id = $1`,
      [
        targetId,
        targetNorm,
        targetType === source.entity_type || source.entity_type === targetType ? targetType : targetType,
        mergedDescription,
        JSON.stringify(mergedAliases),
        mergedOrigin,
        target.confirmed || source.confirmed || mergedOrigin === 'user',
      ],
    )
    await client.query('DELETE FROM entities WHERE id = $1', [sourceId])
    const entity = await getEntity(client, targetId)
    if (!entity) throw notFound('合并后的实体不存在')
    return entity
  })
}

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

type RelationRow = {
  id: string
  source_entity_id: string
  target_entity_id: string
  relation_type: string
  evidence_chunk_id: string | null
  evidence_document_id: string | null
  confidence: number | null
  origin: Origin
  confirmed: boolean
  created_at: Date | string
  updated_at: Date | string
  source_name?: string
  target_name?: string
  evidence_content?: string | null
}

const RELATION_SELECT = `SELECT r.id, r.source_entity_id, r.target_entity_id, r.relation_type, r.evidence_chunk_id,
  r.evidence_document_id, r.confidence, r.origin, r.confirmed, r.created_at, r.updated_at,
  es.name AS source_name, et.name AS target_name, c.content AS evidence_content
  FROM relations r
  JOIN entities es ON es.id = r.source_entity_id
  JOIN entities et ON et.id = r.target_entity_id
  LEFT JOIN document_chunks c ON c.id = r.evidence_chunk_id`

function toRelation(row: RelationRow): Relation {
  const evidence = row.evidence_content ? row.evidence_content.replace(/\s+/g, ' ').trim().slice(0, 300) : null
  return {
    id: row.id,
    sourceEntityId: row.source_entity_id,
    targetEntityId: row.target_entity_id,
    relationType: row.relation_type,
    sourceEntityName: row.source_name,
    targetEntityName: row.target_name,
    evidenceChunkId: row.evidence_chunk_id,
    evidenceDocumentId: row.evidence_document_id,
    evidence,
    chunkId: row.evidence_chunk_id,
    origin: row.origin,
    confirmed: row.confirmed,
    confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  }
}

async function getRelation(db: Queryable, id: string): Promise<Relation | null> {
  const row = await queryOne<RelationRow>(db, `${RELATION_SELECT} WHERE r.id = $1`, [id])
  return row ? toRelation(row) : null
}

export async function listRelations(db: Queryable, input: { entityId?: string; limit: number }): Promise<Relation[]> {
  const rows = await queryRows<RelationRow>(
    db,
    `${RELATION_SELECT}
     WHERE ($1::uuid IS NULL OR r.source_entity_id = $1 OR r.target_entity_id = $1)
     ORDER BY r.created_at DESC, r.id DESC LIMIT $2`,
    [input.entityId ?? null, input.limit],
  )
  return rows.map(toRelation)
}

export async function createRelation(
  db: DbPool,
  input: { sourceEntityId: string; targetEntityId: string; relationType: string; evidenceChunkId?: string | null; evidenceDocumentId?: string | null },
): Promise<Relation> {
  if (input.sourceEntityId === input.targetEntityId) throw validationError('关系不能指向同一实体（不允许自环）')
  const relationType = normalizeDisplayName(input.relationType)
  if (!relationType) throw validationError('关系类型不能为空')
  return withTransaction(db, async (client) => {
    const entities = await queryRows<{ id: string }>(client, 'SELECT id FROM entities WHERE id = ANY($1::uuid[])', [
      [input.sourceEntityId, input.targetEntityId],
    ])
    if (entities.length !== 2) throw validationError('关系两端的实体不存在')
    const existing = await queryOne<{
      id: string
      origin: Origin
      confirmed: boolean
    }>(
      client,
      'SELECT id, origin, confirmed FROM relations WHERE source_entity_id = $1 AND target_entity_id = $2 AND relation_type = $3 FOR UPDATE',
      [input.sourceEntityId, input.targetEntityId, relationType],
    )
    if (existing) {
      if (existing.origin === 'user' || existing.confirmed) {
        throw duplicate('相同的关系已存在', { existingId: existing.id })
      }
      // Promote an AI suggestion to a user-confirmed relation.
      await client.query("UPDATE relations SET origin = 'user', confirmed = true WHERE id = $1", [existing.id])
      const relation = await getRelation(client, existing.id)
      if (!relation) throw new Error('关系更新失败')
      return relation
    }
    const id = randomUUID()
    await client.query(
      `INSERT INTO relations (id, source_entity_id, target_entity_id, relation_type, evidence_chunk_id, evidence_document_id, origin, confirmed)
       VALUES ($1, $2, $3, $4, $5, $6, 'user', true)`,
      [id, input.sourceEntityId, input.targetEntityId, relationType, input.evidenceChunkId ?? null, input.evidenceDocumentId ?? null],
    )
    const relation = await getRelation(client, id)
    if (!relation) throw new Error('关系创建失败')
    return relation
  })
}

export async function updateRelation(
  db: DbPool,
  id: string,
  input: { relationType?: string; confirmed?: boolean },
): Promise<Relation> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<{
      id: string
      source_entity_id: string
      target_entity_id: string
      relation_type: string
      confirmed: boolean
    }>(client, 'SELECT id, source_entity_id, target_entity_id, relation_type, confirmed FROM relations WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('关系不存在')
    const relationType = input.relationType !== undefined ? normalizeDisplayName(input.relationType) : locked.relation_type
    if (!relationType) throw validationError('关系类型不能为空')
    const confirmed = input.confirmed !== undefined ? input.confirmed : locked.confirmed
    if (relationType !== locked.relation_type) {
      const clash = await queryOne<{ id: string }>(
        client,
        'SELECT id FROM relations WHERE source_entity_id = $1 AND target_entity_id = $2 AND relation_type = $3 AND id <> $4',
        [locked.source_entity_id, locked.target_entity_id, relationType, id],
      )
      if (clash) throw duplicate('相同的关系已存在', { existingId: clash.id })
    }
    // Any user edit marks the relation user-owned; AI only ever replaces origin='ai', confirmed=false rows.
    await client.query("UPDATE relations SET relation_type = $2, confirmed = $3, origin = 'user' WHERE id = $1", [id, relationType, confirmed])
    const relation = await getRelation(client, id)
    if (!relation) throw notFound('关系不存在')
    return relation
  })
}

export async function deleteRelation(db: DbPool, id: string): Promise<void> {
  const result = await db.query('DELETE FROM relations WHERE id = $1', [id])
  if ((result.rowCount ?? 0) === 0) throw notFound('关系不存在')
}

// ---------------------------------------------------------------------------
// Graph assembly
// ---------------------------------------------------------------------------

export type GraphParams = {
  q?: string
  collectionId?: string
  documentId?: string
  limit: number
}

type DocNodeRow = {
  id: string
  title: string
  original_filename: string
  extension: string
  processing_status: string
  imported_at: Date | string
}

type CollectionNodeRow = { id: string; name: string; parent_id: string | null; sort_order: number; is_system: boolean }

export async function getGraph(db: Queryable, params: GraphParams): Promise<GraphResponse> {
  const limit = Math.max(1, Math.min(200, params.limit))
  const pattern = params.q ? ilikePattern(params.q) : null
  const qValue = params.q?.trim() ?? null

  // --- Focus document (optional) ---
  let focusDoc: DocNodeRow | null = null
  let relatedDocIds: string[] = []
  if (params.documentId) {
    const row = await queryOne<DocNodeRow>(
      db,
      `SELECT id, title, original_filename, extension, processing_status, imported_at FROM documents WHERE id = $1 AND deleted_at IS NULL`,
      [params.documentId],
    )
    if (!row) throw notFound('文档不存在')
    focusDoc = row
    relatedDocIds = (await getRelatedDocuments(db, params.documentId, 6)).map((item) => item.documentId)
  }

  // --- Selected documents ---
  const docMap = new Map<string, DocNodeRow>()
  // --- Selected entities / tags / collections (entity rows fetched below) ---
  let entityNodes: { id: string; name: string; entity_type: string }[] = []
  let tagNodes: { id: string; name: string }[] = []
  let collectionNodes: CollectionNodeRow[] = []

  const addDocRows = async (rows: DocNodeRow[]): Promise<void> => {
    for (const row of rows) if (!docMap.has(row.id)) docMap.set(row.id, row)
  }

  if (focusDoc) {
    await addDocRows([focusDoc])
    if (relatedDocIds.length > 0) {
      const rows = await queryRows<DocNodeRow>(
        db,
        `SELECT id, title, original_filename, extension, processing_status, imported_at FROM documents
         WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY imported_at DESC, id ASC`,
        [relatedDocIds],
      )
      await addDocRows(rows.slice(0, 8))
    }
    const entityRows = await queryRows<{ id: string; name: string; entity_type: string }>(
      db,
      `SELECT e.id, e.name, e.entity_type FROM document_entity_mentions m JOIN entities e ON e.id = m.entity_id WHERE m.document_id = $1 ORDER BY lower(e.name), e.id`,
      [focusDoc.id],
    )
    entityNodes = entityRows
    const tagRows = await queryRows<{ id: string; name: string }>(
      db,
      `SELECT t.id, t.name FROM document_tags dt JOIN tags t ON t.id = dt.tag_id WHERE dt.document_id = $1 AND dt.confirmed ORDER BY lower(t.name), t.id`,
      [focusDoc.id],
    )
    tagNodes = tagRows
    collectionNodes = await withAncestors(db, await collectionsForDocs(db, [focusDoc.id]))
  } else if (params.collectionId) {
    const collection = await queryOne<CollectionNodeRow>(db, 'SELECT id, name, parent_id, sort_order, is_system FROM collections WHERE id = $1', [params.collectionId])
    if (!collection) throw notFound('分类不存在')
    const docRows = await queryRows<DocNodeRow>(
      db,
      `SELECT d.id, d.title, d.original_filename, d.extension, d.processing_status, d.imported_at
       FROM documents d JOIN document_collections dc ON dc.document_id = d.id AND dc.confirmed
       WHERE d.deleted_at IS NULL AND dc.collection_id = $1
       ORDER BY d.imported_at DESC, d.id ASC LIMIT 80`,
      [params.collectionId],
    )
    await addDocRows(docRows)
    const docIds = [...docMap.keys()]
    entityNodes = await entitiesForDocs(db, docIds)
    tagNodes = await tagsForDocs(db, docIds)
    collectionNodes = await collectionsForDocs(db, docIds)
    collectionNodes = await withAncestors(db, [...collectionNodes, collection])
  } else if (qValue) {
    // Documents matching directly or via matching entities/tags/collections.
    const docRows = await queryRows<DocNodeRow>(
      db,
      `SELECT d.id, d.title, d.original_filename, d.extension, d.processing_status, d.imported_at FROM documents d
       WHERE d.deleted_at IS NULL AND (
         d.title ILIKE $1 OR d.original_filename ILIKE $1
         OR EXISTS (SELECT 1 FROM document_entity_mentions m JOIN entities e ON e.id = m.entity_id
                    WHERE m.document_id = d.id AND (e.name ILIKE $1 OR e.aliases::text ILIKE $1))
         OR EXISTS (SELECT 1 FROM document_tags dt JOIN tags t ON t.id = dt.tag_id
                    WHERE dt.document_id = d.id AND dt.confirmed AND t.name ILIKE $1)
         OR EXISTS (SELECT 1 FROM document_collections dc JOIN collections c ON c.id = dc.collection_id
                    WHERE dc.document_id = d.id AND dc.confirmed AND c.name ILIKE $1)
       )
       ORDER BY d.imported_at DESC, d.id ASC LIMIT 80`,
      [pattern],
    )
    await addDocRows(docRows)
    const docIds = [...docMap.keys()]
    const matchedEntities = await queryRows<{ id: string; name: string; entity_type: string }>(
      db,
      `SELECT id, name, entity_type FROM entities WHERE name ILIKE $1 OR aliases::text ILIKE $1 ORDER BY lower(name), id LIMIT 80`,
      [pattern],
    )
    const mentioned = await entitiesForDocs(db, docIds)
    const entityMap = new Map<string, { id: string; name: string; entity_type: string }>()
    for (const row of [...matchedEntities, ...mentioned]) entityMap.set(row.id, row)
    entityNodes = [...entityMap.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

    const matchedTags = await queryRows<{ id: string; name: string }>(
      db,
      'SELECT id, name FROM tags WHERE name ILIKE $1 ORDER BY lower(name), id LIMIT 60',
      [pattern],
    )
    const tagMap = new Map<string, { id: string; name: string }>()
    for (const row of [...(await tagsForDocs(db, docIds)), ...matchedTags]) tagMap.set(row.id, row)
    tagNodes = [...tagMap.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

    const matchedCollections = await queryRows<CollectionNodeRow>(
      db,
      'SELECT id, name, parent_id, sort_order, is_system FROM collections WHERE name ILIKE $1 ORDER BY sort_order, lower(name), id LIMIT 60',
      [pattern],
    )
    const collectionMap = new Map<string, CollectionNodeRow>()
    for (const row of [...(await withAncestors(db, [...(await collectionsForDocs(db, docIds)), ...matchedCollections]))]) {
      collectionMap.set(row.id, row)
    }
    collectionNodes = [...collectionMap.values()]
  } else {
    const docRows = await queryRows<DocNodeRow>(
      db,
      `SELECT id, title, original_filename, extension, processing_status, imported_at FROM documents
       WHERE deleted_at IS NULL ORDER BY imported_at DESC, id ASC LIMIT 80`,
    )
    await addDocRows(docRows)
    const docIds = [...docMap.keys()]
    entityNodes = await entitiesForDocs(db, docIds)
    tagNodes = await tagsForDocs(db, docIds)
    collectionNodes = await withAncestors(db, await collectionsForDocs(db, docIds))
  }

  // --- Node limit: documents, entities, tags, collections (deterministic) ---
  const orderedDocs = [...docMap.values()].sort((a, b) => {
    if (focusDoc) {
      if (a.id === focusDoc.id) return -1
      if (b.id === focusDoc.id) return 1
    }
    return new Date(b.imported_at).getTime() - new Date(a.imported_at).getTime() || a.id.localeCompare(b.id)
  })
  const entityOrder = [...entityNodes].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const tagOrder = [...tagNodes].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const collectionOrder = sortCollectionsRootFirst(collectionNodes)

  const totalCandidates = orderedDocs.length + entityOrder.length + tagOrder.length + collectionOrder.length
  let remaining = limit
  const includedDocs = orderedDocs.slice(0, Math.max(0, remaining))
  remaining -= includedDocs.length
  const includedEntities = entityOrder.slice(0, Math.max(0, remaining))
  remaining -= includedEntities.length
  const includedTags = tagOrder.slice(0, Math.max(0, remaining))
  remaining -= includedTags.length
  const includedCollections = collectionOrder.slice(0, Math.max(0, remaining))

  const docIds = includedDocs.map((row) => row.id)
  const entityIds = includedEntities.map((row) => row.id)
  const tagIds = includedTags.map((row) => row.id)
  const collectionIds = includedCollections.map((row) => row.id)

  const nodes: GraphNode[] = [
    ...includedDocs.map<GraphNode>((row) => ({
      id: `doc:${row.id}`,
      type: 'document',
      label: row.title,
      subtitle: `${row.extension.toUpperCase()} · ${row.processing_status}`,
      documentId: row.id,
    })),
    ...includedEntities.map<GraphNode>((row) => ({
      id: `entity:${row.id}`,
      type: 'entity',
      label: row.name,
      subtitle: row.entity_type,
      entityId: row.id,
    })),
    ...includedTags.map<GraphNode>((row) => ({
      id: `tag:${row.id}`,
      type: 'tag',
      label: row.name,
      subtitle: '标签',
      tagId: row.id,
    })),
    ...includedCollections.map<GraphNode>((row) => ({
      id: `collection:${row.id}`,
      type: 'collection',
      label: row.name,
      subtitle: row.parent_id ? '子分类' : '分类',
      collectionId: row.id,
    })),
  ]

  // --- Edges between included nodes only ---
  const edges: GraphEdge[] = []
  if (docIds.length > 0 && entityIds.length > 0) {
    const rows = await queryRows<{ document_id: string; entity_id: string }>(
      db,
      'SELECT document_id, entity_id FROM document_entity_mentions WHERE document_id = ANY($1::uuid[]) AND entity_id = ANY($2::uuid[])',
      [docIds, entityIds],
    )
    for (const row of rows) {
      edges.push({ id: `mention:${row.document_id}:${row.entity_id}`, source: `doc:${row.document_id}`, target: `entity:${row.entity_id}`, type: 'mentions', label: '提及' })
    }
  }
  if (docIds.length > 0 && collectionIds.length > 0) {
    const rows = await queryRows<{ document_id: string; collection_id: string; origin: Origin; confirmed: boolean }>(
      db,
      'SELECT document_id, collection_id, origin, confirmed FROM document_collections WHERE document_id = ANY($1::uuid[]) AND collection_id = ANY($2::uuid[])',
      [docIds, collectionIds],
    )
    for (const row of rows) {
      edges.push({
        id: `dc:${row.document_id}:${row.collection_id}`,
        source: `doc:${row.document_id}`,
        target: `collection:${row.collection_id}`,
        type: 'document_collection',
        label: '分类',
        origin: row.origin,
        confirmed: row.confirmed,
      })
    }
  }
  if (docIds.length > 0 && tagIds.length > 0) {
    const rows = await queryRows<{ document_id: string; tag_id: string; origin: Origin; confirmed: boolean }>(
      db,
      'SELECT document_id, tag_id, origin, confirmed FROM document_tags WHERE document_id = ANY($1::uuid[]) AND tag_id = ANY($2::uuid[])',
      [docIds, tagIds],
    )
    for (const row of rows) {
      edges.push({
        id: `dt:${row.document_id}:${row.tag_id}`,
        source: `doc:${row.document_id}`,
        target: `tag:${row.tag_id}`,
        type: 'document_tag',
        label: '标签',
        origin: row.origin,
        confirmed: row.confirmed,
      })
    }
  }
  if (collectionIds.length > 0) {
    const includedSet = new Set(collectionIds)
    for (const row of includedCollections) {
      if (row.parent_id && includedSet.has(row.parent_id)) {
        edges.push({
          id: `cp:${row.id}`,
          source: `collection:${row.id}`,
          target: `collection:${row.parent_id}`,
          type: 'collection_parent',
          label: '上级分类',
        })
      }
    }
  }
  if (entityIds.length > 0) {
    const rows = await queryRows<{
      id: string
      source_entity_id: string
      target_entity_id: string
      relation_type: string
      origin: Origin
      confirmed: boolean
    }>(
      db,
      'SELECT id, source_entity_id, target_entity_id, relation_type, origin, confirmed FROM relations WHERE source_entity_id = ANY($1::uuid[]) AND target_entity_id = ANY($1::uuid[])',
      [entityIds],
    )
    for (const row of rows) {
      edges.push({
        id: `er:${row.id}`,
        source: `entity:${row.source_entity_id}`,
        target: `entity:${row.target_entity_id}`,
        type: 'entity_relation',
        label: row.relation_type,
        origin: row.origin,
        confirmed: row.confirmed,
      })
    }
  }
  if (docIds.length > 1) {
    const pairs = await getRelatedPairs(db, docIds, 24)
    for (const pair of pairs) {
      edges.push({
        id: `rd:${pair.sourceId}:${pair.targetId}`,
        source: `doc:${pair.sourceId}`,
        target: `doc:${pair.targetId}`,
        type: 'related_document',
        label: pair.reason,
        score: pair.score,
      })
    }
  }

  edges.sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id))
  const edgeLimit = Math.min(1200, limit * 4)
  const limitedEdges = edges.slice(0, edgeLimit)
  return {
    nodes,
    edges: limitedEdges,
    truncated: totalCandidates > limit || edges.length > edgeLimit,
  }
}

async function entitiesForDocs(db: Queryable, docIds: string[]): Promise<{ id: string; name: string; entity_type: string }[]> {
  if (docIds.length === 0) return []
  return queryRows<{ id: string; name: string; entity_type: string }>(
    db,
    `SELECT DISTINCT e.id, e.name, e.entity_type FROM document_entity_mentions m JOIN entities e ON e.id = m.entity_id
     WHERE m.document_id = ANY($1::uuid[]) ORDER BY e.name, e.id`,
    [docIds],
  )
}

async function tagsForDocs(db: Queryable, docIds: string[]): Promise<{ id: string; name: string }[]> {
  if (docIds.length === 0) return []
  return queryRows<{ id: string; name: string }>(
    db,
    `SELECT DISTINCT t.id, t.name FROM document_tags dt JOIN tags t ON t.id = dt.tag_id
     WHERE dt.document_id = ANY($1::uuid[]) AND dt.confirmed ORDER BY t.name, t.id`,
    [docIds],
  )
}

async function collectionsForDocs(db: Queryable, docIds: string[]): Promise<CollectionNodeRow[]> {
  if (docIds.length === 0) return []
  return queryRows<CollectionNodeRow>(
    db,
    `SELECT DISTINCT c.id, c.name, c.parent_id, c.sort_order, c.is_system FROM document_collections dc JOIN collections c ON c.id = dc.collection_id
     WHERE dc.document_id = ANY($1::uuid[]) AND dc.confirmed`,
    [docIds],
  )
}

async function withAncestors(db: Queryable, collections: CollectionNodeRow[]): Promise<CollectionNodeRow[]> {
  const map = new Map<string, CollectionNodeRow>()
  for (const row of collections) map.set(row.id, row)
  let pending = [...map.values()].map((row) => row.parent_id).filter((id): id is string => Boolean(id))
  const seen = new Set<string>()
  while (pending.length > 0) {
    const next = pending.filter((id) => !seen.has(id) && !map.has(id))
    if (next.length === 0) break
    for (const id of next) seen.add(id)
    const rows = await queryRows<CollectionNodeRow>(
      db,
      'SELECT id, name, parent_id, sort_order, is_system FROM collections WHERE id = ANY($1::uuid[])',
      [next],
    )
    for (const row of rows) map.set(row.id, row)
    pending = rows.map((row) => row.parent_id).filter((id): id is string => Boolean(id))
  }
  return [...map.values()]
}

function sortCollectionsRootFirst(rows: CollectionNodeRow[]): CollectionNodeRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const children = new Map<string | null, CollectionNodeRow[]>()
  for (const row of rows) {
    const parentKey = row.parent_id && byId.has(row.parent_id) ? row.parent_id : null
    const list = children.get(parentKey) ?? []
    list.push(row)
    children.set(parentKey, list)
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }
  const out: CollectionNodeRow[] = []
  const visited = new Set<string>()
  const visit = (parent: string | null): void => {
    for (const row of children.get(parent) ?? []) {
      if (visited.has(row.id)) continue
      visited.add(row.id)
      out.push(row)
      visit(row.id)
    }
  }
  visit(null)
  // Defensive: include any rows left out (should not happen in a valid tree).
  for (const row of rows) if (!visited.has(row.id)) out.push(row)
  return out
}

