/**
 * Explainable related-document discovery for DocumentDetail and the graph.
 * Combines shared confirmed tags/collections, shared mentioned entities and
 * (when an embedding model has vectors for both documents) cosine similarity.
 * Every result carries a human-readable reason; nothing is fabricated.
 */
import { queryRows, queryOne } from '@knowflow/database'
import type { Queryable } from '@knowflow/database'
import type { RelatedDocument } from '@knowflow/shared'

type Candidate = {
  tags: Set<string>
  collections: Set<string>
  entities: Set<string>
  semantic: number | null
}

const SEMANTIC_MIN = 0.55

function addName(map: Map<string, Candidate>, docId: string, kind: 'tags' | 'collections' | 'entities', name: string): void {
  let entry = map.get(docId)
  if (!entry) {
    entry = { tags: new Set(), collections: new Set(), entities: new Set(), semantic: null }
    map.set(docId, entry)
  }
  entry[kind].add(name)
}

function scoreCandidate(candidate: Candidate): { score: number; reason: string } {
  const shared = Math.min(
    1,
    0.35 * Math.min(candidate.tags.size, 3) +
      0.25 * Math.min(candidate.collections.size, 2) +
      0.2 * Math.min(candidate.entities.size, 2),
  )
  const semantic = candidate.semantic === null ? 0 : Math.max(0, Math.min(1, candidate.semantic))
  let score: number
  if (candidate.tags.size + candidate.collections.size + candidate.entities.size > 0 && candidate.semantic !== null) {
    score = Math.min(1, shared * 0.5 + semantic * 0.6)
  } else if (candidate.semantic !== null) {
    score = Math.min(1, semantic)
  } else {
    score = shared
  }
  const reasons: string[] = []
  if (candidate.tags.size > 0) reasons.push(`共享标签：${[...candidate.tags].slice(0, 3).join('、')}`)
  if (candidate.collections.size > 0) reasons.push(`同属分类：${[...candidate.collections].slice(0, 2).join('、')}`)
  if (candidate.entities.size > 0) reasons.push(`提及相同实体：${[...candidate.entities].slice(0, 3).join('、')}`)
  if (candidate.semantic !== null) reasons.push(`语义相似度 ${candidate.semantic.toFixed(2)}`)
  return { score: Math.round(score * 100) / 100, reason: reasons.join('；') || '相关知识' }
}

async function activeEmbeddingModelId(db: Queryable): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    db,
    "SELECT id FROM model_configs WHERE role = 'embedding' AND is_default AND enabled LIMIT 1",
  )
  return row?.id ?? null
}

