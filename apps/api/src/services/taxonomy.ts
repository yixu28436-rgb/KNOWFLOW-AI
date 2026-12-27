/**
 * Folders, collections and tags: CRUD with uniqueness, cycle/depth and
 * in-use protections. Counts are for confirmed taxonomy relations only (AI
 * suggestions do not inflate collection/tag document counts).
 */
import type { Collection, Folder, Tag } from '@knowflow/shared'
import {
  DEFAULT_LIMITS,
  normalizeDisplayName,
  normalizeTagName,
} from '@knowflow/shared'
import { randomUUID } from 'node:crypto'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import type { DbPool, Queryable } from '@knowflow/database'
import { conflict, duplicate, notFound, validationError } from '../errors.ts'
import { num, toIso } from '../http.ts'

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

type FolderRow = {
  id: string
  name: string
  parent_id: string | null
  created_at: Date | string
  updated_at: Date | string
  document_count?: string | number
}

function toFolder(row: FolderRow): Folder {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    documentCount: num(row.document_count),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  }
}

const FOLDER_SELECT = `SELECT f.id, f.name, f.parent_id, f.created_at, f.updated_at,
  (SELECT count(*) FROM documents d WHERE d.folder_id = f.id AND d.deleted_at IS NULL) AS document_count
  FROM folders f`

export async function listFolders(db: Queryable): Promise<Folder[]> {
  const rows = await queryRows<FolderRow>(db, `${FOLDER_SELECT} ORDER BY lower(f.name) ASC, f.id ASC`)
  return rows.map(toFolder)
}

async function getFolder(db: Queryable, id: string): Promise<Folder | null> {
  const row = await queryOne<FolderRow>(db, `${FOLDER_SELECT} WHERE f.id = $1`, [id])
  return row ? toFolder(row) : null
}

export async function createFolder(db: DbPool, input: { name: string; parentId?: string | null }): Promise<Folder> {
  const name = normalizeDisplayName(input.name)
  if (!name) throw validationError('文件夹名称不能为空')
  if (name.length > DEFAULT_LIMITS.maxFolderNameLength) throw validationError('文件夹名称过长')
  const parentId = input.parentId ?? null
  return withTransaction(db, async (client) => {
    if (parentId) {
      const parent = await queryOne<{ id: string }>(client, 'SELECT id FROM folders WHERE id = $1', [parentId])
      if (!parent) throw validationError('父文件夹不存在', [{ path: 'parentId', message: '父文件夹不存在' }])
    }
    const clash = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM folders WHERE parent_id IS NOT DISTINCT FROM $1 AND lower(name) = lower($2)',
      [parentId, name],
    )
    if (clash) throw duplicate('同一目录下已存在同名文件夹')
    const result = await client.query<{ id: string }>(
      'INSERT INTO folders (id, name, parent_id) VALUES (gen_random_uuid(), $1, $2) RETURNING id',
      [name, parentId],
    )
    const id = result.rows[0]?.id
    if (!id) throw new Error('文件夹创建失败')
    const folder = await getFolder(client, id)
    if (!folder) throw new Error('文件夹创建失败')
    return folder
  })
}

export async function updateFolder(
  db: DbPool,
  id: string,
  input: { name?: string; parentId?: string | null },
): Promise<Folder> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<FolderRow>(
      client,
      'SELECT id, name, parent_id, created_at, updated_at FROM folders WHERE id = $1 FOR UPDATE',
      [id],
    )
    if (!locked) throw notFound('文件夹不存在')
    const name = input.name !== undefined ? normalizeDisplayName(input.name) : locked.name
    if (!name) throw validationError('文件夹名称不能为空')
    const parentId = input.parentId !== undefined ? input.parentId : locked.parent_id
    if (parentId) {
      if (parentId === id) throw conflict('不能将文件夹移动到自身之下')
      // Reject cycles: the new parent must not be a descendant of this folder.
      let cursor: string | null = parentId
      const seen = new Set<string>()
      while (cursor) {
        if (cursor === id) throw conflict('不能将文件夹移动到其子文件夹之下')
        if (seen.has(cursor)) break
        seen.add(cursor)
        const parent: { id: string; parent_id: string | null } | undefined = await queryOne<{
          id: string
          parent_id: string | null
        }>(client, 'SELECT id, parent_id FROM folders WHERE id = $1', [cursor])
        if (!parent) throw validationError('父文件夹不存在', [{ path: 'parentId', message: '父文件夹不存在' }])
        cursor = parent.parent_id
      }
    }
    const clash = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM folders WHERE parent_id IS NOT DISTINCT FROM $1 AND lower(name) = lower($2) AND id <> $3',
      [parentId, name, id],
    )
    if (clash) throw duplicate('同一目录下已存在同名文件夹')
    await client.query('UPDATE folders SET name = $2, parent_id = $3 WHERE id = $1', [id, name, parentId])
    const folder = await getFolder(client, id)
    if (!folder) throw notFound('文件夹不存在')
    return folder
  })
}

