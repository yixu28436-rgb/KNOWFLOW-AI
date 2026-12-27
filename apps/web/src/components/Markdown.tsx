import { memo, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';

/**
 * Sanitising Markdown renderer for AI answers, summaries and card backs.
 * - Raw HTML is never rendered (react-markdown ignores it; no rehype-raw).
 * - rehype-sanitize strips dangerous tags/attributes/protocols.
 * - Embedded media (img, iframe, video, forms…) is removed so a model response
 *   cannot trigger third-party requests or UI redressing.
 */
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter(
    (tag) =>
      ![
        'img',
        'picture',
        'source',
        'iframe',
        'video',
        'audio',
        'object',
        'embed',
        'form',
        'input',
        'button',
        'textarea',
        'select',
        'option',
        'style',
        'link',
        'meta',
        'base',
        'svg',
        'math',
      ].includes(tag),
  ),
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto'],
  },
};

export interface MarkdownProps {
  content: string | null | undefined;
  className?: string;
  emptyFallback?: ReactNode;
}

export const Markdown = memo(function Markdown({ content, className, emptyFallback }: MarkdownProps) {
  const text = content ?? '';
  if (!text.trim()) {
    return (
      <div className={`kf-markdown ${className ?? ''}`}>
        {emptyFallback ?? <span className="kf-muted">暂无内容</span>}
      </div>
    );
  }
  return (
    <div className={`kf-markdown ${className ?? ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, sanitizeSchema]]}
        components={{
          a: ({ node: _node, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer nofollow" />
          ),
          img: ({ alt }) => <span className="kf-muted">[图片：{alt || '已省略'}]</span>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
