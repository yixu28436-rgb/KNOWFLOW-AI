import { describe, expect, it } from 'vitest';
import {
  EXTRACTION_MAP_SCHEMA_TEXT,
  EXTRACTION_REDUCE_SCHEMA_TEXT,
  clip,
  countOccurrences,
  describeLocator,
  estimateTokens,
  extractQueryTerms,
  extractSourceMarkers,
  extractionMapJsonSchema,
  extractionMapSchema,
  extractionReduceJsonSchema,
  extractionReduceSchema,
  jaccardSimilarity,
  normalizeWhitespace,
  ragAnswerJsonSchema,
  ragAnswerSchema,
  ragAnswerValidator,
  termSet,
} from '../src/index.ts';

describe('text utilities', () => {
  it('extractQueryTerms handles Chinese bigrams, Latin words and stopwords', () => {
    expect(extractQueryTerms('如何配置 ETF 资产？')).toEqual(['etf', '配置', '资产']);
    expect(extractQueryTerms('What is the 资产配置 risk?')).toEqual(['risk', '资产', '产配', '配置']);
    expect(extractQueryTerms('')).toEqual([]);
    expect(extractQueryTerms('the and of is', 24)).toEqual([]);
    expect(extractQueryTerms('资产配置', 2)).toEqual(['资产', '产配']);
    // Single-character CJK runs are kept.
    expect(extractQueryTerms('税')).toEqual(['税']);
  });

  it('estimateTokens is CJK-aware and conservative for Chinese', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('中文abc')).toBe(3);
    expect(estimateTokens('hello world')).toBe(3);
    expect(estimateTokens('中'.repeat(480))).toBe(480);
    expect(estimateTokens('中'.repeat(100))).toBeGreaterThan(estimateTokens('a'.repeat(100)));
  });

  it('normalizeWhitespace collapses runs', () => {
    expect(normalizeWhitespace('  a \n\t b  ')).toBe('a b');
  });

  it('extractSourceMarkers normalizes variants', () => {
    expect(extractSourceMarkers('S1, [S2], s3, S#4')).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(extractSourceMarkers('no markers')).toEqual([]);
    expect(extractSourceMarkers('S1,S2')).toEqual(['S1', 'S2']);
  });

  it('describeLocator renders Chinese labels for every locator kind', () => {
    expect(describeLocator({ page: 2 })).toBe('第 2 页');
    expect(describeLocator({ slide: 3 })).toBe('幻灯片 3');
    expect(describeLocator({ sheet: '销售数据', rowStart: 1, rowEnd: 2 })).toBe('工作表「销售数据」 第 1-2 行');
    expect(describeLocator({ sheet: '数据', rowStart: 4 })).toBe('工作表「数据」 第 4 行');
    expect(describeLocator({ lineStart: 4, lineEnd: 6 })).toBe('第 4-6 行');
    expect(describeLocator({ lineStart: 5 })).toBe('第 5 行');
    expect(describeLocator({ paragraph: 3 })).toBe('第 3 段');
    expect(describeLocator({ rowStart: 2, rowEnd: 3 })).toBe('表格第 2-3 行');
    expect(describeLocator(null)).toBe('');
    expect(describeLocator({ heading: '只有标题' })).toBe('');
  });

  it('countOccurrences, termSet, jaccardSimilarity and clip behave', () => {
    expect(countOccurrences('abcabc', 'abc')).toBe(2);
    expect(countOccurrences('abc', '')).toBe(0);
    expect(termSet('资产配置').has('资产')).toBe(true);
    expect(jaccardSimilarity(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(1 / 3, 10);
    expect(jaccardSimilarity(new Set(), new Set())).toBe(1);
    expect(jaccardSimilarity(new Set(['a']), new Set())).toBe(0);
    expect(clip('abcdef', 4)).toBe('abc…');
    expect(clip('abc', 4)).toBe('abc');
  });
});

describe('RAG answer schema', () => {
  it('parses the contracted shape and exposes a JSON schema', () => {
    const parsed = ragAnswerSchema.parse({
      facts: [{ text: '事实', sources: ['S1'], quote: '原文' }],
      inferences: [],
      insufficient: false,
    });
    expect(parsed.facts[0]?.sources).toEqual(['S1']);
    expect(parsed.inferences).toEqual([]);
    expect(ragAnswerValidator).toBe(ragAnswerSchema);
    const schema = ragAnswerJsonSchema as { type?: string; properties?: Record<string, unknown> };
    expect(schema.type).toBe('object');
    expect(Object.keys(schema.properties ?? {})).toEqual(
      expect.arrayContaining(['facts', 'inferences', 'insufficient', 'note']),
    );
    expect(ragAnswerSchema.safeParse({ facts: [] }).success).toBe(false);
    expect(ragAnswerSchema.safeParse({ facts: [], insufficient: 'yes' }).success).toBe(false);
  });
});

