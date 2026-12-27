import {
  extractionMapSchema,
  extractionReduceSchema,
  normalizeWhitespace,
  type CollectionOption,
  type ExtractionCard,
  type ExtractionCategory,
  type ExtractionCategorySuggestion,
  type ExtractionEntity,
  type ExtractionKeyData,
  type ExtractionKeyPoint,
  type ExtractionMapOutput,
  type ExtractionReduceOutput,
  type ExtractionRelation,
  type ExtractionResult,
  type ExtractionSourceChunk,
  type ExtractionTerm,
  type TokenUsage,
} from '@knowflow/rag';
import type { ZodType } from 'zod';
import { AiConfigError, AiResponseInvalidError } from './errors.ts';
import { tryParseModelJson } from './json.ts';
import {
  buildExtractionCorrectionMessage,
  buildExtractionMapMessages,
  buildExtractionReduceMessages,
} from './prompts.ts';
import type { ChatMessage, ChatProvider } from './types.ts';

export type ExtractKnowledgeOptions = {
  provider: ChatProvider;
  /** Chunks of the current document version with real chunk IDs (non-empty ones are used). */
  chunks: readonly ExtractionSourceChunk[];
  title?: string | null;
  language?: string | null;
  /** Existing collections the model may map categories to (ids are verified server-side). */
  collections?: readonly CollectionOption[];
  /** Existing tag names, passed to the prompt to encourage reuse. */
  existingTags?: readonly string[];
  /** Character budget per map batch (default 6000). */
  maxCharsPerBatch?: number;
  /** Chunk count budget per map batch (default 12). */
  maxChunksPerBatch?: number;
  signal?: AbortSignal;
};

type StructuredCallResult<T> = {
  value: T;
  model: string;
  usage: TokenUsage | null;
  calls: number;
  raw: string;
};

type ResolvedStructure = {
  summary: string;
  keyPoints: ExtractionKeyPoint[];
  keywords: string[];
  terms: ExtractionTerm[];
  keyData: ExtractionKeyData[];
  categories: ExtractionCategory[];
  tags: string[];
  cards: ExtractionCard[];
  entities: ExtractionEntity[];
  relations: ExtractionRelation[];
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function normalizeKey(value: string): string {
  return normalizeWhitespace(value).toLowerCase();
}

function unionStrings(a: readonly string[], b: readonly string[]): string[] {
  const out = [...a];
  for (const value of b) if (!out.includes(value)) out.push(value);
  return out;
}

function addUsage(total: TokenUsage | null, usage: TokenUsage | null): TokenUsage | null {
  if (!usage) return total;
  const next: TokenUsage = { ...(total ?? {}) };
  if (usage.promptTokens !== undefined) next.promptTokens = (next.promptTokens ?? 0) + usage.promptTokens;
  if (usage.completionTokens !== undefined) {
    next.completionTokens = (next.completionTokens ?? 0) + usage.completionTokens;
  }
  if (usage.totalTokens !== undefined) next.totalTokens = (next.totalTokens ?? 0) + usage.totalTokens;
  return next;
}

function formatZodIssues(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
}

/**
 * Call the chat model, parse JSON, validate with Zod; on failure retry ONCE
 * with a correction message that includes the raw assistant output and the
 * concrete validation errors. Throws AiResponseInvalidError after the retry.
 */
async function callStructured<T>(
  provider: ChatProvider,
  messages: ChatMessage[],
  schema: ZodType<T>,
  label: string,
  signal?: AbortSignal,
): Promise<StructuredCallResult<T>> {
  let currentMessages = messages;
  let calls = 0;
  let usage: TokenUsage | null = null;
  let model = provider.model;
  let lastRaw = '';
  let lastErrors: string[] = [];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await provider.chat({
      messages: currentMessages,
      responseFormat: 'json',
      ...(signal ? { signal } : {}),
    });
    calls += 1;
    usage = addUsage(usage, response.usage);
    model = response.model || model;
    lastRaw = response.text;

    const parsed = tryParseModelJson(response.text);
    let errors: string[];
    if (!parsed.ok) {
      errors = [parsed.error];
    } else {
      const validated = schema.safeParse(parsed.value);
      if (validated.success) {
        return { value: validated.data, model, usage, calls, raw: response.text };
      }
      errors = formatZodIssues(validated.error);
    }
    lastErrors = errors;

    if (attempt === 0) {
      currentMessages = [
        ...currentMessages,
        { role: 'assistant', content: response.text.slice(0, 8000) },
        { role: 'user', content: buildExtractionCorrectionMessage(errors) },
      ];
    }
  }

  throw new AiResponseInvalidError(
    `${label}未通过校验（已重试 1 次）：${lastErrors[0] ?? '输出格式错误'}`,
    { errors: lastErrors, attempts: calls, raw: lastRaw.slice(0, 4000), usage, model },
  );
}

