import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HighlightText, queryTerms } from './HighlightText';

describe('HighlightText', () => {
  it('highlights query terms case-insensitively without changing the text', () => {
    const { container } = render(
      <HighlightText text="ETF 资产配置与 ETF 再平衡" query="etf 配置" />,
    );
    const marks = Array.from(container.querySelectorAll('mark.kf-mark')).map((node) => node.textContent);
    expect(marks).toEqual(['ETF', '配置', 'ETF']);
    expect(container.textContent).toBe('ETF 资产配置与 ETF 再平衡');
  });

  it('renders HTML-looking snippets as plain text (no injection)', () => {
    const payload = '<img src=x onerror="alert(1)">';
    const { container } = render(<HighlightText text={payload} query="img" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(payload);
    expect(container.querySelectorAll('mark')).toHaveLength(1);
  });

  it('escapes regular-expression metacharacters in the query', () => {
    const { container } = render(<HighlightText text="收益 (年化) a+b" query="a+b (年化)" />);
    const marks = Array.from(container.querySelectorAll('mark')).map((node) => node.textContent);
    expect(marks.sort()).toEqual(['(年化)', 'a+b'].sort());
    expect(container.textContent).toBe('收益 (年化) a+b');
  });

  it('returns the original text when there is no query', () => {
    const { container } = render(<HighlightText text="没有关键词" query="   " />);
    expect(container.querySelectorAll('mark')).toHaveLength(0);
    expect(container.textContent).toBe('没有关键词');
  });
});

describe('queryTerms', () => {
  it('deduplicates, trims, drops empties and prioritises longer terms', () => {
    expect(queryTerms(' ETF  etf 配置   ')).toEqual(['ETF', '配置']);
    expect(queryTerms('one two three four five six seven eight nine ten')).toHaveLength(8);
    expect(queryTerms('')).toEqual([]);
  });
});
