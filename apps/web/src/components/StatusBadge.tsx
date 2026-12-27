import { Badge, Tooltip } from '@mantine/core';
import type { AiStatus, JobStatus, ProcessingStatus } from '../api/types';
import { AI_STATUS, JOB_STATUS, PROCESSING_STATUS } from '../lib/labels';

interface PillProps {
  label: string;
  color: string;
  description?: string;
  size?: 'xs' | 'sm' | 'md';
  tooltip?: boolean;
}

/** Small status pill with optional explanatory tooltip. */
export function StatusPill({ label, color, description, size = 'sm', tooltip = true }: PillProps) {
  const badge = (
    <Badge color={color} variant="light" size={size} radius="sm" tt="none" fw={600}>
      {label}
    </Badge>
  );
  if (!description || !tooltip) return badge;
  return (
    <Tooltip label={description} multiline w={260} withArrow>
      <span tabIndex={0} style={{ display: 'inline-flex', borderRadius: 6 }} aria-label={`${label}：${description}`}>
        {badge}
      </span>
    </Tooltip>
  );
}

export function ProcessingBadge({ status, tooltip = true }: { status: ProcessingStatus; tooltip?: boolean }) {
  const meta = PROCESSING_STATUS[status] ?? PROCESSING_STATUS.queued;
  return <StatusPill label={meta.label} color={meta.color} description={meta.description} tooltip={tooltip} />;
}

export function AiStatusBadge({ status, tooltip = true }: { status: AiStatus; tooltip?: boolean }) {
  const meta = AI_STATUS[status] ?? AI_STATUS.not_configured;
  return <StatusPill label={meta.label} color={meta.color} description={meta.description} tooltip={tooltip} />;
}

export function JobStatusBadge({ status }: { status: JobStatus }) {
  const meta = JOB_STATUS[status] ?? JOB_STATUS.queued;
  return <StatusPill label={meta.label} color={meta.color} tooltip={false} />;
}

/** Origin marker for taxonomy/relations/cards: user-confirmed vs AI suggestion. */
export function OriginBadge({ origin, confirmed = true }: { origin?: 'user' | 'ai'; confirmed?: boolean }) {
  if (origin === 'ai' && !confirmed) {
    return (
      <Tooltip label="AI 自动生成，尚未由你确认；保存或确认后归为你的选择。" withArrow multiline w={250}>
        <Badge color="orange" variant="light" size="xs" radius="sm" tt="none">
          AI 建议
        </Badge>
      </Tooltip>
    );
  }
  if (origin === 'ai') {
    return (
      <Badge color="violet" variant="light" size="xs" radius="sm" tt="none">
        AI 生成
      </Badge>
    );
  }
  return (
    <Badge color="jade" variant="light" size="xs" radius="sm" tt="none">
      已确认
    </Badge>
  );
}
