import type { JobStatus } from '../api/types';

/** Job progress may be reported as 0..1 or 0..100; normalise to a clamped percent. */
export function normalizeJobProgress(progress: number | null | undefined): number {
  if (progress === null || progress === undefined || !Number.isFinite(progress)) return 0;
  const percent = progress <= 1 ? progress * 100 : progress;
  return Math.max(0, Math.min(100, Math.round(percent)));
}

export function isActiveJobStatus(status: JobStatus | string | null | undefined): boolean {
  return status === 'queued' || status === 'running';
}

/** True when any job in the list is still queued or running. */
export function hasActiveJobs(items: readonly { status: JobStatus | string }[]): boolean {
  return items.some((item) => isActiveJobStatus(item.status));
}
