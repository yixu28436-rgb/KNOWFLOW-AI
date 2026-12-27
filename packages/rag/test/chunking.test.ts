import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHUNK_OPTIONS,
  chunkBlocks,
  chunkDocument,
  estimateTokens,
  type ChunkableBlock,
} from '../src/index.ts';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe('chunkBlocks — structure and locators', () => {
  it('keeps page boundaries and records char offsets in normalized text', () => {
    const chunks = chunkBlocks([
      { text: '第一页内容。', locator: { page: 1 } },
      { text: '第二页内容。', locator: { page: 2 } },
    ]);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      chunkIndex: 0,
      content: '第一页内容。',
      locator: { page: 1 },
      headingPath: null,
      charStart: 0,
      charEnd: 6,
      tokenCount: estimateTokens('第一页内容。'),
    });
    expect(chunks[1]).toMatchObject({
      chunkIndex: 1,
      content: '第二页内容。',
      locator: { page: 2 },
      charStart: 8,
      charEnd: 14,
    });
    expect(chunks[0]?.contentHash).toBe(sha256('第一页内容。'));
    expect(chunks[0]?.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('preserves heading paths and does not duplicate a heading already in the path', () => {
    const h1 = '投资笔记 > 资产配置';
    const h2 = '投资笔记 > 风险管理';
    const blocks: ChunkableBlock[] = [
      { text: '资产配置', type: 'heading', heading: h1, locator: { lineStart: 1, lineEnd: 1, heading: h1 } },
      { text: '段落A：股票与债券的比例。', heading: h1, locator: { lineStart: 3, lineEnd: 3, heading: h1 } },
      { text: '段落B：再平衡策略。', heading: h1, locator: { lineStart: 5, lineEnd: 5, heading: h1 } },
      { text: '风险管理', type: 'heading', heading: h2, locator: { lineStart: 7, lineEnd: 7, heading: h2 } },
      { text: '段落C：设置止损。', heading: h2, locator: { lineStart: 9, lineEnd: 9, heading: h2 } },
    ];
    const chunks = chunkBlocks(blocks);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      chunkIndex: 0,
      content: '投资笔记 > 资产配置\n段落A：股票与债券的比例。\n段落B：再平衡策略。',
      headingPath: h1,
      locator: { lineStart: 1, lineEnd: 5, heading: h1 },
      charStart: 0,
      charEnd: 31,
    });
    // The heading block's own text is represented by the path prefix, not repeated.
    expect(chunks[0]?.content.split('\n')[0]).toBe('投资笔记 > 资产配置');
    expect(chunks[0]?.content.split('\n')).toHaveLength(3);
    expect(chunks[1]).toMatchObject({
      chunkIndex: 1,
      content: '投资笔记 > 风险管理\n段落C：设置止损。',
      headingPath: h2,
      locator: { lineStart: 7, lineEnd: 9, heading: h2 },
      charStart: 33,
      charEnd: 48,
    });
  });

  it('never merges across page, slide or sheet boundaries by default', () => {
    const chunks = chunkBlocks([
      { text: '第一页内容。', locator: { page: 1 } },
      { text: '第二页内容。', locator: { page: 2 } },
      { text: '幻灯片一', heading: '幻灯片一', locator: { slide: 1 } },
      { text: '幻灯片二', heading: '幻灯片二', locator: { slide: 2 } },
    ]);
    expect(chunks).toHaveLength(4);
    expect(chunks.map((chunk) => chunk.locator)).toEqual([
      { page: 1 },
      { page: 2 },
      { slide: 1, heading: '幻灯片一' },
      { slide: 2, heading: '幻灯片二' },
    ]);
  });

  it('keeps sheet headings with rows and carries the merged row range', () => {
    const sheetA = '销售数据';
    const sheetB = '投资组合';
    const chunks = chunkBlocks([
      { text: '销售数据', type: 'heading', heading: sheetA, locator: { sheet: sheetA } },
      { text: '产品\t销量', type: 'table', heading: sheetA, locator: { sheet: sheetA, rowStart: 1, rowEnd: 1 } },
      { text: '苹果\t120', type: 'table', heading: sheetA, locator: { sheet: sheetA, rowStart: 2, rowEnd: 2 } },
      { text: '投资组合', type: 'heading', heading: sheetB, locator: { sheet: sheetB } },
      { text: '代码\t权重', type: 'table', heading: sheetB, locator: { sheet: sheetB, rowStart: 1, rowEnd: 1 } },
    ]);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      content: '销售数据\n产品\t销量\n苹果\t120',
      headingPath: sheetA,
      locator: { sheet: sheetA, rowStart: 1, rowEnd: 2, heading: sheetA },
    });
    expect(chunks[1]).toMatchObject({
      content: '投资组合\n代码\t权重',
      headingPath: sheetB,
      locator: { sheet: sheetB, rowStart: 1, rowEnd: 1, heading: sheetB },
    });
  });

  it('merges CSV rows into a chunk with row + line ranges', () => {
    const chunks = chunkBlocks([
      { text: 'a\t1', type: 'table', locator: { rowStart: 1, rowEnd: 1, lineStart: 1, lineEnd: 1 } },
      { text: 'b\t2', type: 'table', locator: { rowStart: 2, rowEnd: 2, lineStart: 2, lineEnd: 2 } },
      { text: 'c\t3', type: 'table', locator: { rowStart: 3, rowEnd: 3, lineStart: 3, lineEnd: 3 } },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      content: 'a\t1\nb\t2\nc\t3',
      locator: { rowStart: 1, rowEnd: 3, lineStart: 1, lineEnd: 3 },
      headingPath: null,
    });
  });

  it('merges DOCX paragraphs and keeps the first paragraph as the anchor', () => {
    const chunks = chunkBlocks([
      { text: '季度报告', type: 'heading', heading: '季度报告', locator: { paragraph: 1, heading: '季度报告' } },
      {
        text: '第一段内容，关于收入增长 15%。',
        heading: '季度报告',
        locator: { paragraph: 2, heading: '季度报告' },
      },
      {
        text: '第二段内容，关于成本稳定。',
        heading: '季度报告',
        locator: { paragraph: 3, heading: '季度报告' },
      },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      content: '季度报告\n第一段内容，关于收入增长 15%。\n第二段内容，关于成本稳定。',
      locator: { paragraph: 1, heading: '季度报告' },
      headingPath: '季度报告',
      charStart: 0,
      charEnd: 38,
    });
  });

  it('uses locator.heading as a fallback when block.heading is absent', () => {
    const chunks = chunkBlocks([
      { text: '标题', type: 'heading', locator: { lineStart: 1, lineEnd: 1, heading: '标题' } },
      { text: '正文内容。', locator: { lineStart: 3, lineEnd: 3, heading: '标题' } },
    ]);
    expect(chunks[0]?.headingPath).toBe('标题');
    expect(chunks[0]?.content).toBe('标题\n正文内容。');
    expect(chunks[0]?.locator.lineStart).toBe(1);
  });
});

