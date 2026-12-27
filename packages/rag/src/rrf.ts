import type { FusedItem, FusionList, RrfOptions } from './types.ts';

/**
 * Reciprocal Rank Fusion: fuse any number of ranked lists.
 *
 * For each list item at 1-based rank r: contribution = weight / (k + r).
 * Items are de-duplicated by `id` within a list (first occurrence wins) and
 * across lists; the payload from the first list that contained the item is
 * kept. Equal scores keep first-seen order.
 *
 * @example
 * const fused = rrfFuse([
 *   { name: 'keyword', items: keywordHits },               // [{ id, score, ... }]
 *   { name: 'semantic', items: semanticHits, weight: 1 },
 * ]);
 * // fused[i] = { id, item, rrfScore, ranks: [{ listIndex, name, rank, score }] }
 */
export function rrfFuse<T extends { id: string }>(
  lists: readonly FusionList<T>[],
  options: RrfOptions = {},
): Array<FusedItem<T>> {
  const k = Number.isFinite(options.k) && (options.k as number) > 0 ? (options.k as number) : 60;
  const entries = new Map<string, FusedItem<T>>();
  const order: string[] = [];

  lists.forEach((list, listIndex) => {
    if (!list || !Array.isArray(list.items)) return;
    const weight =
      typeof list.weight === 'number' && Number.isFinite(list.weight) && list.weight >= 0 ? list.weight : 1;
    const seen = new Set<string>();
    let rank = 0;
    for (const item of list.items) {
      if (!item || typeof item.id !== 'string' || item.id.length === 0) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      rank += 1;
      const rawScore = (item as { score?: unknown }).score;
      const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : null;
      const contribution = weight / (k + rank);
      let entry = entries.get(item.id);
      if (!entry) {
        entry = { id: item.id, item, rrfScore: 0, ranks: [] };
        entries.set(item.id, entry);
        order.push(item.id);
      }
      entry.rrfScore += contribution;
      entry.ranks.push({ listIndex, name: list.name ?? null, rank, score });
    }
  });

  // Stable sort by descending RRF score; ties keep first-seen order.
  const fused = order.map((id, index) => ({ entry: entries.get(id) as FusedItem<T>, index }));
  fused.sort((a, b) => b.entry.rrfScore - a.entry.rrfScore || a.index - b.index);
  const result = fused.map(({ entry }) => entry);
  if (typeof options.limit === 'number' && options.limit >= 0) {
    return result.slice(0, Math.floor(options.limit));
  }
  return result;
}

/** Normalize a raw list of `{ id, score? }` items into a fusion list. */
export function rankedList<T extends { id: string }>(
  name: string,
  items: readonly T[],
  weight?: number,
): FusionList<T> {
  return typeof weight === 'number' ? { name, items, weight } : { name, items };
}