export async function deleteFolder(db: DbPool, id: string): Promise<void> {
  await withTransaction(db, async (client) => {
    const locked = await queryOne<{ id: string }>(client, 'SELECT id FROM folders WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('文件夹不存在')
    const child = await queryOne<{ count: string }>(client, 'SELECT count(*)::text AS count FROM folders WHERE parent_id = $1', [id])
    if (Number(child?.count ?? 0) > 0) throw conflict('请先移动或删除子文件夹')
    // Trashed documents still reference the folder, so any document blocks deletion.
    const docs = await queryOne<{ count: string }>(
      client,
      'SELECT count(*)::text AS count FROM documents WHERE folder_id = $1',
      [id],
    )
    if (Number(docs?.count ?? 0) > 0) {
      throw conflict('文件夹中仍有文档（含回收站中的文档），请先移动或彻底删除文档', { documentCount: Number(docs?.count ?? 0) })
    }
    await client.query('DELETE FROM folders WHERE id = $1', [id])
  })
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

type CollectionRow = {
  id: string
  name: string
  parent_id: string | null
  description: string
  is_system: boolean
  sort_order: number
  created_at: Date | string
  updated_at: Date | string
  document_count?: string | number
}

function toCollection(row: CollectionRow): Collection {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    description: row.description ?? '',
    isSystem: row.is_system,
    sortOrder: num(row.sort_order),
    documentCount: num(row.document_count),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  }
}

const COLLECTION_TREE_SELECT = `
  WITH RECURSIVE tree AS (
    SELECT c.id, c.name, c.parent_id, c.description, c.is_system, c.sort_order, c.created_at, c.updated_at,
           0 AS depth, ARRAY[c.sort_order, 0] AS path
    FROM collections c WHERE c.parent_id IS NULL
    UNION ALL
    SELECT c.id, c.name, c.parent_id, c.description, c.is_system, c.sort_order, c.created_at, c.updated_at,
           t.depth + 1, t.path || c.sort_order
    FROM collections c JOIN tree t ON c.parent_id = t.id
  )
  SELECT t.id, t.name, t.parent_id, t.description, t.is_system, t.sort_order, t.created_at, t.updated_at,
         (SELECT count(*) FROM document_collections dc WHERE dc.collection_id = t.id AND dc.confirmed) AS document_count
  FROM tree t`

export async function listCollections(db: Queryable): Promise<Collection[]> {
  const rows = await queryRows<CollectionRow>(db, `${COLLECTION_TREE_SELECT} ORDER BY t.path ASC, lower(t.name) ASC`)
  return rows.map(toCollection)
}

/** Depth of a collection from the root (root = 0), or null if missing. */
async function collectionDepth(db: Queryable, id: string): Promise<number | null> {
  let cursor: string | null = id
  let depth = 0
  const seen = new Set<string>()
  while (cursor) {
    if (seen.has(cursor)) break
    seen.add(cursor)
    const row: { parent_id: string | null } | undefined = await queryOne<{ parent_id: string | null }>(
      db,
      'SELECT parent_id FROM collections WHERE id = $1',
      [cursor],
    )
    if (!row) return null
    if (row.parent_id === null) return depth
    depth += 1
    cursor = row.parent_id
  }
  return null
}

/** Height of a collection's subtree (leaf = 0). */
async function collectionSubtreeHeight(db: Queryable, id: string): Promise<number> {
  const row = await queryOne<{ height: number }>(
    db,
    `WITH RECURSIVE sub AS (
       SELECT id, 0 AS depth FROM collections WHERE id = $1
       UNION ALL
       SELECT c.id, sub.depth + 1 FROM collections c JOIN sub ON c.parent_id = sub.id
     )
     SELECT COALESCE(max(depth), 0)::int AS height FROM sub`,
    [id],
  )
  return Number(row?.height ?? 0)
}

const MAX_COLLECTION_DEPTH_INDEX = DEFAULT_LIMITS.maxCollectionDepth - 1

export async function createCollection(
  db: DbPool,
  input: { name: string; parentId?: string | null; description?: string },
): Promise<Collection> {
  const name = normalizeDisplayName(input.name)
  if (!name) throw validationError('分类名称不能为空')
  if (name.length > DEFAULT_LIMITS.maxCollectionNameLength) throw validationError('分类名称过长')
  const parentId = input.parentId ?? null
  const description = input.description ?? ''
  return withTransaction(db, async (client) => {
    let depth = 0
    if (parentId) {
      const parentDepth = await collectionDepth(client, parentId)
      if (parentDepth === null) throw validationError('父分类不存在', [{ path: 'parentId', message: '父分类不存在' }])
      depth = parentDepth + 1
      if (depth > MAX_COLLECTION_DEPTH_INDEX) throw conflict(`分类层级最多 ${DEFAULT_LIMITS.maxCollectionDepth} 级`)
    }
    const clash = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM collections WHERE parent_id IS NOT DISTINCT FROM $1 AND lower(name) = lower($2)',
      [parentId, name],
    )
    if (clash) throw duplicate('同一父分类下已存在同名分类')
    const orderRow = await queryOne<{ next: number }>(
      client,
      'SELECT COALESCE(max(sort_order), 0) + 1 AS next FROM collections WHERE parent_id IS NOT DISTINCT FROM $1',
      [parentId],
    )
    const id = randomUUID()
    await client.query(
      `INSERT INTO collections (id, name, parent_id, description, is_system, sort_order)
       VALUES ($1, $2, $3, $4, false, $5)`,
      [id, name, parentId, description, orderRow?.next ?? 1],
    )
    const row = await queryOne<CollectionRow>(
      client,
      `SELECT c.id, c.name, c.parent_id, c.description, c.is_system, c.sort_order, c.created_at, c.updated_at,
              0 AS document_count
       FROM collections c WHERE c.id = $1`,
      [id],
    )
    if (!row) throw new Error('分类创建失败')
    return toCollection(row)
  })
}