describe('extraction schemas', () => {
  const sample = {
    summary: '本季度营业收入同比增长 15%，成本保持稳定。',
    keyPoints: [{ text: '营业收入同比增长 15%。', sources: ['C1'] }],
    keywords: ['营业收入', '成本'],
    terms: [{ term: '毛利率', explanation: '毛利占营业收入的比例。', sources: ['C1'] }],
    keyData: [
      { label: '收入增速', value: '15%', evidence: '营业收入同比增长 15%', sources: ['C1'] },
    ],
    categories: [{ collectionId: 'col-1', confidence: 0.85, reason: '财务分析' }],
    tags: ['财报', '季度'],
    cards: [
      {
        front: '本季度营业收入同比增速是多少？',
        back: '15%',
        questionType: 'qa',
        sources: ['C1'],
        quote: '营业收入同比增长 15%',
      },
    ],
    entities: [
      {
        name: 'KnowFlow',
        entityType: 'organization',
        description: '知识管理产品',
        aliases: ['KF'],
        sources: ['C1'],
      },
    ],
    relations: [
      {
        source: 'KnowFlow',
        target: '营业收入',
        relationType: '提及',
        evidence: 'KnowFlow 本季度营业收入增长',
        sources: ['C1'],
        confidence: 0.8,
      },
    ],
  };

  it('validates a full model output and fills defaults for a minimal one', () => {
    const parsed = extractionMapSchema.parse(sample);
    expect(parsed.keyPoints).toHaveLength(1);
    expect(parsed.terms[0]).toMatchObject({ term: '毛利率', sources: ['C1'] });
    expect(parsed.categories[0]?.collectionId).toBe('col-1');
    expect(parsed.cards[0]?.questionType).toBe('qa');
    expect(parsed.entities[0]?.aliases).toEqual(['KF']);
    expect(parsed.relations[0]?.confidence).toBe(0.8);

    const minimal = extractionMapSchema.parse({ summary: '只有摘要。' });
    expect(minimal.keyPoints).toEqual([]);
    expect(minimal.keywords).toEqual([]);
    expect(minimal.terms).toEqual([]);
    expect(minimal.keyData).toEqual([]);
    expect(minimal.categories).toEqual([]);
    expect(minimal.tags).toEqual([]);
    expect(minimal.cards).toEqual([]);
    expect(minimal.entities).toEqual([]);
    expect(minimal.relations).toEqual([]);
  });

  it('rejects structurally wrong model output with path information', () => {
    const missingSummary = extractionMapSchema.safeParse({ keyPoints: [] });
    expect(missingSummary.success).toBe(false);
    const badQuestionType = extractionMapSchema.safeParse({
      summary: 's',
      cards: [{ front: 'f', back: 'b', questionType: 'essay' }],
    });
    expect(badQuestionType.success).toBe(false);
    if (!badQuestionType.success) {
      expect(badQuestionType.error.issues[0]?.path).toEqual(['cards', 0, 'questionType']);
    }
    const badConfidence = extractionMapSchema.safeParse({
      summary: 's',
      categories: [{ collectionId: 'c', confidence: 2 }],
    });
    expect(badConfidence.success).toBe(false);
    const tooLong = extractionMapSchema.safeParse({
      summary: 's',
      tags: ['x'.repeat(61)],
    });
    expect(tooLong.success).toBe(false);
  });

  it('validates the reduce output', () => {
    const parsed = extractionReduceSchema.parse({
      summary: '全文摘要。',
      keywords: ['关键词'],
      tags: ['标签'],
      categories: [{ name: '财务分析', confidence: 0.7 }],
    });
    expect(parsed.summary).toBe('全文摘要。');
    expect(parsed.categories[0]?.name).toBe('财务分析');
    expect(extractionReduceSchema.parse({ summary: 's' }).keywords).toEqual([]);
    expect(extractionReduceSchema.safeParse({ summary: '' }).success).toBe(false);
  });

  it('exports usable JSON schemas and prompt schema text', () => {
    const mapSchema = extractionMapJsonSchema as {
      type?: string;
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(mapSchema.type).toBe('object');
    expect(mapSchema.required).toContain('summary');
    expect(Object.keys(mapSchema.properties ?? {})).toEqual(
      expect.arrayContaining([
        'summary',
        'keyPoints',
        'keywords',
        'terms',
        'keyData',
        'categories',
        'tags',
        'cards',
        'entities',
        'relations',
      ]),
    );
    const reduceSchema = extractionReduceJsonSchema as { required?: string[] };
    expect(reduceSchema.required).toContain('summary');

    const mapText = JSON.parse(EXTRACTION_MAP_SCHEMA_TEXT) as Record<string, unknown>;
    expect(Object.keys(mapText)).toEqual(
      expect.arrayContaining(['summary', 'keyPoints', 'keywords', 'terms', 'keyData', 'categories', 'tags', 'cards', 'entities', 'relations']),
    );
    const reduceText = JSON.parse(EXTRACTION_REDUCE_SCHEMA_TEXT) as Record<string, unknown>;
    expect(Object.keys(reduceText)).toEqual(
      expect.arrayContaining(['summary', 'keywords', 'tags', 'categories']),
    );
  });
});