describe('chunkBlocks — sizes, overlap and splitting', () => {
  it('adds trailing overlap from the previous body within the same section', () => {
    const p1 = `第一段${'甲'.repeat(120)}`;
    const p2 = '乙'.repeat(120);
    const chunks = chunkBlocks(
      [
        { text: 'H', type: 'heading', heading: 'H', locator: { lineStart: 1, lineEnd: 1, heading: 'H' } },
        { text: p1, heading: 'H', locator: { lineStart: 2, lineEnd: 2, heading: 'H' } },
        { text: p2, heading: 'H', locator: { lineStart: 3, lineEnd: 3, heading: 'H' } },
      ],
      { maxChars: 200, overlapChars: 40 },
    );
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.content).toBe(`H\n${p1}`);
    expect(chunks[1]?.content.startsWith(`H\n${'甲'.repeat(40)}\n`)).toBe(true);
    expect(chunks[1]?.content.endsWith(p2)).toBe(true);
    // Overlap text is not included in the source range of the new chunk.
    expect(chunks[1]?.charStart).toBe(128);
    expect(chunks[1]?.charEnd).toBe(248);
    expect(chunks[1]?.locator.lineStart).toBe(3);
  });

  it('does not overlap across a heading change or page boundary', () => {
    const chunks = chunkBlocks(
      [
        { text: 'A', type: 'heading', heading: 'A', locator: { page: 1, heading: 'A' } },
        { text: '甲'.repeat(100), heading: 'A', locator: { page: 1 } },
        { text: 'B', type: 'heading', heading: 'B', locator: { page: 1, heading: 'B' } },
        { text: '乙'.repeat(100), heading: 'B', locator: { page: 1 } },
        { text: '丙'.repeat(100), locator: { page: 2 } },
      ],
      { maxChars: 150, overlapChars: 30 },
    );
    const contents = chunks.map((chunk) => chunk.content);
    expect(contents[0]).toBe(`A\n${'甲'.repeat(100)}`);
    expect(contents[1]).toBe(`B\n${'乙'.repeat(100)}`);
    expect(contents[2]).toBe('丙'.repeat(100));
    for (const content of contents) {
      expect(content.startsWith('丙')).toBe(content === contents[2]);
    }
  });

  it('splits an oversized block into overlapping windows within token and char budgets', () => {
    const text = '中'.repeat(300);
    const chunks = chunkBlocks([{ text, locator: { lineStart: 1, lineEnd: 1 } }], {
      maxChars: 800,
      maxTokens: 80,
      overlapChars: 10,
    });
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks[0]?.charStart).toBe(0);
    expect(chunks.at(-1)?.charEnd).toBe(300);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(800);
      expect(chunk.tokenCount).toBeLessThanOrEqual(80);
      expect(chunk.locator).toEqual({ lineStart: 1, lineEnd: 1 });
    }
    for (let i = 1; i < chunks.length; i += 1) {
      // Windows overlap and collectively cover the source.
      expect(chunks[i]?.charStart).toBeLessThan(chunks[i - 1]?.charEnd ?? 0);
      expect(chunks[i]?.charStart).toBeGreaterThan(0);
    }
  });

  it('splits an oversized Latin block at word boundaries under maxChars', () => {
    const text = 'word '.repeat(240).trim();
    const chunks = chunkBlocks([{ text, locator: { lineStart: 1, lineEnd: 1 } }], {
      maxChars: 200,
      overlapChars: 40,
      maxTokens: 480,
    });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(200);
      // Windows end on whitespace/sentence boundaries, not mid-word.
      if (!chunk.content.endsWith('word')) {
        expect(chunk.content.endsWith(' ')).toBe(false);
      }
    }
    expect(chunks[0]?.content.startsWith('word word')).toBe(true);
  });

  it('keeps tiny blocks together up to the budget and starts a new chunk when full', () => {
    const blocks: ChunkableBlock[] = Array.from({ length: 10 }, (_, i) => ({
      text: `第${i + 1}段：${'内容'.repeat(20)}`,
      locator: { lineStart: i + 1, lineEnd: i + 1 },
    }));
    const chunks = chunkBlocks(blocks, { maxChars: 300, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.content.length <= 300)).toBe(true);
    // Contiguous line coverage across all chunks.
    expect(chunks[0]?.locator.lineStart).toBe(1);
    expect(chunks.at(-1)?.locator.lineEnd).toBe(10);
    for (let i = 1; i < chunks.length; i += 1) {
      expect(chunks[i]?.locator.lineStart).toBe((chunks[i - 1]?.locator.lineEnd ?? 0) + 1);
    }
  });

  it('clamps a too-large overlap and still makes progress', () => {
    const text = '甲乙丙丁'.repeat(60);
    const chunks = chunkBlocks([{ text, locator: { lineStart: 1, lineEnd: 1 } }], {
      maxChars: 100,
      overlapChars: 500,
    });
    expect(chunks.length).toBe(4);
    expect(chunks[0]?.charStart).toBe(0);
    expect(chunks.at(-1)?.charEnd).toBe(text.length);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(100);
      expect(chunk.tokenCount).toBeGreaterThan(0);
    }
  });
});

