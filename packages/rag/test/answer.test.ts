import { describe, expect, it } from 'vitest';
import {
  cleanAnswerText,
  deriveExcerpt,
  normalizeRagSources,
  normalizeWhitespace,
  renderRagAnswerMarkdown,
  validateRagAnswer,
  type RagSource,
} from '../src/index.ts';

const s1: RagSource = {
  marker: 'S1',
  chunkId: 'c1',
  documentId: 'd1',
  documentTitle: '资产配置指南',
  content: '资产配置需要分散风险。\n建议股票与债券按 60/40 配置。',
  locator: { page: 2 },
  headingPath: '第二章 > 资产配置',
};
const s2: RagSource = {
  marker: 'S2',
  chunkId: 'c2',
  documentId: 'd2',
  documentTitle: '风险提示',
  content: '市场波动可能影响收益，请关注风险。',
  locator: { page: 5 },
  headingPath: null,
};
const sources = [s1, s2];
const QUOTE_1 = '建议股票与债券按 60/40 配置。';
const QUOTE_2 = '市场波动可能影响收益，请关注风险。';

describe('validateRagAnswer — valid answers and citation building', () => {
  it('validates facts/inferences, verifies quotes and builds chunk-backed citations', () => {
    const result = validateRagAnswer(
      {
        facts: [{ text: '资料建议股票与债券按 60/40 配置。', sources: ['S1'], quote: QUOTE_1 }],
        inferences: [
          { text: '该配置可能降低组合波动。', sources: ['S1', 'S2'], quote: QUOTE_2 },
        ],
        insufficient: false,
      },
      sources,
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.answer).toEqual({
      facts: [{ text: '资料建议股票与债券按 60/40 配置。', sources: ['S1'], quote: QUOTE_1 }],
      // S1 is dropped from the inference: the quote only exists in S2.
      inferences: [{ text: '该配置可能降低组合波动。', sources: ['S2'], quote: QUOTE_2 }],
      insufficient: false,
    });
    expect(result.warnings.join('')).toContain('S1');
    expect(result.citations).toHaveLength(2);
    expect(result.citations?.[0]).toMatchObject({
      marker: 'S1',
      chunkId: 'c1',
      documentId: 'd1',
      documentTitle: '资产配置指南',
      quote: QUOTE_1,
      locator: { page: 2 },
      headingPath: '第二章 > 资产配置',
      quoteDerived: false,
    });
    expect(result.citations?.[1]).toMatchObject({
      marker: 'S2',
      chunkId: 'c2',
      documentId: 'd2',
      quote: QUOTE_2,
      locator: { page: 5 },
      headingPath: null,
      quoteDerived: false,
    });

    const markdown = renderRagAnswerMarkdown(result.answer!);
    expect(markdown).toContain('### 基于资料的事实');
    expect(markdown).toContain('- 资料建议股票与债券按 60/40 配置。 [S1]');
    expect(markdown).toContain('### 推论（基于资料的推断，非原文直接陈述）');
    expect(markdown).toContain('- 该配置可能降低组合波动。 [S2]');
    expect(markdown).not.toContain('[S1][S2]');
  });

  it('accepts whitespace-normalized quotes and strips wrapping quotes from the model', () => {
    const spaced = validateRagAnswer(
      {
        facts: [
          {
            text: '配置建议。',
            sources: ['S1'],
            quote: '建议股票与债券按\n60/40   配置。',
          },
        ],
        inferences: [],
        insufficient: false,
      },
      sources,
    );
    expect(spaced.ok).toBe(true);
    expect(spaced.citations?.[0]?.quote).toBe(QUOTE_1);

    const wrapped = validateRagAnswer(
      {
        facts: [{ text: '配置建议。', sources: ['S1'], quote: `「${QUOTE_1}」` }],
        inferences: [],
        insufficient: false,
      },
      sources,
    );
    expect(wrapped.ok).toBe(true);
    expect(wrapped.citations?.[0]?.quote).toBe(QUOTE_1);
  });

  it('supports multi-source facts when the quote exists in every cited source', () => {
    const shared = '共同结论：分散配置可以降低组合波动。';
    const multi: RagSource[] = [
      { ...s1, marker: 'S1', chunkId: 'm1', content: `${shared}另外的内容。` },
      { ...s2, marker: 'S2', chunkId: 'm2', content: `前言。${shared}` },
    ];
    const result = validateRagAnswer(
      {
        facts: [{ text: '分散配置可以降低组合波动。', sources: ['S1', 'S2'], quote: shared }],
        inferences: [],
        insufficient: false,
      },
      multi,
    );
    expect(result.ok).toBe(true);
    expect(result.answer?.facts[0]?.sources).toEqual(['S1', 'S2']);
    expect(result.citations?.map((citation) => citation.marker)).toEqual(['S1', 'S2']);
    expect(renderRagAnswerMarkdown(result.answer!)).toContain('[S1][S2]');
  });

  it('derives chunk-backed citations for inferences without a model quote', () => {
    const result = validateRagAnswer(
      {
        facts: [],
        inferences: [
          { text: '股票与债券按 60/40 配置的做法可能降低组合波动。', sources: ['S1'] },
        ],
        insufficient: false,
      },
      sources,
    );
    expect(result.ok).toBe(true);
    expect(result.answer?.inferences[0]).toEqual({
      text: '股票与债券按 60/40 配置的做法可能降低组合波动。',
      sources: ['S1'],
    });
    expect(result.answer?.inferences[0]?.quote).toBeUndefined();
    expect(result.citations).toHaveLength(1);
    const citation = result.citations?.[0];
    expect(citation?.quoteDerived).toBe(true);
    expect(citation?.marker).toBe('S1');
    expect(normalizeWhitespace(s1.content)).toContain(citation?.quote ?? '');
    expect(renderRagAnswerMarkdown(result.answer!)).toContain('[S1]');
  });

  it('allows facts without quotes only when requireQuote=false and derives citations', () => {
    const strict = validateRagAnswer(
      {
        facts: [{ text: '资料建议股票与债券按 60/40 配置。', sources: ['S1'] }],
        inferences: [],
        insufficient: false,
      },
      sources,
    );
    expect(strict.ok).toBe(false);
    expect(strict.errors.join('')).toContain('缺少可核验的原文引文');
    expect(strict.citations).toBeUndefined();

    const lenient = validateRagAnswer(
      {
        facts: [{ text: '资料建议股票与债券按 60/40 配置。', sources: ['S1'] }],
        inferences: [],
        insufficient: false,
      },
      sources,
      { requireQuote: false },
    );
    expect(lenient.ok).toBe(true);
    expect(lenient.answer?.facts[0]?.sources).toEqual(['S1']);
    expect(lenient.answer?.facts[0]?.quote).toBeUndefined();
    expect(lenient.citations?.[0]?.quoteDerived).toBe(true);
    expect(normalizeWhitespace(s1.content)).toContain(lenient.citations?.[0]?.quote ?? '');
  });

  it('accepts sources without markers and assigns S1..Sn', () => {
    const result = validateRagAnswer(
      {
        facts: [{ text: '配置建议。', sources: ['S1'], quote: QUOTE_1 }],
        inferences: [],
        insufficient: false,
      },
      [
        { chunkId: 'c1', documentId: 'd1', documentTitle: '资产配置指南', content: s1.content },
        { chunkId: 'c2', documentId: 'd2', content: s2.content },
      ],
    );
    expect(result.ok).toBe(true);
    expect(result.citations?.[0]).toMatchObject({ marker: 'S1', chunkId: 'c1' });
  });

  it('deduplicates identical citation marker+quote pairs', () => {
    const result = validateRagAnswer(
      {
        facts: [
          { text: '事实一。', sources: ['S1'], quote: QUOTE_1 },
          { text: '事实二。', sources: ['S1'], quote: QUOTE_1 },
        ],
        inferences: [],
        insufficient: false,
      },
      sources,
    );
    expect(result.ok).toBe(true);
    expect(result.citations).toHaveLength(1);
    expect(result.answer?.facts).toHaveLength(2);

    const twoQuotes = validateRagAnswer(
      {
        facts: [
          { text: '事实一。', sources: ['S1'], quote: QUOTE_1 },
          { text: '事实二。', sources: ['S1'], quote: '资产配置需要分散风险。' },
        ],
        inferences: [],
        insufficient: false,
      },
      sources,
    );
    expect(twoQuotes.citations).toHaveLength(2);
  });
});

