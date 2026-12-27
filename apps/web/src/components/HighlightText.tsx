import { Fragment } from 'react';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Split a query into unique, longest-first highlight terms (max 8). */
export function queryTerms(query: string): string[] {
  // Deduplicate case-insensitively (the highlight regex is case-insensitive),
  // keeping the first spelling, then prefer longer terms for overlapping matches.
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.split(/\s+/)) {
    const term = raw.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms.sort((a, b) => b.length - a.length).slice(0, 8);
}

export interface HighlightTextProps {
  text: string;
  query: string;
}

/**
 * Safely highlight query terms in a plain-text snippet with <mark> elements.
 * No HTML from the server is ever injected (the API returns plain snippets).
 */
export function HighlightText({ text, query }: HighlightTextProps) {
  const terms = queryTerms(query);
  if (!text) return null;
  if (terms.length === 0) return <>{text}</>;
  const regex = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="kf-mark">
            {part}
          </mark>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}
