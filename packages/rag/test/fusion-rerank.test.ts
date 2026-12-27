import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RERANK_WEIGHTS,
  rankedList,
  rerankCandidates,
  rrfFuse,
  type RerankCandidateInput,
} from '../src/index.ts';

describe('rrfFuse (reciprocal rank fusion)', () => {
  it('fuses two ranked lists with k=60 and preserves payloads and ranks', () => {
    const keyword = [
      { id: 'a', score: 0.9, label: 'A' },
      { id: 'b', score: 0.8, label: 'B' },
      { id: 'c', score: 0.7, label: 'C' },
    ];
    const semantic = [
      { id: 'b', score: 0.95, label: 'B' },
      { id: 'a', score: 0.85, label: 'A' },
      { id: 'd', score: 0.6, label: 'D' },
    ];
    const fused = rrfFuse([
      { name: 'keyword', items: keyword },
      { name: 'semantic', items: semantic },
    ]);
    // a = 1/61 + 1/62, b = 1/62 + 1/61, c = 1/63, d = 1/63 (tie -> first seen c before d)
    expect(fused.map((entry) => entry.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(fused[0]?.rrfScore).toBeCloseTo(1 / 61 + 1 / 62, 10);
    expect(fused[0]?.item.label).toBe('A');
    expect(fused[0]?.ranks).toEqual([
      { listIndex: 0, name: 'keyword', rank: 1, score: 0.9 },
      { listIndex: 1, name: 'semantic', rank: 2, score: 0.85 },
    ]);
    expect(fused[2]?.item.id).toBe('c');
    expect(fused[2]?.ranks).toEqual([{ listIndex: 0, name: 'keyword', rank: 3, score: 0.7 }]);
    expect(fused[3]?.item.id).toBe('d');
    expect(fused[3]?.ranks).toEqual([{ listIndex: 1, name: 'semantic', rank: 3, score: 0.6 }]);
    expect(fused[3]?.rrfScore).toBeCloseTo(1 / 63, 10);
  });

  it('honours per-list weights and custom k', () => {
    const weighted = rrfFuse(
      [
        { name: 'lexical', weight: 2, items: [{ id: 'a' }, { id: 'b' }] },
        { name: 'semantic', weight: 1, items: [{ id: 'b' }, { id: 'c' }] },
      ],
      { k: 10 },
    );
    // a = 2/11, b = 2/12 + 1/11, c = 1/12
    expect(weighted.map((entry) => entry.id)).toEqual(['b', 'a', 'c']);
    expect(weighted[1]?.rrfScore).toBeCloseTo(2 / 11, 10);
    expect(weighted[0]?.rrfScore).toBeCloseTo(2 / 12 + 1 / 11, 10);
    expect(weighted[2]?.rrfScore).toBeCloseTo(1 / 12, 10);
  });

  it('dedupes ids within a list (first occurrence wins) and supports a limit', () => {
    const fused = rrfFuse([
      { name: 'a', items: [{ id: 'x', score: 1 }, { id: 'x', score: 2 }, { id: 'y' }] },
      { name: 'b', items: [{ id: 'y' }, { id: 'z' }] },
    ]);
    // y wins (1/62 + 1/61); x (1/61) is second; z is third. x's duplicate in list a is ignored.
    expect(fused.map((entry) => entry.id)).toEqual(['y', 'x', 'z']);
    const x = fused.find((entry) => entry.id === 'x');
    expect(x?.ranks).toHaveLength(1);
    expect(x?.ranks[0]?.rank).toBe(1);
    expect(x?.item.score).toBe(1);
    expect(rrfFuse([{ items: [{ id: 'x' }, { id: 'y' }] }], { limit: 1 }).map((entry) => entry.id)).toEqual(['x']);
  });

  it('keeps first-seen order for equal scores and ignores invalid entries', () => {
    const fused = rrfFuse([
      { name: 'a', items: [{ id: 'x' }, { id: 'y' }] },
      { name: 'b', items: [{ id: 'y' }, { id: 'x' }] },
    ]);
    expect(fused.map((entry) => entry.id)).toEqual(['x', 'y']);
    const withJunk = rrfFuse([
      { name: 'a', items: [{ id: '' }, { id: 'ok' }, null as unknown as { id: string }] },
    ]);
    expect(withJunk.map((entry) => entry.id)).toEqual(['ok']);
    expect(rrfFuse([])).toEqual([]);
  });

  it('rankedList helper builds fusion lists with optional weights', () => {
    const plain = rankedList('x', [{ id: 'a' }]);
    expect(plain).toEqual({ name: 'x', items: [{ id: 'a' }] });
    const weighted = rankedList('x', [{ id: 'a' }], 0.5);
    expect(weighted).toEqual({ name: 'x', items: [{ id: 'a' }], weight: 0.5 });
  });
});

describe('rerankCandidates (transparent heuristic rerank)', () => {
  const NOW = '2026-12-27T00:00:00Z';
  const baseCandidates: RerankCandidateInput[] = [
    {
      id: 'a',
      title: '资产配置指南',
      headingPath: '投资 > 资产配置',
      content: '资产配置需要关注风险与收益的平衡。',
      rrfScore: 0.9,
      updatedAt: '2026-12-01T00:00:00Z',
      documentId: 'doc-1',
    },
    {
      id: 'b',
      title: '午餐菜单',
      content: '今天中午吃面条，天气不错。',
      rrfScore: 0.3,
      updatedAt: '2025-01-01T00:00:00Z',
      documentId: 'doc-2',
    },
    {
      id: 'c',
      title: '风险管理',
      content: '风险管理包括资产配置与止损。',
      rrfScore: 0.7,
      updatedAt: '2026-06-01T00:00:00Z',
      documentId: 'doc-1',
    },
  ];

  it('ranks on-topic results first and explains every signal', () => {
    const results = rerankCandidates(baseCandidates, { query: '资产配置 风险', now: NOW });
    expect(results.map((result) => result.id)).toEqual(['a', 'c', 'b']);
    expect(results[0]?.normalizedScore).toBe(1);
    expect(results[0]?.score).toBeGreaterThan(results[1]?.score ?? 0);
    expect(results[1]?.score).toBeGreaterThan(results[2]?.score ?? 0);
    expect(results[1]?.normalizedScore).toBeCloseTo((results[1]?.score ?? 0) / (results[0]?.score ?? 1), 6);

    const top = results[0];
    expect(top?.reasons.map((reason) => reason.name)).toEqual([
      'prior',
      'exactPhrase',
      'termCoverage',
      'titleMatch',
      'headingMatch',
      'freshness',
      'length',
    ]);
    for (const reason of top?.reasons ?? []) {
      expect(reason.weight).toBe(DEFAULT_RERANK_WEIGHTS[reason.name]);
      expect(reason.raw).toBeGreaterThanOrEqual(0);
      expect(reason.raw).toBeLessThanOrEqual(1);
      expect(reason.delta).toBeCloseTo(reason.raw * reason.weight, 5);
    }
    const signal = (name: string) => top?.reasons.find((reason) => reason.name === name);
    expect(signal('prior')?.raw).toBe(1);
    expect(signal('exactPhrase')?.raw).toBe(0);
    expect(signal('termCoverage')?.raw).toBeCloseTo(0.925, 3);
    expect(signal('titleMatch')?.raw).toBe(0.75);
    expect(signal('headingMatch')?.raw).toBe(0.75);
    expect(signal('freshness')?.raw).toBeGreaterThan(0.9);
    for (const reason of results[0]?.reasons ?? []) {
      expect(reason.delta).toBeLessThanOrEqual(reason.weight);
    }
    // Sum of deltas approximates the weighted score (rounded to 6 decimals).
    const sum = (results[0]?.reasons ?? []).reduce((total, reason) => total + reason.delta, 0);
    expect(results[0]?.score).toBeCloseTo(sum, 4);
  });

  it('rewards an exact query phrase and title/heading matches', () => {
    const phraseResults = rerankCandidates(
      [
        { id: 'hit', content: '建议采用 ETF 定投 策略，长期持有。', rrfScore: 0.5 },
        { id: 'miss', content: 'ETF 与定投是两种不同的说法。', rrfScore: 0.5 },
      ],
      {
        query: 'ETF 定投',
        now: NOW,
        weights: {
          prior: 0,
          exactPhrase: 1,
          termCoverage: 0,
          titleMatch: 0,
          headingMatch: 0,
          freshness: 0,
          length: 0,
        },
      },
    );
    expect(phraseResults.map((result) => result.id)).toEqual(['hit', 'miss']);
    expect(phraseResults[0]?.reasons.find((reason) => reason.name === 'exactPhrase')?.raw).toBe(1);
    expect(phraseResults[1]?.reasons.find((reason) => reason.name === 'exactPhrase')?.raw).toBe(0);
  });

  it('prioritizes fresher chunks when freshness is the only signal', () => {
    const results = rerankCandidates(
      [
        { id: 'old', content: '同样内容', updatedAt: '2025-01-01T00:00:00Z', documentId: 'd1' },
        { id: 'new', content: '同样内容', updatedAt: '2026-12-20T00:00:00Z', documentId: 'd2' },
      ],
      {
        query: '内容',
        now: NOW,
        dedupe: false,
        weights: {
          prior: 0,
          exactPhrase: 0,
          termCoverage: 0,
          titleMatch: 0,
          headingMatch: 0,
          freshness: 1,
          length: 0,
        },
      },
    );
    expect(results.map((result) => result.id)).toEqual(['new', 'old']);
    expect(results[0]?.reasons.find((reason) => reason.name === 'freshness')?.raw).toBeGreaterThan(0.9);
    expect(results[1]?.reasons.find((reason) => reason.name === 'freshness')?.raw).toBeLessThan(0.2);
  });

  it('uses the prior score when the query is empty', () => {
    const results = rerankCandidates(
      [
        { id: 'low', content: '相同内容', rrfScore: 0.2, documentId: 'd1' },
        { id: 'high', content: '相同内容', rrfScore: 0.8, documentId: 'd2' },
      ],
      { query: '', now: NOW, dedupe: false },
    );
    expect(results.map((result) => result.id)).toEqual(['high', 'low']);
    expect(results[0]?.reasons.find((reason) => reason.name === 'prior')?.raw).toBe(1);
    expect(results[1]?.reasons.find((reason) => reason.name === 'prior')?.raw).toBe(0);
  });

  it('drops near-duplicate chunks from the same document but keeps other documents', () => {
    const content = '资产配置需要分散风险，股票与债券按 60/40 配置。';
    const results = rerankCandidates(
      [
        { id: 'same-best', content, rrfScore: 0.9, documentId: 'doc-1' },
        { id: 'same-dup', content, rrfScore: 0.8, documentId: 'doc-1' },
        { id: 'other-doc', content, rrfScore: 0.7, documentId: 'doc-2' },
        { id: 'near-dup', content: '资产配置需要分散风险，股票与债券按 60/40 配置！', rrfScore: 0.6, documentId: 'doc-1' },
      ],
      { query: '资产配置 风险', now: NOW },
    );
    expect(results.map((result) => result.id)).toEqual(['same-best', 'other-doc']);
    const noDedupe = rerankCandidates(
      [
        { id: 'same-best', content, rrfScore: 0.9, documentId: 'doc-1' },
        { id: 'same-dup', content, rrfScore: 0.8, documentId: 'doc-1' },
      ],
      { query: '资产配置', now: NOW, dedupe: false },
    );
    expect(noDedupe.map((result) => result.id)).toEqual(['same-best', 'same-dup']);
  });

  it('supports limit and handles empty candidates', () => {
    const results = rerankCandidates(baseCandidates, { query: '风险', now: NOW, limit: 2 });
    expect(results).toHaveLength(2);
    expect(results.map((result) => result.id)).toEqual(['a', 'c']);
    expect(rerankCandidates([], { query: 'x' })).toEqual([]);
  });

  it('penalizes very short chunks via the length signal', () => {
    const long = '资产配置需要关注风险与收益的平衡，并根据市场变化定期再平衡。'.repeat(4);
    const results = rerankCandidates(
      [
        { id: 'short', content: '资产配置', documentId: 'd1' },
        { id: 'long', content: long, documentId: 'd2' },
      ],
      {
        query: '资产配置',
        now: NOW,
        weights: {
          prior: 0,
          exactPhrase: 0,
          termCoverage: 0,
          titleMatch: 0,
          headingMatch: 0,
          freshness: 0,
          length: 1,
        },
      },
    );
    expect(results.map((result) => result.id)).toEqual(['long', 'short']);
    expect(results[1]?.reasons.find((reason) => reason.name === 'length')?.raw).toBeCloseTo(4 / 120, 4);
  });
});
