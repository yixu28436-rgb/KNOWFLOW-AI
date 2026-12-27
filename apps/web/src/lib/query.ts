import type { QueryClient } from '@tanstack/react-query';

/** Central query keys so invalidation stays consistent across pages. */
export const QK = {
  overview: ['stats', 'overview'] as const,
  knowledge: ['stats', 'knowledge'] as const,
  documents: ['documents'] as const,
  document: (id: string) => ['document', id] as const,
  folders: ['folders'] as const,
  collections: ['collections'] as const,
  tags: ['tags'] as const,
  models: ['models'] as const,
  settings: ['settings'] as const,
  jobs: ['jobs'] as const,
  searchHistory: ['search-history'] as const,
  conversations: ['conversations'] as const,
  conversation: (id: string) => ['conversation', id] as const,
  graph: ['graph'] as const,
  graphEntities: ['graph-entities'] as const,
  graphRelations: (entityId?: string) =>
    entityId ? (['graph-relations', entityId] as const) : (['graph-relations'] as const),
  cards: ['review-cards'] as const,
  plans: ['review-plans'] as const,
  reviewStats: ['review-stats'] as const,
  weeklySummary: ['review-weekly'] as const,
  backups: ['backups'] as const,
  backupConfig: ['backup-config'] as const,
  audit: ['audit'] as const,
  logs: ['logs'] as const,
  systemHealth: ['system-health'] as const,
  publicHealth: ['public-health'] as const,
} as const;

type Key = readonly unknown[];

/** Invalidate several query-key prefixes in parallel. */
export async function invalidateKeys(queryClient: QueryClient, keys: readonly Key[]): Promise<void> {
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/**
 * Invalidate everything affected by a document mutation: lists, detail,
 * folders/counts, taxonomy counts, dashboard, jobs, graph and statistics.
 */
export async function invalidateDocumentScope(queryClient: QueryClient, documentId?: string): Promise<void> {
  const keys: Key[] = [
    QK.documents,
    QK.overview,
    QK.knowledge,
    QK.folders,
    QK.collections,
    QK.tags,
    QK.jobs,
    QK.graph,
    QK.graphEntities,
    QK.graphRelations(),
    QK.cards,
    QK.reviewStats,
    QK.weeklySummary,
  ];
  if (documentId) keys.push(QK.document(documentId));
  await invalidateKeys(queryClient, keys);
}

/** Invalidate taxonomy lists + dashboard/statistics after collection/tag changes. */
export async function invalidateTaxonomyScope(queryClient: QueryClient): Promise<void> {
  await invalidateKeys(queryClient, [QK.collections, QK.tags, QK.overview, QK.knowledge, QK.documents, QK.graph]);
}

/** Invalidate AI model / consent changes across pages that show AI readiness. */
export async function invalidateAiScope(queryClient: QueryClient): Promise<void> {
  await invalidateKeys(queryClient, [QK.models, QK.settings, QK.overview, QK.knowledge, QK.systemHealth, QK.conversations]);
}
