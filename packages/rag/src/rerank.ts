import {
  countOccurrences,
  extractQueryTerms,
  jaccardSimilarity,
  normalizeWhitespace,
  termSet,
} from './text.ts';
import type {
  RerankCandidateInput,
  RerankOptions,
  RerankResult,
  RerankSignal,
  RerankSignalName,
  RerankWeights,
} from './types.ts';

/**
 * Default signal weights (sum = 1). Override per call via `options.weights`.
 * The reranker is a transparent, explainable heuristic — no external model.
 */
export const DEFAULT_RERANK_WEIGHTS: RerankWeights = {
  prior: 0.35,
  exactPhrase: 0.2,
  termCoverage: 0.2,
  titleMatch: 0.1,
  headingMatch: 0.1,
  freshness: 0.03,
  length: 0.02,
};

const SIGNAL_ORDER: RerankSignalName[] = [
  'prior',
  'exactPhrase',
  'termCoverage',
  'titleMatch',
  'headingMatch',
  'freshness',
  'length',
];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round(value: number, digits = 6): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

type Scored<T extends RerankCandidateInput> = {
  candidate: T;
  terms: Set<string>;
  score: number;
  reasons: RerankSignal[];
  index: number;
};

/**
 * Transparent heuristic rerank of retrieved candidates.
 *
 * Signals (each normalized 0..1, then weighted and summed):
 * - prior: min-max normalized retrieval score (`rrfScore` ?? `score`);
 * - exactPhrase: the whole normalized query appears verbatim;
 * - termCoverage: fraction of query terms present, plus a small occurrence-density term;
 * - titleMatch / headingMatch: fraction of query terms in the title / heading path;
 * - freshness: exponential decay by `updatedAt` (neutral 0.5 when absent);
 * - length: favors 120..1600 character chunks.
 *
 * Every result carries a `reasons` breakdown (raw, weight, delta) so the score
 * can be explained and tuned. `normalizedScore` divides by the best score.
 * Near-duplicate chunks from the same document are dropped (dedupe=true).
 */
