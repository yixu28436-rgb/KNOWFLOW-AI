/**
 * Tolerant JSON extraction from model output: models often wrap valid JSON in
 * Markdown code fences or short prose. Never fabricates values — if no balanced
 * JSON object/array can be parsed, it reports an error.
 */

export type ModelJsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

function tryParse(text: string): ModelJsonParseResult | null {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/** Return the balanced JSON object/array starting at `start` (string-aware). */
function findBalancedJson(text: string, start: number): string | null {
  const open = text[start];
  if (open !== '{' && open !== '[') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) {
        // Type-matched closing bracket.
        const close = open === '{' ? '}' : ']';
        return char === close ? text.slice(start, index + 1) : null;
      }
      if (depth < 0) return null;
    }
  }
  return null;
}

function extractFencedBody(text: string): string | null {
  const match = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(text);
  return match?.[1]?.trim() ?? null;
}

function parseCandidates(candidates: string[]): ModelJsonParseResult | null {
  for (const candidate of candidates) {
    const trimmed = candidate.trim().replace(/^\uFEFF/, '');
    if (!trimmed) continue;
    const direct = tryParse(trimmed);
    if (direct) return direct;
  }
  return null;
}

/**
 * Parse the JSON value contained in a model response.
 * Tries: whole text → fenced code block → balanced object/array starting at any
 * `{` or `[` (in the whole text and inside the first code fence).
 */
export function tryParseModelJson(raw: string): ModelJsonParseResult {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, error: '模型输出为空，无法解析 JSON' };
  }
  const text = raw.trim().replace(/^\uFEFF/, '');
  const direct = parseCandidates([text]);
  if (direct) return direct;

  const fenced = extractFencedBody(text);
  if (fenced) {
    const parsed = parseCandidates([fenced]);
    if (parsed) return parsed;
  }

  for (const source of fenced ? [text, fenced] : [text]) {
    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char !== '{' && char !== '[') continue;
      const candidate = findBalancedJson(source, index);
      if (!candidate) continue;
      const parsed = tryParse(candidate);
      if (parsed) return parsed;
    }
  }

  return {
    ok: false,
    error: '模型输出不是合法 JSON（可能被截断或包含非 JSON 文本）',
  };
}

/** Parse or throw a plain Error with a safe message (no raw content). */
export function parseModelJson(raw: string): unknown {
  const result = tryParseModelJson(raw);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
