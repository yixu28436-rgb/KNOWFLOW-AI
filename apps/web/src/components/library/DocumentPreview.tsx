import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ActionIcon, Alert, Button, Group, Skeleton, Tooltip } from '@mantine/core';
import {
  IconAlertTriangle,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconFileText,
} from '@tabler/icons-react';
import { documentsApi } from '../../api/endpoints';
import type { PreviewChunk } from '../../api/types';
import { openInNewTab, triggerDownload } from '../../lib/download';
import { formatLocator, formatLocatorShort } from '../../lib/format';
import { QK } from '../../lib/query';
import { EmptyState, ErrorState } from '../States';

export interface DocumentPreviewProps {
  documentId: string;
  title: string;
  extension: string;
  /** Chunk to highlight (from search results / citations). */
  initialChunkId?: string | null;
  /** 1-based page to open for PDFs. */
  initialPage?: number | null;
}

/**
 * Source preview: PDF in a same-origin iframe at `#page=N`, images via
 * `<img>` against the authenticated `/file` endpoint, and extracted chunks for
 * structured documents (txt/md/csv/docx/xlsx/pptx) with locator labels.
 * Chunks are also listed for pdf/image so citations can highlight the quote.
 */
export function DocumentPreview({
  documentId,
  title,
  extension,
  initialChunkId,
  initialPage,
}: DocumentPreviewProps) {
  const previewQuery = useQuery({
    queryKey: [...QK.document(documentId), 'preview'],
    queryFn: () => documentsApi.preview(documentId),
  });
  const preview = previewQuery.data;

  const [page, setPage] = useState<number>(initialPage && initialPage > 0 ? initialPage : 1);
  const [activeChunkId, setActiveChunkId] = useState<string | null>(initialChunkId ?? null);
  const [imageError, setImageError] = useState(false);
  const chunkRefs = useRef<Map<string, HTMLElement>>(new Map());

  // Explicit page from the URL wins; otherwise derive it from the cited chunk.
  useEffect(() => {
    if (initialPage && initialPage > 0) {
      setPage(initialPage);
      return;
    }
    if (!initialChunkId || !preview) return;
    const found = preview.chunks.find((chunk) => chunk.id === initialChunkId);
    if (found && typeof found.locator.page === 'number') setPage(found.locator.page);
  }, [initialPage, initialChunkId, preview]);

  useEffect(() => {
    if (initialChunkId) setActiveChunkId(initialChunkId);
  }, [initialChunkId]);

  // Scroll the highlighted chunk into view — except for PDF page jumps, where
  // the PDF page itself is the primary target and should stay visible.
  useEffect(() => {
    if (!activeChunkId || !preview) return;
    const target = preview.chunks.find((chunk) => chunk.id === activeChunkId);
    if (preview.mode === 'pdf' && target && typeof target.locator.page === 'number') return;
    const element = chunkRefs.current.get(activeChunkId);
    if (!element) return;
    const frame = window.requestAnimationFrame(() => {
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeChunkId, preview]);

  const focusChunk = (chunk: PreviewChunk): void => {
    setActiveChunkId(chunk.id);
    if (typeof chunk.locator.page === 'number') setPage(chunk.locator.page);
  };

  const fileUrl = documentsApi.fileUrl(documentId);
  const downloadUrl = documentsApi.fileUrl(documentId, { download: true });

  if (previewQuery.isPending) {
    return (
      <div className="kf-preview" aria-busy="true">
        <Skeleton height={38} radius="md" mb="sm" />
        <Skeleton height={360} radius="md" mb="sm" />
        <Skeleton height={16} width="40%" mb={8} />
        <Skeleton height={78} radius="md" />
      </div>
    );
  }
  if (previewQuery.isError) {
    return (
      <ErrorState
        compact
        error={previewQuery.error}
        title="预览加载失败"
        onRetry={() => void previewQuery.refetch()}
      />
    );
  }
  if (!preview) return null;

  const pageCount = typeof preview.pageCount === 'number' && preview.pageCount > 0 ? preview.pageCount : null;
  const canGoNext = pageCount ? page < pageCount : true;

  return (
    <div className="kf-preview" data-testid="doc-preview">
      <div className="kf-preview-toolbar">
        <span className="kf-tiny kf-muted">
          {preview.mode === 'pdf'
            ? 'PDF 原件预览'
            : preview.mode === 'image'
              ? '图片原件预览'
              : `结构化文本预览 · ${extension.toUpperCase()}`}
        </span>
        <Group gap={6}>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconExternalLink size={14} />}
            onClick={() => openInNewTab(fileUrl)}
          >
            新窗口打开
          </Button>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconDownload size={14} />}
            onClick={() => triggerDownload(downloadUrl)}
          >
            下载原件
          </Button>
        </Group>
      </div>

      {preview.mode === 'pdf' ? (
        <>
          <div className="kf-pdf-bar">
            <Group gap={6} align="center">
              <Tooltip label="上一页">
                <ActionIcon
                  variant="default"
                  size="md"
                  aria-label="上一页"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  <IconChevronLeft size={16} />
                </ActionIcon>
              </Tooltip>
              <span className="kf-pdf-page kf-tnum" aria-live="polite">
                第 {page} 页{pageCount ? ` / ${pageCount}` : ''}
              </span>
              <Tooltip label="下一页">
                <ActionIcon
                  variant="default"
                  size="md"
                  aria-label="下一页"
                  disabled={!canGoNext}
                  onClick={() => setPage((current) => current + 1)}
                >
                  <IconChevronRight size={16} />
                </ActionIcon>
              </Tooltip>
            </Group>
            <span className="kf-tiny kf-muted">若浏览器未显示内嵌 PDF，可点击「新窗口打开」</span>
          </div>
          <div className="kf-preview-frame-wrap">
            <iframe
              key={`${documentId}-${page}`}
              src={`${fileUrl}#page=${page}`}
              title={`${title} 的 PDF 预览`}
              className="kf-preview-frame"
            />
          </div>
        </>
      ) : null}

      {preview.mode === 'image' ? (
        imageError ? (
          <Alert color="red" variant="light" icon={<IconAlertTriangle size={17} />} title="图片加载失败">
            无法加载图片原件，可能文件已不可用或登录状态已过期。请刷新页面或重新登录后重试。
          </Alert>
        ) : (
          <div className="kf-preview-image-wrap">
            <img
              src={fileUrl}
              alt={`${title} 的图片预览`}
              className="kf-preview-image"
              onError={() => setImageError(true)}
            />
          </div>
        )
      ) : null}

      {preview.mode === 'structured' && preview.chunks.length === 0 ? (
        <EmptyState
          compact
          icon={<IconFileText size={24} stroke={1.6} />}
          title="未提取到可用文本"
          description="该文件可能为空、为扫描件，或解析尚未完成。处理完成后重新打开预览；也可以下载原件查看。"
        />
      ) : null}

      {preview.chunks.length > 0 ? (
        <section className="kf-chunks" aria-labelledby="kf-chunks-title">
          <div className="kf-chunks-head">
            <h4 id="kf-chunks-title" className="kf-chunks-title">
              文本摘录
            </h4>
            <span className="kf-tiny kf-muted">
              共 {preview.chunks.length} 段 · 点击定位查看对应来源
            </span>
          </div>
          {preview.chunks.map((chunk) => {
            const active = activeChunkId === chunk.id;
            // PDF chunks show compact page refs (P1) so the full "第 1 页" text belongs to the page indicator only.
            const locatorText =
              (preview.mode === 'pdf' ? formatLocatorShort(chunk.locator) : formatLocator(chunk.locator)) ||
              chunk.heading ||
              '片段';
            return (
              <article
                key={chunk.id}
                ref={(element) => {
                  if (element) chunkRefs.current.set(chunk.id, element);
                  else chunkRefs.current.delete(chunk.id);
                }}
                className={`kf-chunk ${active ? 'is-active' : ''}`}
                data-chunk-id={chunk.id}
                tabIndex={-1}
                aria-current={active ? 'true' : undefined}
              >
                <div className="kf-chunk-head">
                  <button
                    type="button"
                    className="kf-chunk-locator"
                    onClick={() => focusChunk(chunk)}
                    title={
                      typeof chunk.locator.page === 'number'
                        ? `跳到第 ${chunk.locator.page} 页`
                        : '定位到该片段'
                    }
                  >
                    {chunk.heading ? (
                      <span className="kf-chunk-heading">
                        <IconFileText size={13} aria-hidden="true" />
                        {chunk.heading}
                      </span>
                    ) : null}
                    <span className="kf-pill kf-pill--gray">{locatorText}</span>
                  </button>
                  {active ? (
                    <span className="kf-pill kf-pill--jade" aria-label="当前引用的位置">
                      引用位置
                    </span>
                  ) : null}
                </div>
                <div className="kf-chunk-content">{chunk.content}</div>
              </article>
            );
          })}
        </section>
      ) : preview.mode !== 'structured' ? (
        <p className="kf-tiny kf-muted" style={{ marginTop: 10 }}>
          未提取到文本片段：该文件可能是扫描件、图片或解析尚未完成，仍可直接查看原件。
        </p>
      ) : null}
    </div>
  );
}