export function rerankCandidates<T extends RerankCandidateInput>(
  candidates: readonly T[],
  options: RerankOptions,
): Array<RerankResult<T>> {
  const query = options.query ?? '';
  const terms = extractQueryTerms(query);
  const normalizedQuery = normalizeWhitespace(query).toLowerCase();
  const weights: RerankWeights = { ...DEFAULT_RERANK_WEIGHTS, ...(options.weights ?? {}) };
  const nowMs = options.now ? new Date(options.now).getTime() : Date.now();
  const halfLifeDays =
    typeof options.freshnessHalfLifeDays === 'number' && options.freshnessHalfLifeDays > 0
      ? options.freshnessHalfLifeDays
      : 180;
  const dedupe = options.dedupe !== false;
  const threshold =
    typeof options.dedupeThreshold === 'number' && options.dedupeThreshold > 0 && options.dedupeThreshold <= 1
      ? options.dedupeThreshold
      : 0.9;

  const priorValues = candidates.map((candidate) => {
    const value = candidate.rrfScore ?? candidate.score;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  });
  const numericPriors = priorValues.filter((value): value is number => value !== null);
  const minPrior = numericPriors.length > 0 ? Math.min(...numericPriors) : 0;
  const maxPrior = numericPriors.length > 0 ? Math.max(...numericPriors) : 0;

  const scored: Array<Scored<T>> = candidates.map((candidate, index) => {
    const content = typeof candidate.content === 'string' ? candidate.content : '';
    const lowerContent = content.toLowerCase();
    const normalizedContent = normalizeWhitespace(lowerContent);
    const title = (candidate.title ?? '').toLowerCase();
    const heading = (candidate.headingPath ?? '').toLowerCase();
    const reasons: RerankSignal[] = [];
    const push = (name: RerankSignalName, rawValue: number, note?: string): void => {
      const raw = round(clamp01(rawValue));
      const weight = weights[name] ?? 0;
      reasons.push({
        name,
        raw,
        weight,
        delta: round(raw * weight),
        ...(note ? { note } : {}),
      });
    };

    // prior
    const priorValue = priorValues[index] ?? null;
    let priorRaw = 0;
    let priorNote = '无先验分数';
    if (priorValue !== null) {
      if (maxPrior > minPrior) {
        priorRaw = (priorValue - minPrior) / (maxPrior - minPrior);
        priorNote = '检索先验分数归一化';
      } else {
        priorRaw = maxPrior > 0 ? 1 : 0;
        priorNote = '先验分数相同';
      }
    }
    push('prior', priorRaw, priorNote);

    // exact phrase
    const phraseHit = normalizedQuery.length >= 2 && normalizedContent.includes(normalizedQuery);
    push('exactPhrase', phraseHit ? 1 : 0, phraseHit ? '问题原文命中' : undefined);

    // term coverage
    let matched = 0;
    let occurrences = 0;
    for (const term of terms) {
      const count = countOccurrences(lowerContent, term);
      if (count > 0) {
        matched += 1;
        occurrences += count;
      }
    }
    const coverage = terms.length > 0 ? matched / terms.length : 0;
    const density = terms.length > 0 ? Math.min(1, occurrences / (terms.length * 2)) : 0;
    push(
      'termCoverage',
      terms.length > 0 ? 0.85 * coverage + 0.15 * density : 0,
      terms.length > 0 ? `${matched}/${terms.length} 个检索词命中` : '无检索词',
    );

    // title / heading
    const titleMatched = terms.length > 0 ? terms.filter((term) => title.includes(term)).length : 0;
    push(
      'titleMatch',
      terms.length > 0 ? titleMatched / terms.length : 0,
      title ? `${titleMatched}/${terms.length} 个检索词命中标题` : '无标题',
    );
    const headingMatched = terms.length > 0 ? terms.filter((term) => heading.includes(term)).length : 0;
    push(
      'headingMatch',
      terms.length > 0 ? headingMatched / terms.length : 0,
      heading ? `${headingMatched}/${terms.length} 个检索词命中标题路径` : '无标题路径',
    );

    // freshness
    let freshnessRaw = 0.5;
    let freshnessNote = '无更新时间';
    if (candidate.updatedAt) {
      const timestamp = new Date(candidate.updatedAt).getTime();
      if (Number.isFinite(timestamp)) {
        const ageDays = Math.max(0, (nowMs - timestamp) / 86_400_000);
        freshnessRaw = Math.pow(0.5, ageDays / halfLifeDays);
        freshnessNote = `距今约 ${Math.round(ageDays)} 天`;
      } else {
        freshnessNote = '更新时间无效';
      }
    }
    push('freshness', freshnessRaw, freshnessNote);

    // length
    const contentLength = content.length;
    let lengthRaw = 1;
    let lengthNote = '长度适中';
    if (contentLength === 0) {
      lengthRaw = 0;
      lengthNote = '空内容';
    } else if (contentLength < 120) {
      lengthRaw = contentLength / 120;
      lengthNote = '片段偏短';
    } else if (contentLength > 1600) {
      lengthRaw = 1600 / contentLength;
      lengthNote = '片段偏长';
    }
    push('length', lengthRaw, lengthNote);

    const score = clamp01(reasons.reduce((sum, reason) => sum + reason.delta, 0));
    return { candidate, terms: termSet(content.toLowerCase()), score: round(score), reasons, index };
  });

  // Stable sort by descending score; ties keep input order.
  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  // Deduplicate exact/near-duplicate content within the same document (or when
  // documentId is unavailable on either side), keeping the higher-scored one.
  let kept: Array<Scored<T>> = scored;
  if (dedupe) {
    kept = [];
    for (const entry of scored) {
      let duplicate = false;
      const entryKey = normalizeWhitespace(entry.candidate.content ?? '').toLowerCase();
      for (const existing of kept) {
        const sameDocument =
          !existing.candidate.documentId ||
          !entry.candidate.documentId ||
          existing.candidate.documentId === entry.candidate.documentId;
        if (!sameDocument) continue;
        const existingKey = normalizeWhitespace(existing.candidate.content ?? '').toLowerCase();
        if (existingKey === entryKey) {
          duplicate = true;
          break;
        }
        if (jaccardSimilarity(existing.terms, entry.terms) >= threshold) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) kept.push(entry);
    }
  }

  const limited =
    typeof options.limit === 'number' && options.limit >= 0
      ? kept.slice(0, Math.floor(options.limit))
      : kept;
  const topScore = limited[0]?.score ?? 0;

  return limited.map((entry) => ({
    item: entry.candidate,
    id: entry.candidate.id,
    score: entry.score,
    normalizedScore: topScore > 0 ? round(entry.score / topScore) : 0,
    reasons: SIGNAL_ORDER.map((name) => entry.reasons.find((reason) => reason.name === name)).filter(
      (reason): reason is RerankSignal => Boolean(reason),
    ),
  }));
}