/** Related documents for one document, best-first, at most `limit` (default 6). */
export async function getRelatedDocuments(db: Queryable, documentId: string, limit = 6): Promise<RelatedDocument[]> {
  const candidates = new Map<string, Candidate>()
  const tagRows = await queryRows<{ other_id: string; name: string }>(
    db,
    `SELECT dt2.document_id AS other_id, t.name AS name
     FROM document_tags dt1
     JOIN document_tags dt2 ON dt2.tag_id = dt1.tag_id AND dt2.document_id <> dt1.document_id AND dt2.confirmed
     JOIN tags t ON t.id = dt1.tag_id
     JOIN documents d ON d.id = dt2.document_id AND d.deleted_at IS NULL
     WHERE dt1.document_id = $1 AND dt1.confirmed`,
    [documentId],
  )
  for (const row of tagRows) addName(candidates, row.other_id, 'tags', row.name)

  const collectionRows = await queryRows<{ other_id: string; name: string }>(
    db,
    `SELECT dc2.document_id AS other_id, c.name AS name
     FROM document_collections dc1
     JOIN document_collections dc2 ON dc2.collection_id = dc1.collection_id AND dc2.document_id <> dc1.document_id AND dc2.confirmed
     JOIN collections c ON c.id = dc1.collection_id
     JOIN documents d ON d.id = dc2.document_id AND d.deleted_at IS NULL
     WHERE dc1.document_id = $1 AND dc1.confirmed`,
    [documentId],
  )
  for (const row of collectionRows) addName(candidates, row.other_id, 'collections', row.name)

  const entityRows = await queryRows<{ other_id: string; name: string }>(
    db,
    `SELECT m2.document_id AS other_id, e.name AS name
     FROM document_entity_mentions m1
     JOIN document_entity_mentions m2 ON m2.entity_id = m1.entity_id AND m2.document_id <> m1.document_id
     JOIN entities e ON e.id = m1.entity_id
     JOIN documents d ON d.id = m2.document_id AND d.deleted_at IS NULL
     WHERE m1.document_id = $1`,
    [documentId],
  )
  for (const row of entityRows) addName(candidates, row.other_id, 'entities', row.name)

  // Semantic similarity (only when the active embedding model has vectors for current chunks).
  try {
    const modelId = await activeEmbeddingModelId(db)
    if (modelId) {
      const semanticRows = await queryRows<{ other_id: string; sim: number }>(
        db,
        `WITH docs AS (
           SELECT id, current_version_id FROM documents WHERE deleted_at IS NULL
         )
         SELECT cb.document_id AS other_id, MAX(1 - (ea.embedding <=> eb.embedding)) AS sim
         FROM embeddings ea
         JOIN document_chunks ca ON ca.id = ea.chunk_id
         JOIN docs da ON da.id = ca.document_id AND da.current_version_id = ca.version_id
         JOIN embeddings eb ON eb.model_config_id = ea.model_config_id
         JOIN document_chunks cb ON cb.id = eb.chunk_id
         JOIN docs db ON db.id = cb.document_id AND db.current_version_id = cb.version_id
         WHERE ea.model_config_id = $2 AND ca.document_id = $1 AND cb.document_id <> $1
         GROUP BY cb.document_id
         HAVING MAX(1 - (ea.embedding <=> eb.embedding)) > $3
         ORDER BY sim DESC
         LIMIT 12`,
        [documentId, modelId, SEMANTIC_MIN],
      )
      for (const row of semanticRows) {
        let entry = candidates.get(row.other_id)
        if (!entry) {
          entry = { tags: new Set(), collections: new Set(), entities: new Set(), semantic: null }
          candidates.set(row.other_id, entry)
        }
        entry.semantic = Math.max(entry.semantic ?? 0, Number(row.sim) || 0)
      }
    }
  } catch {
    // Related documents are best-effort; semantic lookup failures must not break the detail view.
  }

  if (candidates.size === 0) return []
  const ids = [...candidates.keys()]
  const titles = await queryRows<{ id: string; title: string }>(
    db,
    'SELECT id, title FROM documents WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL',
    [ids],
  )
  const titleById = new Map(titles.map((row) => [row.id, row.title]))
  const results: RelatedDocument[] = []
  for (const [docId, candidate] of candidates) {
    const title = titleById.get(docId)
    if (!title) continue
    const { score, reason } = scoreCandidate(candidate)
    if (score <= 0) continue
    results.push({ documentId: docId, title, score, reason })
  }
  results.sort((a, b) => b.score - a.score || a.documentId.localeCompare(b.documentId))
  return results.slice(0, limit)
}

/**
 * Related pairs among a set of documents (for graph related_document edges).
 * Returns at most `maxPairs`, deduplicated with a < b ordering.
 */