function extractChunkMarkers(input: string): string[] {
  const markers: string[] = [];
  for (const match of input.matchAll(/C\s*#?\s*(\d+)/gi)) {
    const marker = `C${Number(match[1])}`;
    if (!markers.includes(marker)) markers.push(marker);
  }
  return markers;
}

function resolveChunkSources(
  rawSources: readonly string[],
  markerToChunk: ReadonlyMap<string, string>,
): { chunkIds: string[]; unknown: number } {
  const chunkIds: string[] = [];
  let unknown = 0;
  for (const raw of rawSources ?? []) {
    const markers = extractChunkMarkers(String(raw ?? ''));
    if (markers.length === 0) {
      unknown += 1;
      continue;
    }
    for (const marker of markers) {
      const chunkId = markerToChunk.get(marker);
      if (!chunkId) {
        unknown += 1;
        continue;
      }
      if (!chunkIds.includes(chunkId)) chunkIds.push(chunkId);
    }
  }
  return { chunkIds, unknown };
}

function normalizeCategoryKey(value: string): string {
  return normalizeWhitespace(value).toLowerCase().replace(/[\\/〉>]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function resolveCategories(
  suggestions: readonly ExtractionCategorySuggestion[],
  collections: readonly CollectionOption[],
  warnings: string[],
  label: string,
): ExtractionCategory[] {
  const byId = new Map<string, CollectionOption>();
  const byName = new Map<string, CollectionOption>();
  for (const collection of collections) {
    byId.set(collection.id, collection);
    const key = normalizeCategoryKey(collection.name);
    if (!byName.has(key)) byName.set(key, collection);
  }
  const out: ExtractionCategory[] = [];
  const seen = new Set<string>();
  for (const suggestion of suggestions) {
    const id = suggestion.collectionId?.trim();
    const name = suggestion.name?.trim();
    let match: CollectionOption | undefined;
    if (id) match = byId.get(id) ?? byName.get(normalizeCategoryKey(id));
    if (!match && name) match = byName.get(normalizeCategoryKey(name));
    if (!match) {
      warnings.push(`${label}分类建议「${id ?? name ?? '空'}」未匹配到现有分类，已忽略`);
      continue;
    }
    if (seen.has(match.id)) continue;
    seen.add(match.id);
    out.push({
      collectionId: match.id,
      name: match.name,
      confidence: typeof suggestion.confidence === 'number' ? suggestion.confidence : 0.6,
      ...(suggestion.reason ? { reason: suggestion.reason } : {}),
    });
  }
  return out;
}

function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function dedupeNames(
  values: readonly string[],
  max: number,
  warnings: string[],
  label: string,
  what: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = normalizeTag(raw);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  if (out.length > max) {
    warnings.push(`${label}${what}共 ${out.length} 个，超过上限 ${max}，已保留前 ${max} 个`);
    return out.slice(0, max);
  }
  return out;
}

function capList<T>(items: T[], max: number, warnings: string[], label: string, what: string): T[] {
  if (items.length > max) {
    warnings.push(`${label}${what}共 ${items.length} 条，超过上限 ${max}，已保留前 ${max} 条`);
    return items.slice(0, max);
  }
  return items;
}

function resolveMapOutput(
  output: ExtractionMapOutput,
  batch: readonly ExtractionSourceChunk[],
  markerToChunk: ReadonlyMap<string, string>,
  collections: readonly CollectionOption[],
  label: string,
): { structure: ResolvedStructure; warnings: string[] } {
  const warnings: string[] = [];
  let unknownRefs = 0;
  let noSourceKeyPoints = 0;
  let droppedTerms = 0;
  let droppedKeyData = 0;
  let droppedCards = 0;
  let droppedEntities = 0;
  let droppedRelations = 0;
  let badQuotes = 0;
  let selfRelations = 0;

  const keyPoints: ExtractionKeyPoint[] = [];
  for (const point of output.keyPoints) {
    const sources = resolveChunkSources(point.sources, markerToChunk);
    unknownRefs += sources.unknown;
    if (sources.chunkIds.length === 0) noSourceKeyPoints += 1;
    keyPoints.push({ text: point.text, sourceChunkIds: sources.chunkIds });
  }

  const terms: ExtractionTerm[] = [];
  for (const term of output.terms) {
    const sources = resolveChunkSources(term.sources, markerToChunk);
    unknownRefs += sources.unknown;
    if (sources.chunkIds.length === 0) {
      droppedTerms += 1;
      continue;
    }
    terms.push({ term: term.term, explanation: term.explanation ?? '', sourceChunkIds: sources.chunkIds });
  }

  const keyData: ExtractionKeyData[] = [];
  for (const data of output.keyData) {
    const sources = resolveChunkSources(data.sources, markerToChunk);
    unknownRefs += sources.unknown;
    if (sources.chunkIds.length === 0) {
      droppedKeyData += 1;
      continue;
    }
    keyData.push({
      label: data.label,
      value: data.value,
      ...(data.evidence ? { evidence: data.evidence } : {}),
      sourceChunkIds: sources.chunkIds,
    });
  }

  const cards: ExtractionCard[] = [];
  for (const card of output.cards) {
    const sources = resolveChunkSources(card.sources, markerToChunk);
    unknownRefs += sources.unknown;
    if (sources.chunkIds.length === 0) {
      droppedCards += 1;
      continue;
    }
    let sourceQuote: string | undefined;
    if (card.quote !== undefined && card.quote.trim() !== '') {
      const quote = normalizeWhitespace(card.quote);
      const verified = sources.chunkIds.some((chunkId) => {
        const chunk = batch.find((entry) => entry.chunkId === chunkId);
        return Boolean(chunk) && normalizeWhitespace(chunk?.content ?? '').includes(quote);
      });
      if (verified) sourceQuote = quote;
      else badQuotes += 1;
    }
    cards.push({
      front: card.front,
      back: card.back,
      questionType: card.questionType ?? 'qa',
      sourceChunkIds: sources.chunkIds,
      ...(sourceQuote ? { sourceQuote } : {}),
    });
  }

  const entities: ExtractionEntity[] = [];
  for (const entity of output.entities) {
    const sources = resolveChunkSources(entity.sources, markerToChunk);
    unknownRefs += sources.unknown;
    if (sources.chunkIds.length === 0) {
      droppedEntities += 1;
      continue;
    }
    const aliases: string[] = [];
    for (const alias of entity.aliases ?? []) {
      const value = alias.trim();
      if (value && !aliases.some((existing) => existing.toLowerCase() === value.toLowerCase())) {
        aliases.push(value);
      }
    }
    entities.push({
      name: entity.name,
      entityType: entity.entityType ?? 'concept',
      ...(entity.description ? { description: entity.description } : {}),
      aliases,
      sourceChunkIds: sources.chunkIds,
      ...(entity.confidence !== undefined ? { confidence: entity.confidence } : {}),
    });
  }

  const relations: ExtractionRelation[] = [];
  for (const relation of output.relations) {
    const sources = resolveChunkSources(relation.sources, markerToChunk);
    unknownRefs += sources.unknown;
    if (sources.chunkIds.length === 0) {
      droppedRelations += 1;
      continue;
    }
    if (normalizeKey(relation.source) === normalizeKey(relation.target)) {
      selfRelations += 1;
      continue;
    }
    relations.push({
      source: relation.source,
      target: relation.target,
      relationType: relation.relationType,
      ...(relation.evidence ? { evidence: relation.evidence } : {}),
      sourceChunkIds: sources.chunkIds,
      ...(relation.confidence !== undefined ? { confidence: relation.confidence } : {}),
    });
  }

  if (unknownRefs > 0) {
    warnings.push(`${label}有 ${unknownRefs} 个来源引用无法解析（不在本批片段中），已忽略`);
  }
  if (noSourceKeyPoints > 0) {
    warnings.push(`${label}有 ${noSourceKeyPoints} 条核心观点缺少有效来源引用（sourceChunkIds 为空）`);
  }
  if (droppedTerms > 0) warnings.push(`${label}有 ${droppedTerms} 条术语缺少有效来源引用，已丢弃`);
  if (droppedKeyData > 0) warnings.push(`${label}有 ${droppedKeyData} 条重要数据缺少有效来源引用，已丢弃`);
  if (droppedCards > 0) warnings.push(`${label}有 ${droppedCards} 张知识卡片缺少有效来源引用，已丢弃`);
  if (droppedEntities > 0) warnings.push(`${label}有 ${droppedEntities} 个实体缺少有效来源引用，已丢弃`);
  if (droppedRelations > 0) warnings.push(`${label}有 ${droppedRelations} 条关系缺少有效来源引用，已丢弃`);
  if (badQuotes > 0) warnings.push(`${label}有 ${badQuotes} 张卡片的引文未在所引来源中逐字找到，已移除引文`);
  if (selfRelations > 0) warnings.push(`${label}有 ${selfRelations} 条关系的起点与终点相同，已忽略`);

  return {
    structure: {
      summary: output.summary,
      keyPoints,
      keywords: dedupeNames(output.keywords, 20, warnings, label, '关键词'),
      terms,
      keyData,
      categories: resolveCategories(output.categories, collections, warnings, label),
      tags: dedupeNames(output.tags, 15, warnings, label, '标签'),
      cards,
      entities,
      relations,
    },
    warnings,
  };
}

function mergeKeyPoints(lists: ReadonlyArray<readonly ExtractionKeyPoint[]>): ExtractionKeyPoint[] {
  const map = new Map<string, ExtractionKeyPoint>();
  for (const list of lists) {
    for (const item of list) {
      const key = normalizeKey(item.text);
      const existing = map.get(key);
      if (existing) existing.sourceChunkIds = unionStrings(existing.sourceChunkIds, item.sourceChunkIds);
      else map.set(key, { text: item.text, sourceChunkIds: [...item.sourceChunkIds] });
    }
  }
  return [...map.values()];
}

function mergeTerms(lists: ReadonlyArray<readonly ExtractionTerm[]>): ExtractionTerm[] {
  const map = new Map<string, ExtractionTerm>();
  for (const list of lists) {
    for (const item of list) {
      const key = normalizeKey(item.term);
      const existing = map.get(key);
      if (existing) {
        if (item.explanation.length > existing.explanation.length) existing.explanation = item.explanation;
        existing.sourceChunkIds = unionStrings(existing.sourceChunkIds, item.sourceChunkIds);
      } else {
        map.set(key, { ...item, sourceChunkIds: [...item.sourceChunkIds] });
      }
    }
  }
  return [...map.values()];
}

function mergeKeyData(lists: ReadonlyArray<readonly ExtractionKeyData[]>): ExtractionKeyData[] {
  const map = new Map<string, ExtractionKeyData>();
  for (const list of lists) {
    for (const item of list) {
      const key = `${normalizeKey(item.label)}\u0000${normalizeKey(item.value)}`;
      const existing = map.get(key);
      if (existing) {
        if (!existing.evidence && item.evidence) existing.evidence = item.evidence;
        existing.sourceChunkIds = unionStrings(existing.sourceChunkIds, item.sourceChunkIds);
      } else {
        map.set(key, { ...item, sourceChunkIds: [...item.sourceChunkIds] });
      }
    }
  }
  return [...map.values()];
}

function mergeCards(lists: ReadonlyArray<readonly ExtractionCard[]>): ExtractionCard[] {
  const map = new Map<string, ExtractionCard>();
  for (const list of lists) {
    for (const item of list) {
      const key = normalizeKey(item.front);
      const existing = map.get(key);
      if (existing) {
        existing.sourceChunkIds = unionStrings(existing.sourceChunkIds, item.sourceChunkIds);
        if (!existing.sourceQuote && item.sourceQuote) existing.sourceQuote = item.sourceQuote;
      } else {
        map.set(key, { ...item, sourceChunkIds: [...item.sourceChunkIds] });
      }
    }
  }
  return [...map.values()];
}

function mergeEntities(lists: ReadonlyArray<readonly ExtractionEntity[]>): ExtractionEntity[] {
  const map = new Map<string, ExtractionEntity>();
  for (const list of lists) {
    for (const item of list) {
      const key = `${normalizeKey(item.name)}\u0000${normalizeKey(item.entityType)}`;
      const existing = map.get(key);
      if (existing) {
        existing.sourceChunkIds = unionStrings(existing.sourceChunkIds, item.sourceChunkIds);
        if (!existing.description && item.description) existing.description = item.description;
        for (const alias of item.aliases) {
          if (!existing.aliases.some((value) => value.toLowerCase() === alias.toLowerCase())) {
            existing.aliases.push(alias);
          }
        }
        if (item.confidence !== undefined && (existing.confidence === undefined || item.confidence > existing.confidence)) {
          existing.confidence = item.confidence;
        }
      } else {
        map.set(key, { ...item, aliases: [...item.aliases], sourceChunkIds: [...item.sourceChunkIds] });
      }
    }
  }
  return [...map.values()];
}

function mergeRelations(lists: ReadonlyArray<readonly ExtractionRelation[]>): ExtractionRelation[] {
  const map = new Map<string, ExtractionRelation>();
  for (const list of lists) {
    for (const item of list) {
      const key = `${normalizeKey(item.source)}\u0000${normalizeKey(item.target)}\u0000${normalizeKey(item.relationType)}`;
      const existing = map.get(key);
      if (existing) {
        existing.sourceChunkIds = unionStrings(existing.sourceChunkIds, item.sourceChunkIds);
        if (!existing.evidence && item.evidence) existing.evidence = item.evidence;
        if (item.confidence !== undefined && (existing.confidence === undefined || item.confidence > existing.confidence)) {
          existing.confidence = item.confidence;
        }
      } else {
        map.set(key, { ...item, sourceChunkIds: [...item.sourceChunkIds] });
      }
    }
  }
  return [...map.values()];
}

function mergeCategories(
  lists: ReadonlyArray<readonly ExtractionCategory[]>,
  max: number,
  warnings: string[],
  label: string,
): ExtractionCategory[] {
  const map = new Map<string, ExtractionCategory>();
  for (const list of lists) {
    for (const item of list) {
      const existing = map.get(item.collectionId);
      if (existing) {
        if (item.confidence > existing.confidence) existing.confidence = item.confidence;
        if (!existing.reason && item.reason) existing.reason = item.reason;
      } else {
        map.set(item.collectionId, { ...item });
      }
    }
  }
  return capList([...map.values()], max, warnings, label, '分类');
}

function mergeStructures(
  structures: readonly ResolvedStructure[],
  warnings: string[],
  label: string,
): Omit<ResolvedStructure, 'summary'> {
  return {
    keyPoints: capList(mergeKeyPoints(structures.map((item) => item.keyPoints)), 10, warnings, label, '核心观点'),
    keywords: dedupeNames(structures.flatMap((item) => item.keywords), 20, warnings, label, '关键词'),
    terms: capList(mergeTerms(structures.map((item) => item.terms)), 15, warnings, label, '术语'),
    keyData: capList(mergeKeyData(structures.map((item) => item.keyData)), 15, warnings, label, '重要数据'),
    categories: mergeCategories(structures.map((item) => item.categories), 6, warnings, label),
    tags: dedupeNames(structures.flatMap((item) => item.tags), 15, warnings, label, '标签'),
    cards: capList(mergeCards(structures.map((item) => item.cards)), 8, warnings, label, '知识卡片'),
    entities: capList(mergeEntities(structures.map((item) => item.entities)), 30, warnings, label, '实体'),
    relations: capList(mergeRelations(structures.map((item) => item.relations)), 40, warnings, label, '关系'),
  };
}

function buildBatches(
  chunks: readonly ExtractionSourceChunk[],
  maxChars: number,
  maxChunks: number,
): ExtractionSourceChunk[][] {
  const usable: ExtractionSourceChunk[] = [];
  for (const chunk of chunks ?? []) {
    if (!chunk || typeof chunk.content !== 'string' || !chunk.content.trim()) continue;
    if (typeof chunk.chunkId !== 'string' || !chunk.chunkId) continue;
    usable.push({ ...chunk, content: chunk.content.trim() });
  }
  const batches: ExtractionSourceChunk[][] = [];
  let current: ExtractionSourceChunk[] = [];
  let chars = 0;
  for (const chunk of usable) {
    if (current.length > 0 && (current.length >= maxChunks || chars + chunk.content.length > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(chunk);
    chars += chunk.content.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function clipText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * Structured knowledge extraction (summary, key points, keywords, terms, key
 * data, collection categories, tags, review cards, entities, relations) from
 * text chunks — grounded in the supplied chunks only.
 *
 * - Short documents: one model call. Long documents: map over batches
 *   (default ≤ 6000 chars / 12 chunks each), then a reduce call merges
 *   summaries/keywords/tags/categories; evidence-bearing results are unioned
 *   and de-duplicated. If the reduce call is invalid after its retry, the
 *   summary falls back to concatenated batch summaries (with a warning).
 * - Model output is parsed tolerantly and validated with Zod; one correction
 *   retry follows invalid JSON/schema output. Evidence citations use batch
 *   markers C1..Cn that are mapped back to REAL chunk IDs; markers that are not
 *   in the batch are ignored (warning), and evidence-bearing items with no
 *   valid source are dropped (warning). Card quotes are kept only when the
 *   quote is a whitespace-normalized verbatim substring of a cited chunk.
 *   Categories are mapped to the supplied existing collections (id or name);
 *   unknown categories are ignored with a warning. AI never writes the DB here.
 * - `batches` in the result counts actual model calls (maps + reduce + retries).
 * - Throws AiResponseInvalidError after a map batch still fails validation
 *   (or an AiProviderError for transport failures). Never returns fake data.
 */
export async function extractKnowledge(options: ExtractKnowledgeOptions): Promise<ExtractionResult> {
  const provider = options.provider;
  if (!provider || provider.kind !== 'chat') {
    throw new AiConfigError('extractKnowledge 需要一个对话模型（ChatProvider）。');
  }
  const collections = options.collections ?? [];
  const maxChars = clamp(options.maxCharsPerBatch ?? 6000, 500, 200_000);
  const maxChunks = clamp(options.maxChunksPerBatch ?? 12, 1, 100);
  const batches = buildBatches(options.chunks ?? [], maxChars, maxChunks);
  if (batches.length === 0) {
    throw new AiConfigError('extractKnowledge 至少需要一个非空文本块（chunks 为空）。');
  }

  const warnings: string[] = [];
  let usage: TokenUsage | null = null;
  let calls = 0;
  let model = provider.model;
  const structures: ResolvedStructure[] = [];

  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index] as ExtractionSourceChunk[];
    const label = `第 ${index + 1} 批`;
    const prompt = buildExtractionMapMessages({
      title: options.title ?? null,
      language: options.language ?? null,
      chunks: batch.map((chunk, chunkIndex) => ({
        marker: `C${chunkIndex + 1}`,
        content: chunk.content,
        headingPath: chunk.headingPath ?? null,
        locator: chunk.locator ?? null,
      })),
      collections,
      existingTags: options.existingTags ?? [],
      batchIndex: index,
      batchCount: batches.length,
    });
    const result = await callStructured<ExtractionMapOutput>(
      provider,
      prompt.messages,
      extractionMapSchema,
      `知识抽取（${label}）`,
      options.signal,
    );
    calls += result.calls;
    usage = addUsage(usage, result.usage);
    model = result.model || model;
    const markerToChunk = new Map(batch.map((chunk, chunkIndex) => [`C${chunkIndex + 1}`, chunk.chunkId]));
    const resolved = resolveMapOutput(result.value, batch, markerToChunk, collections, label);
    warnings.push(...resolved.warnings);
    structures.push(resolved.structure);
  }

  const multi = structures.length > 1;
  const merged = mergeStructures(structures, warnings, multi ? '汇总阶段' : '结果');

  let summary: string;
  let keywords = merged.keywords;
  let tags = merged.tags;
  let categories = merged.categories;

  if (!multi) {
    summary = structures[0]?.summary ?? '';
  } else {
    const reducePrompt = buildExtractionReduceMessages({
      title: options.title ?? null,
      language: options.language ?? null,
      partials: structures.map((structure) => ({
        summary: structure.summary,
        keyPoints: structure.keyPoints.map((point) => point.text),
        keywords: structure.keywords,
        tags: structure.tags,
        categories: structure.categories.map((category) => ({
          collectionId: category.collectionId,
          name: category.name,
        })),
      })),
      collections,
      existingTags: options.existingTags ?? [],
    });
    try {
      const reduced = await callStructured<ExtractionReduceOutput>(
        provider,
        reducePrompt.messages,
        extractionReduceSchema,
        '知识抽取汇总',
        options.signal,
      );
      calls += reduced.calls;
      usage = addUsage(usage, reduced.usage);
      model = reduced.model || model;
      summary = reduced.value.summary;
      keywords = dedupeNames([...merged.keywords, ...reduced.value.keywords], 20, warnings, '汇总阶段', '关键词');
      tags = dedupeNames([...merged.tags, ...reduced.value.tags], 15, warnings, '汇总阶段', '标签');
      const reducedCategories = resolveCategories(
        reduced.value.categories,
        collections,
        warnings,
        '汇总阶段',
      );
      categories = mergeCategories([merged.categories, reducedCategories], 6, warnings, '汇总阶段');
    } catch (error) {
      if (!(error instanceof AiResponseInvalidError)) throw error;
      // The two failed reduce attempts still consumed model calls/tokens.
      calls += error.attempts;
      usage = addUsage(usage, error.usage);
      model = error.model || model;
      warnings.push('全文汇总输出未通过校验，摘要改为拼接各批摘要，关键词、标签与分类为各批合并结果。');
      summary = clipText(
        structures
          .map((structure) => structure.summary)
          .filter(Boolean)
          .join(' '),
        4000,
      );
    }
  }

  return {
    summary,
    keyPoints: merged.keyPoints,
    keywords,
    terms: merged.terms,
    keyData: merged.keyData,
    categories,
    tags,
    cards: merged.cards,
    entities: merged.entities,
    relations: merged.relations,
    language: options.language ?? null,
    model,
    provider: provider.provider,
    usage,
    warnings,
    batches: calls,
  };
}