describe('validateRagAnswer — rejection of fabricated or malformed answers', () => {
  const expectError = (raw: unknown, pattern: RegExp, options = {}): void => {
    const result = validateRagAnswer(raw, sources, options);
    expect(result.ok).toBe(false);
    expect(result.citations).toBeUndefined();
    expect(result.errors.join('\n')).toMatch(pattern);
  };

  it('rejects unknown source markers', () => {
    expectError(
      {
        facts: [{ text: '事实。', sources: ['S99'], quote: QUOTE_1 }],
        inferences: [],
        insufficient: false,
      },
      /不存在的来源.*S99/,
    );
    expectError(
      {
        facts: [{ text: '事实。', sources: ['S1', 'S7'], quote: QUOTE_1 }],
        inferences: [],
        insufficient: false,
      },
      /不存在的来源.*S7/,
    );
  });

  it('rejects quotes that are not verbatim substrings of the cited sources', () => {
    expectError(
      {
        facts: [{ text: '事实。', sources: ['S1'], quote: '资料建议全部买入股票。' }],
        inferences: [],
        insufficient: false,
      },
      /quote 未在所引来源/,
    );
    // A real quote from S2 does not satisfy a fact that only cites S1.
    expectError(
      {
        facts: [{ text: '事实。', sources: ['S1'], quote: QUOTE_2 }],
        inferences: [],
        insufficient: false,
      },
      /quote 未在所引来源/,
    );
  });

  it('rejects empty source lists, unparseable markers and empty text', () => {
    expectError(
      { facts: [{ text: '事实。', sources: [], quote: QUOTE_1 }], inferences: [], insufficient: false },
      /没有提供任何来源/,
    );
    expectError(
      { facts: [{ text: '事实。', sources: ['不是编号'], quote: QUOTE_1 }], inferences: [], insufficient: false },
      /来源标记无法识别/,
    );
    expectError(
      { facts: [{ text: '[S1]', sources: ['S1'], quote: QUOTE_1 }], inferences: [], insufficient: false },
      /text 为空/,
    );
  });

  it('rejects a non-insufficient answer with no facts and no inferences', () => {
    expectError({ facts: [], inferences: [], insufficient: false }, /insufficient=true/);
    const lenient = validateRagAnswer(
      { facts: [], inferences: [], insufficient: false },
      sources,
      { requireContent: false },
    );
    expect(lenient.ok).toBe(true);
    expect(lenient.answer).toEqual({ facts: [], inferences: [], insufficient: false });
    expect(lenient.citations).toEqual([]);
  });

  it('rejects structurally invalid JSON shapes', () => {
    expectError({ facts: 'not-an-array', insufficient: false }, /facts/);
    expectError({ facts: [] }, /insufficient/);
    expectError(null, /root|Expected|Invalid/);
    expectError(
      { facts: [{ text: '事实。', sources: ['S1'], quote: 123 }], inferences: [], insufficient: false },
      /quote|string/,
    );
  });

  it('requires inference quotes only when requireQuoteForInferences=true', () => {
    const raw = {
      facts: [],
      inferences: [{ text: '推论内容。', sources: ['S1'] }],
      insufficient: false,
    };
    expect(validateRagAnswer(raw, sources).ok).toBe(true);
    expectError(raw, /缺少可核验的原文引文/, { requireQuoteForInferences: true });
  });

  it('rejects citations of empty-content sources', () => {
    const emptySources: RagSource[] = [{ ...s1, content: '   ' }];
    const withoutQuote = validateRagAnswer(
      {
        facts: [],
        inferences: [{ text: '推论。', sources: ['S1'] }],
        insufficient: false,
      },
      emptySources,
    );
    expect(withoutQuote.ok).toBe(false);
    expect(withoutQuote.errors.join('')).toContain('内容为空');
  });

  it('rejects an empty source map entirely', () => {
    const result = validateRagAnswer(
      { facts: [], inferences: [], insufficient: true },
      [],
    );
    expect(result.ok).toBe(false);
    expect(result.errors.join('')).toContain('未提供任何来源');
  });

  it('does not treat markers inside the model prose as citations', () => {
    const result = validateRagAnswer(
      {
        facts: [{ text: '配置建议见 [S99]，另见 [S1]。', sources: ['S1'], quote: QUOTE_1 }],
        inferences: [],
        insufficient: false,
      },
      sources,
    );
    expect(result.ok).toBe(true);
    expect(result.answer?.facts[0]?.text).toBe('配置建议见，另见。');
    expect(result.citations?.map((citation) => citation.marker)).toEqual(['S1']);
    expect(renderRagAnswerMarkdown(result.answer!)).not.toContain('S99');
  });
});