describe('chunkBlocks — options and helpers', () => {
  it('can omit the heading prefix while keeping headingPath', () => {
    const blocks: ChunkableBlock[] = [
      { text: '配置', type: 'heading', heading: '投资 > 配置', locator: { lineStart: 1, lineEnd: 1 } },
      { text: '股票 60%。', heading: '投资 > 配置', locator: { lineStart: 3, lineEnd: 3 } },
    ];
    const chunks = chunkBlocks(blocks, { prependHeading: false });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      content: '配置\n股票 60%。',
      headingPath: '投资 > 配置',
      locator: { lineStart: 1, lineEnd: 3 },
    });
  });

  it('can merge across locator boundaries when preserveBoundaries=false', () => {
    const chunks = chunkBlocks(
      [
        { text: '第一页内容。', locator: { page: 1 } },
        { text: '第二页内容。', locator: { page: 2 } },
      ],
      { preserveBoundaries: false },
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ content: '第一页内容。\n第二页内容。', locator: {} });
  });

  it('returns [] for empty/whitespace input and tolerates missing text', () => {
    expect(chunkBlocks([])).toEqual([]);
    expect(chunkBlocks([{ text: '   \n\n ', locator: { page: 1 } }])).toEqual([]);
    expect(chunkBlocks([{ text: '', locator: {} }, { text: '有效内容', locator: { page: 1 } }])).toHaveLength(1);
  });

  it('chunkDocument accepts a ParsedDocument-shaped object or a blocks array', () => {
    const blocks: ChunkableBlock[] = [
      { text: '第一段。', locator: { lineStart: 1, lineEnd: 1 } },
      { text: '第二段。', locator: { lineStart: 2, lineEnd: 2 } },
    ];
    expect(chunkDocument({ blocks })).toEqual(chunkBlocks(blocks));
    expect(chunkDocument(blocks)).toEqual(chunkBlocks(blocks));
    expect(chunkDocument({ blocks: [] })).toEqual([]);
  });

  it('default token budget splits long Chinese blocks below BGE-small-zh\'s 512-token limit', () => {
    const text = '中'.repeat(600);
    const chunks = chunkBlocks([{ text, locator: { lineStart: 1, lineEnd: 1 } }]);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) expect(chunk.tokenCount).toBeLessThanOrEqual(480);
    expect(chunks[0]?.charStart).toBe(0);
    expect(chunks.at(-1)?.charEnd).toBe(600);
  });

  it('is deterministic and defaults to 800 chars / 120 overlap / 480 tokens', () => {
    expect(DEFAULT_CHUNK_OPTIONS).toEqual({
      maxChars: 800,
      overlapChars: 120,
      maxTokens: 480,
      preserveBoundaries: true,
      prependHeading: true,
    });
    const blocks: ChunkableBlock[] = [
      { text: '一段文字'.repeat(50), locator: { lineStart: 1, lineEnd: 1 } },
      { text: '另一段文字'.repeat(50), locator: { lineStart: 2, lineEnd: 2 } },
    ];
    const first = chunkBlocks(blocks);
    const second = chunkBlocks(blocks);
    expect(second).toEqual(first);
    expect(first[0]?.tokenCount).toBeLessThanOrEqual(480);
  });
});
