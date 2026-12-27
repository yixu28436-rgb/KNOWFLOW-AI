import type { ReactNode } from 'react';
import { Button, Group, Skeleton, Stack } from '@mantine/core';
import { IconAlertTriangle, IconInbox, IconRefresh } from '@tabler/icons-react';
import { getErrorMessage, isApiError } from '../api/client';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

/** Friendly empty state with icon, explanation and optional call to action. */
export function EmptyState({ icon, title, description, action, compact = false, className }: EmptyStateProps) {
  return (
    <div className={`kf-state ${compact ? 'kf-state--compact' : ''} ${className ?? ''}`}>
      <div className="kf-state-icon" aria-hidden="true">
        {icon ?? <IconInbox size={26} stroke={1.6} />}
      </div>
      <div className="kf-state-title">{title}</div>
      {description ? <div className="kf-state-desc">{description}</div> : null}
      {action ? <div className="kf-state-actions">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
}

/** Error panel with decoded API message + retry. */
export function ErrorState({ error, title = '加载失败', onRetry, retryLabel = '重新加载', compact = false }: ErrorStateProps) {
  const message = getErrorMessage(error, '请求失败，请稍后重试。');
  const network = isApiError(error) && error.isNetworkError;
  return (
    <div className={`kf-state ${compact ? 'kf-state--compact' : ''}`} role="alert">
      <div className="kf-state-icon" style={{ color: 'var(--kf-danger)', background: 'var(--kf-danger-soft)' }} aria-hidden="true">
        <IconAlertTriangle size={26} stroke={1.6} />
      </div>
      <div className="kf-state-title">{title}</div>
      <div className="kf-state-desc">
        {message}
        {network ? <div>请确认 KnowFlow API 服务已启动（默认 127.0.0.1:8787），然后重试。</div> : null}
      </div>
      {onRetry ? (
        <div className="kf-state-actions">
          <Button variant="light" leftSection={<IconRefresh size={16} />} onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Skeleton placeholder for list-style pages. */
export function ListSkeleton({ rows = 5, height = 58 }: { rows?: number; height?: number }) {
  return (
    <Stack gap="sm" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div className="kf-card kf-card--pad" key={index}>
          <Group gap="md" wrap="nowrap" align="center">
            <Skeleton height={38} width={38} radius="md" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <Skeleton height={14} width={`${52 + ((index * 13) % 30)}%`} mb={8} />
              <Skeleton height={10} width={`${30 + ((index * 7) % 24)}%`} />
            </div>
            <Skeleton height={22} width={64} radius="xl" />
          </Group>
        </div>
      ))}
    </Stack>
  );
}

/** Skeleton placeholder for dashboard/card grids. */
export function CardGridSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div className="kf-stat-grid" aria-hidden="true">
      {Array.from({ length: cards }, (_, index) => (
        <div className="kf-card kf-card--pad" key={index}>
          <Skeleton height={12} width="42%" mb={14} />
          <Skeleton height={28} width="58%" mb={10} />
          <Skeleton height={10} width="70%" />
        </div>
      ))}
    </div>
  );
}

/** Simple centered spinner block for full-panel loading. */
export function LoadingBlock({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="kf-state" role="status" aria-live="polite">
      <div className="kf-loading-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className="kf-state-desc">{label}</div>
    </div>
  );
}