describe('insufficient answers and markdown rendering', () => {
  it('accepts insufficient=true with empty facts/inferences and no citations', () => {
    const result = validateRagAnswer(
      {
        facts: [],
        inferences: [],
        insufficient: true,
        note: '缺少关于 X 的资料',
      },
      sources,
    );
    expect(result.ok).toBe(true);
    expect(result.answer).toEqual({
      facts: [],
      inferences: [],
      insufficient: true,
      note: '缺少关于 X 的资料',
    });
    expect(result.citations).toEqual([]);
    const markdown = renderRagAnswerMarkdown(result.answer!);
    expect(markdown).toContain('资料不足');
    expect(markdown).toContain('缺少关于 X 的资料');
  });

  it('renders an insufficient note without a note and supports note on sufficient answers', () => {
    const insufficient = validateRagAnswer(
      { facts: [], inferences: [], insufficient: true },
      sources,
    );
    expect(renderRagAnswerMarkdown(insufficient.answer!)).toContain('现有资料不足以回答该问题');

    const withNote = validateRagAnswer(
      {
        facts: [{ text: '配置建议。', sources: ['S1'], quote: QUOTE_1 }],
        inferences: [],
        insufficient: false,
        note: '仅依据两篇资料',
      },
      sources,
    );
    const markdown = renderRagAnswerMarkdown(withNote.answer!);
    expect(markdown).toContain('> 说明：仅依据两篇资料');
    expect(renderRagAnswerMarkdown(withNote.answer!, { includeNote: false })).not.toContain('仅依据两篇资料');
    expect(markdown).not.toContain('资料不足');
  });

  it('renders both facts and inferences with validated markers only', () => {
    const result = validateRagAnswer(
      {
        facts: [{ text: '事实一。', sources: ['S1'], quote: QUOTE_1 }],
        inferences: [{ text: '推论一。', sources: ['S2'], quote: QUOTE_2 }],
        insufficient: false,
      },
      sources,
    );
    const markdown = renderRagAnswerMarkdown(result.answer!);
    const lines = markdown.split('\n');
    expect(lines).toEqual([
      '### 基于资料的事实',
      '',
      '- 事实一。 [S1]',
      '',
      '### 推论（基于资料的推断，非原文直接陈述）',
      '',
      '- 推论一。 [S2]',
    ]);
  });
});

