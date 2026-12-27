/** Tree helpers for folders and multi-level knowledge collections (flat API data → tree). */

export interface TreeItem {
  id: string;
  parentId: string | null;
}

export interface TreeNode<T> {
  node: T;
  depth: number;
  children: TreeNode<T>[];
}

export interface TreeOptions<T> {
  compare?: (a: T, b: T) => number;
}

/**
 * Build a forest from flat rows. Rows whose parent is missing are treated as
 * roots (so a stale parentId never hides data); cycles are guarded.
 */
export function buildTree<T extends TreeItem>(items: T[], options: TreeOptions<T> = {}): TreeNode<T>[] {
  const ids = new Set(items.map((item) => item.id));
  const byParent = new Map<string | null, T[]>();
  for (const item of items) {
    const parentKey = item.parentId && ids.has(item.parentId) ? item.parentId : null;
    const bucket = byParent.get(parentKey);
    if (bucket) bucket.push(item);
    else byParent.set(parentKey, [item]);
  }

  const visited = new Set<string>();
  const build = (parentKey: string | null, depth: number): TreeNode<T>[] => {
    const raw = byParent.get(parentKey) ?? [];
    const children = options.compare ? [...raw].sort(options.compare) : [...raw];
    const nodes: TreeNode<T>[] = [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      nodes.push({ node: child, depth, children: build(child.id, depth + 1) });
    }
    return nodes;
  };

  return build(null, 0);
}

/** Depth-first flatten of a tree (for Select options, breadcrumbs, counts). */
export function flattenTree<T>(nodes: TreeNode<T>[]): TreeNode<T>[] {
  const out: TreeNode<T>[] = [];
  const walk = (list: TreeNode<T>[]): void => {
    for (const item of list) {
      out.push(item);
      walk(item.children);
    }
  };
  walk(nodes);
  return out;
}

/** All descendant ids of `rootId` (excluding the root itself). */
export function collectDescendantIds<T extends TreeItem>(items: T[], rootId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const bucket = childrenByParent.get(item.parentId);
    if (bucket) bucket.push(item.id);
    else childrenByParent.set(item.parentId, [item.id]);
  }
  const result = new Set<string>();
  const queue = [...(childrenByParent.get(rootId) ?? [])];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id || result.has(id)) continue;
    result.add(id);
    queue.push(...(childrenByParent.get(id) ?? []));
  }
  return result;
}

/** Path from root to `targetId` (inclusive), used for breadcrumbs. */
export function findPath<T extends TreeItem>(items: T[], targetId: string): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const path: T[] = [];
  let current = byId.get(targetId);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

export function compareByName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, 'zh-Hans-CN');
}

export function compareCollections(
  a: { name: string; sortOrder?: number },
  b: { name: string; sortOrder?: number },
): number {
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || compareByName(a, b);
}
