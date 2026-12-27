import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown } from './Markdown';

describe('Markdown (sanitised rendering)', () => {
  it('renders Markdown and drops raw HTML, scripts and embedded images', () => {
    const { container } = render(
      <Markdown
        content={
          'Hello <script>alert(1)</script><img src="x" onerror="alert(2)"> **bold** and `code`'
        }
      />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('code')?.textContent).toBe('code');
  });

  it('opens links safely and strips javascript: URLs', () => {
    const { container } = render(
      <Markdown content={'[safe](https://example.com/docs) and [bad](javascript:alert(1))'} />,
    );
    const links = Array.from(container.querySelectorAll('a'));
    const safe = links.find((link) => link.textContent === 'safe');
    expect(safe).toBeDefined();
    expect(safe?.getAttribute('href')).toBe('https://example.com/docs');
    expect(safe?.getAttribute('target')).toBe('_blank');
    expect(safe?.getAttribute('rel')).toContain('noopener');
    for (const link of links) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
  });

  it('renders GFM tables and task lists', () => {
    const { container } = render(
      <>
        <Markdown content={'| 名称 | 数量 |\n| --- | --- |\n| ETF | 3 |\n\n- [x] 已完成\n- [ ] 待办'} />
      </>,
    );
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelectorAll('th')).toHaveLength(2);
    expect(container.querySelectorAll('td')).toHaveLength(2);
    // Task-list checkboxes are intentionally stripped by the sanitizer; the item text remains.
    expect(container.querySelectorAll('input')).toHaveLength(0);
    expect(container.textContent).toContain('已完成');
    expect(container.textContent).toContain('待办');
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });

  it('shows a fallback for empty content', () => {
    const { container } = render(<Markdown content="" emptyFallback={<span>暂无内容</span>} />);
    expect(container.textContent).toContain('暂无内容');
  });
});