describe('answer utilities', () => {
  it('cleanAnswerText strips bracketed source markers and collapses spaces', () => {
    expect(cleanAnswerText('配置建议见 [S1] 与 [S2]，见【S3】。')).toBe('配置建议见 与，见。');
    expect(cleanAnswerText('[S9]')).toBe('');
    expect(cleanAnswerText('普通文本')).toBe('普通文本');
  });

  it('normalizeRagSources assigns markers and defaults', () => {
    const normalized = normalizeRagSources([
      { chunkId: 'a', documentId: 'd', content: 'x' },
      { marker: 's7', chunkId: 'b', documentId: 'd', content: 'y', documentTitle: 'T' },
    ]);
    expect(normalized[0]).toEqual({
      marker: 'S1',
      chunkId: 'a',
      documentId: 'd',
      documentTitle: '',
      content: 'x',
      locator: null,
      headingPath: null,
    });
    expect(normalized[1]?.marker).toBe('S7');
    expect(normalized[1]?.documentTitle).toBe('T');
  });

  it('deriveExcerpt picks the most relevant sentence and stays a substring', () => {
    const content = '第一句无关内容。\n资产配置需要分散风险，股票与债券按 60/40 配置。\n最后一句。';
    const excerpt = deriveExcerpt(content, '股票和债券的配置比例是多少？');
    expect(excerpt).toBe('资产配置需要分散风险，股票与债券按 60/40 配置。');
    expect(normalizeWhitespace(content)).toContain(excerpt);
    const short = deriveExcerpt(content, '第一句', 6);
    expect(short.length).toBeLessThanOrEqual(6);
    expect(normalizeWhitespace(content)).toContain(short);
    expect(deriveExcerpt('', 'x')).toBe('');
  });
});
