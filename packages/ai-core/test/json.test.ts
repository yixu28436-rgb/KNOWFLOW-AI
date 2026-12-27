import { describe, expect, it } from 'vitest';
import { parseModelJson, tryParseModelJson } from '../src/index.ts';

describe('tryParseModelJson', () => {
  it('parses plain JSON objects and arrays', () => {
    expect(tryParseModelJson('{"a":1,"b":[2,3]}')).toEqual({ ok: true, value: { a: 1, b: [2, 3] } });
    expect(tryParseModelJson('[1,2,3]')).toEqual({ ok: true, value: [1, 2, 3] });
    expect(tryParseModelJson('  \n {"ok":true}\n ')).toEqual({ ok: true, value: { ok: true } });
  });

  it('parses JSON inside Markdown code fences (with or without language tag)', () => {
    expect(tryParseModelJson('```json\n{"facts":[]}\n```')).toEqual({ ok: true, value: { facts: [] } });
    expect(tryParseModelJson('```\n{"facts":[]}\n```')).toEqual({ ok: true, value: { facts: [] } });
    expect(tryParseModelJson('结果如下：\n```json\n{"summary":"x"}\n```\n完毕')).toEqual({
      ok: true,
      value: { summary: 'x' },
    });
  });

  it('extracts a balanced object surrounded by prose, ignoring braces inside strings', () => {
    const raw = '好的，这是结果：{"text":"引用里包含 } 和 { 以及 \\"引号\\"","sources":["S1"]} 希望有帮助。';
    expect(tryParseModelJson(raw)).toEqual({
      ok: true,
      value: { text: '引用里包含 } 和 { 以及 "引号"', sources: ['S1'] },
    });
    expect(tryParseModelJson('前缀 [{"id":"a"},{"id":"b"}] 后缀')).toEqual({
      ok: true,
      value: [{ id: 'a' }, { id: 'b' }],
    });
  });

  it('reports honest failures for empty, truncated or invalid output', () => {
    expect(tryParseModelJson('')).toMatchObject({ ok: false });
    expect(tryParseModelJson('   ')).toMatchObject({ ok: false });
    expect(tryParseModelJson('{"facts":[{"text":"x"')).toMatchObject({ ok: false });
    expect(tryParseModelJson('not json at all')).toMatchObject({ ok: false });
    expect(tryParseModelJson('{"a":1,}')).toMatchObject({ ok: false });
    const failed = tryParseModelJson('```json\n{"a":\n```');
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error).toContain('不是合法 JSON');
  });

  it('parseModelJson throws a safe error without echoing the content', () => {
    expect(() => parseModelJson('secret content not json')).toThrow(/不是合法 JSON/);
    try {
      parseModelJson('secret content not json');
    } catch (error) {
      expect((error as Error).message).not.toContain('secret content');
    }
  });
});