export async function updateCollection(
  db: DbPool,
  id: string,
  input: { name?: string; description?: string; parentId?: string | null },
): Promise<Collection> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<CollectionRow>(
      client,
      'SELECT id, name, parent_id, description, is_system, sort_order, created_at, updated_at FROM collections WHERE id = $1 FOR UPDATE',
      [id],
    )
    if (!locked) throw notFound('分类不存在')
    const name = input.name !== undefined ? normalizeDisplayName(input.name) : locked.name
    if (!name) throw validationError('分类名称不能为空')
    const description = input.description !== undefined ? input.description : locked.description
    const parentId = input.parentId !== undefined ? input.parentId : locked.parent_id

    if (parentId !== locked.parent_id) {
      let newDepth = 0
      if (parentId) {
        const parentDepth = await collectionDepth(client, parentId)
        if (parentDepth === null) throw validationError('父分类不存在', [{ path: 'parentId', message: '父分类不存在' }])
        newDepth = parentDepth + 1
        // Reject cycles: walk up from the new parent.
        let cursor: string | null = parentId
        const seen = new Set<string>()
        while (cursor) {
          if (cursor === id) throw conflict('不能将分类移动到自身或其子分类之下')
          if (seen.has(cursor)) break
          seen.add(cursor)
          const parent: { parent_id: string | null } | undefined = await queryOne<{ parent_id: string | null }>(
            client,
            'SELECT parent_id FROM collections WHERE id = $1',
            [cursor],
          )
          cursor = parent ? parent.parent_id : null
        }
      }
      const height = await collectionSubtreeHeight(client, id)
      if (newDepth + height > MAX_COLLECTION_DEPTH_INDEX) {
        throw conflict(`分类层级最多 ${DEFAULT_LIMITS.maxCollectionDepth} 级，无法移动到该位置`)
      }
    }
    const clash = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM collections WHERE parent_id IS NOT DISTINCT FROM $1 AND lower(name) = lower($2) AND id <> $3',
      [parentId, name, id],
    )
    if (clash) throw duplicate('同一父分类下已存在同名分类')
    await client.query(
      'UPDATE collections SET name = $2, description = $3, parent_id = $4 WHERE id = $1',
      [id, name, description, parentId],
    )
    const row = await queryOne<CollectionRow>(
      client,
      `SELECT c.id, c.name, c.parent_id, c.description, c.is_system, c.sort_order, c.created_at, c.updated_at,
              (SELECT count(*) FROM document_collections dc WHERE dc.collection_id = c.id AND dc.confirmed) AS document_count
       FROM collections c WHERE c.id = $1`,
      [id],
    )
    if (!row) throw notFound('分类不存在')
    return toCollection(row)
  })
}

export type DeleteCollectionOptions = { force?: boolean }

export async function deleteCollection(db: DbPool, id: string, options: DeleteCollectionOptions = {}): Promise<{ forced: boolean; relationsRemoved: number }> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<{ id: string }>(client, 'SELECT id FROM collections WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('分类不存在')
    const child = await queryOne<{ count: string }>(client, 'SELECT count(*)::text AS count FROM collections WHERE parent_id = $1', [id])
    if (Number(child?.count ?? 0) > 0) throw conflict('请先删除或移动子分类')
    const rel = await queryOne<{ count: string }>(
      client,
      'SELECT count(*)::text AS count FROM document_collections WHERE collection_id = $1',
      [id],
    )
    const relationCount = Number(rel?.count ?? 0)
    if (relationCount > 0 && !options.force) {
      throw conflict('该分类下仍有关联文档；如确认删除分类并移除关联，请传入 force=true', { documentCount: relationCount })
    }
    if (relationCount > 0) {
      await client.query('DELETE FROM document_collections WHERE collection_id = $1', [id])
    }
    await client.query('DELETE FROM collections WHERE id = $1', [id])
    return { forced: relationCount > 0, relationsRemoved: relationCount }
  })
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

