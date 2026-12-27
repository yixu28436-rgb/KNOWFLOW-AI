/**
 * Normalisation helpers shared by the API and seed logic.
 * Pure string functions (no Node APIs) so the browser can import them too.
 */

/** Trim and collapse internal whitespace (used for folders, collections, tags). */
export function normalizeDisplayName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ')
}

/** Tags are unique case-insensitively after trimming/collapsing whitespace. */
export function normalizeTagName(name: string): string {
  return normalizeDisplayName(name).toLowerCase()
}

/** Entity names are matched case-insensitively; aliases reuse the same rule. */
export function normalizeEntityName(name: string): string {
  return normalizeDisplayName(name).toLowerCase()
}

/** Normalise a filename for display and matching (never used as a storage path). */
export function sanitizeFilename(name: string): string {
  // Strip any path components supplied by clients (Windows and POSIX).
  const base = name.split(/[\\/]/u).pop() ?? ''
  // Remove control characters and bidi override characters that could disguise extensions.
  return base
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim()
    .slice(0, 255)
}

/** Extract the canonical lower-case extension (without the dot) from a filename. */
export function extensionOf(filename: string): string {
  const base = sanitizeFilename(filename)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** Remove the extension from a display filename. */
export function stripExtension(filename: string): string {
  const base = sanitizeFilename(filename)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** Default document title derived from the filename. */
export function titleFromFilename(filename: string): string {
  return stripExtension(filename).trim().slice(0, 300) || '未命名文档'
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
