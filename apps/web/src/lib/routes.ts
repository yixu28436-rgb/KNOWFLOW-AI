/** Route builders for deep links into document previews. */
export interface DocumentPreviewLinkOptions {
  tab?: string;
  chunkId?: string | null;
  page?: number | null;
}

/**
 * Deep link that opens the library with a document preview at a specific
 * chunk/page. `/documents/:id` renders the library with the detail panel open at
 * that document and keeps the URL; `tab`, `chunk` and `previewPage` stay in the query.
 */
export function documentPreviewPath(documentId: string, options: DocumentPreviewLinkOptions = {}): string {
  const params = new URLSearchParams();
  params.set('tab', options.tab ?? 'preview');
  if (options.chunkId) params.set('chunk', options.chunkId);
  if (options.page) params.set('previewPage', String(options.page));
  return `/documents/${encodeURIComponent(documentId)}?${params.toString()}`;
}

/** Link to a document detail (overview tab). */
export function documentPath(documentId: string): string {
  return `/documents/${encodeURIComponent(documentId)}`;
}