type TagRow = {
  id: string
  name: string
  created_at: Date | string
  document_count?: string | number
}

function toTag(row: TagRow): Tag {
  return {
    id: row.id,
    name: row.name,
    documentCount: num(row.document_count),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  }
}

export async function listTags(db: Queryable): Promise<Tag[]> {
  const rows = await queryRows<TagRow>(
    db,
    `SELECT t.id, t.name, t.created_at,
            (SELECT count(*) FROM document_tags dt WHERE dt.tag_id = t.id AND dt.confirmed) AS document_count
     FROM tags t ORDER BY lower(t.name) ASC, t.id ASC`,
  )
  return rows.map(toTag)
}

async function getTag(db: Queryable, id: string): Promise<Tag | null> {
  const row = await queryOne<TagRow>(
    db,
    `SELECT t.id, t.name, t.created_at,
            (SELECT count(*) FROM document_tags dt WHERE dt.tag_id = t.id AND dt.confirmed) AS document_count
     FROM tags t WHERE t.id = $1`,
    [id],
  )
  return row ? toTag(row) : null
}

export async function createTag(db: DbPool, input: { name: string }): Promise<Tag> {
  const display = normalizeDisplayName(input.name)
  const normalized = normalizeTagName(input.name)
  if (!display || !normalized) throw validationError('标签名称不能为空')
  if (display.length > DEFAULT_LIMITS.maxTagNameLength) throw validationError('标签名称最长 60 个字符')
  return withTransaction(db, async (client) => {
    const existing = await queryOne<{ id: string }>(client, 'SELECT id FROM tags WHERE normalized_name = $1', [normalized])
    if (existing) throw duplicate('标签已存在', { existingId: existing.id })
    const id = randomUUID()
    try {
      await client.query('INSERT INTO tags (id, name, normalized_name) VALUES ($1, $2, $3)', [id, display, normalized])
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505') {
        throw duplicate('标签已存在')
      }
      throw error
    }
    const tag = await getTag(client, id)
    if (!tag) throw new Error('标签创建失败')
    return tag
  })
}

export async function updateTag(db: DbPool, id: string, input: { name: string }): Promise<Tag> {
  const display = normalizeDisplayName(input.name)
  const normalized = normalizeTagName(input.name)
  if (!display || !normalized) throw validationError('标签名称不能为空')
  if (display.length > DEFAULT_LIMITS.maxTagNameLength) throw validationError('标签名称最长 60 个字符')
  return withTransaction(db, async (client) => {
    const locked = await queryOne<{ id: string }>(client, 'SELECT id FROM tags WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('标签不存在')
    const clash = await queryOne<{ id: string }>(client, 'SELECT id FROM tags WHERE normalized_name = $1 AND id <> $2', [normalized, id])
    if (clash) throw duplicate('已存在同名标签', { existingId: clash.id })
    try {
      await client.query('UPDATE tags SET name = $2, normalized_name = $3 WHERE id = $1', [id, display, normalized])
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505') {
        throw duplicate('已存在同名标签')
      }
      throw error
    }
    const tag = await getTag(client, id)
    if (!tag) throw notFound('标签不存在')
    return tag
  })
}

export async function deleteTag(db: DbPool, id: string, options: { force?: boolean } = {}): Promise<{ forced: boolean; relationsRemoved: number }> {
  return withTransaction(db, async (client) => {
    const locked = await queryOne<{ id: string }>(client, 'SELECT id FROM tags WHERE id = $1 FOR UPDATE', [id])
    if (!locked) throw notFound('标签不存在')
    const rel = await queryOne<{ count: string }>(client, 'SELECT count(*)::text AS count FROM document_tags WHERE tag_id = $1', [id])
    const relationCount = Number(rel?.count ?? 0)
    if (relationCount > 0 && !options.force) {
      throw conflict('该标签仍被文档使用；如确认删除标签并移除关联，请传入 force=true', { documentCount: relationCount })
    }
    if (relationCount > 0) {
      await client.query('DELETE FROM document_tags WHERE tag_id = $1', [id])
    }
    await client.query('DELETE FROM tags WHERE id = $1', [id])
    return { forced: relationCount > 0, relationsRemoved: relationCount }
  })
}