export async function getRelatedPairs(
  db: Queryable,
  docIds: string[],
  maxPairs = 24,
): Promise<{ sourceId: string; targetId: string; score: number; reason: string }[]> {
  if (docIds.length < 2) return []
  const pairs = new Map<string, Candidate>()
  const addPair = (a: string, b: string, kind: 'tags' | 'collections' | 'entities', name: string): void => {
    const [left, right] = a < b ? [a, b] : [b, a]
    if (!left || !right || left === right) return
    addName(pairs, `${left}|${right}`, kind, name)
  }
  const tagRows = await queryRows<{ a: string; b: string; name: string }>(
    db,
    `SELECT dt1.document_id AS a, dt2.document_id AS b, t.name AS name
     FROM document_tags dt1
     JOIN document_tags dt2 ON dt2.tag_id = dt1.tag_id AND dt1.document_id < dt2.document_id AND dt2.confirmed
     JOIN tags t ON t.id = dt1.tag_id
     WHERE dt1.confirmed AND dt1.document_id = ANY($1::uuid[]) AND dt2.document_id = ANY($1::uuid[])`,
    [docIds],
  )
  for (const row of tagRows) addPair(row.a, row.b, 'tags', row.name)
  const collectionRows = await queryRows<{ a: string; b: string; name: string }>(
    db,
    `SELECT dc1.document_id AS a, dc2.document_id AS b, c.name AS name
     FROM document_collections dc1
     JOIN document_collections dc2 ON dc2.collection_id = dc1.collection_id AND dc1.document_id < dc2.document_id AND dc2.confirmed
     JOIN collections c ON c.id = dc1.collection_id
     WHERE dc1.confirmed AND dc1.document_id = ANY($1::uuid[]) AND dc2.document_id = ANY($1::uuid[])`,
    [docIds],
  )
  for (const row of collectionRows) addPair(row.a, row.b, 'collections', row.name)
  const entityRows = await queryRows<{ a: string; b: string; name: string }>(
    db,
    `SELECT m1.document_id AS a, m2.document_id AS b, e.name AS name
     FROM document_entity_mentions m1
     JOIN document_entity_mentions m2 ON m2.entity_id = m1.entity_id AND m1.document_id < m2.document_id
     JOIN entities e ON e.id = m1.entity_id
     WHERE m1.document_id = ANY($1::uuid[]) AND m2.document_id = ANY($1::uuid[])`,
    [docIds],
  )
  for (const row of entityRows) addPair(row.a, row.b, 'entities', row.name)

  // Semantic pairs (bounded to the first 40 documents to keep the query small).
  try {
    const modelId = await activeEmbeddingModelId(db)
    if (modelId && docIds.length >= 2) {
      const limited = docIds.slice(0, 40)
      const semanticRows = await queryRows<{ a: string; b: string; sim: number }>(
        db,
        `WITH docs AS (
           SELECT id, current_version_id FROM documents WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL
         )
         SELECT ca.document_id AS a, cb.document_id AS b, MAX(1 - (ea.embedding <=> eb.embedding)) AS sim
         FROM embeddings ea
         JOIN document_chunks ca ON ca.id = ea.chunk_id
         JOIN docs da ON da.id = ca.document_id AND da.current_version_id = ca.version_id
         JOIN embeddings eb ON eb.model_config_id = ea.model_config_id
         JOIN document_chunks cb ON cb.id = eb.chunk_id
         JOIN docs db ON db.id = cb.document_id AND db.current_version_id = cb.version_id
         WHERE ea.model_config_id = $2 AND ca.document_id < cb.document_id
         GROUP BY ca.document_id, cb.document_id
         HAVING MAX(1 - (ea.embedding <=> eb.embedding)) > 0.72
         ORDER BY sim DESC
         LIMIT 20`,
        [limited, modelId],
      )
      for (const row of semanticRows) {
        const key = `${row.a}|${row.b}`
        let entry = pairs.get(key)
        if (!entry) {
          entry = { tags: new Set(), collections: new Set(), entities: new Set(), semantic: null }
          pairs.set(key, entry)
        }
        entry.semantic = Math.max(entry.semantic ?? 0, Number(row.sim) || 0)
      }
    }
  } catch {
    // best-effort
  }

  const results: { sourceId: string; targetId: string; score: number; reason: string }[] = []
  for (const [key, candidate] of pairs) {
    const [sourceId, targetId] = key.split('|')
    if (!sourceId || !targetId) continue
    const { score, reason } = scoreCandidate(candidate)
    if (score <= 0) continue
    results.push({ sourceId, targetId, score, reason })
  }
  results.sort((a, b) => b.score - a.score || a.sourceId.localeCompare(b.sourceId) || a.targetId.localeCompare(b.targetId))
  return results.slice(0, maxPairs)
}
