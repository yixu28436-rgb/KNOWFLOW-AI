import type { Locator } from '../api/types';

/** Format a byte count with binary units and one decimal where useful. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  const formatted = value
    .toFixed(digits)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
  return `${formatted} ${units[unitIndex]}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `2026-12-27 13:45` in the viewer's local timezone. */
export function formatDateTime(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** `2026-12-27` in the viewer's local timezone. */
export function formatDate(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `13:45` in the viewer's local timezone. */
export function formatTime(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Friendly relative time, e.g. `刚刚`, `5 分钟前`, `昨天 14:20`, `3 天前`. */
export function formatRelativeTime(value: string | number | Date | null | undefined, now: number = Date.now()): string {
  const date = toDate(value);
  if (!date) return '—';
  const diff = now - date.getTime();
  const absDiff = Math.abs(diff);
  const future = diff < 0;
  const suffix = future ? '后' : '前';

  if (absDiff < MINUTE) return future ? '即将' : '刚刚';
  if (absDiff < HOUR) return `${Math.floor(absDiff / MINUTE)} 分钟${suffix}`;
  if (absDiff < DAY && !future) {
    const today = new Date(now);
    const target = new Date(date.getTime());
    const sameDay =
      today.getFullYear() === target.getFullYear() &&
      today.getMonth() === target.getMonth() &&
      today.getDate() === target.getDate();
    if (sameDay) return `${Math.floor(absDiff / HOUR)} 小时前`;
    return `昨天 ${formatTime(date)}`;
  }
  if (absDiff < 7 * DAY) return `${Math.floor(absDiff / DAY)} 天${suffix}`;
  return formatDate(date);
}

/** Short date for charts: `12月27日`. */
export function formatShortDate(value: string | number | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** `2026-12` → `2026年12月` (or `12月` when `short`). */
export function formatMonth(month: string, short = false): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const year = match[1] ?? '';
  const mon = Number(match[2] ?? '1');
  return short ? `${mon}月` : `${year}年${mon}月`;
}

/** Human summary of a card's due state. */
export function formatDue(value: string | null | undefined, now: number = Date.now()): string {
  if (!value) return '现在到期';
  const date = toDate(value);
  if (!date) return '现在到期';
  if (date.getTime() <= now) return '现在到期';
  const diff = date.getTime() - now;
  if (diff < HOUR) return `${Math.max(1, Math.round(diff / MINUTE))} 分钟后`;
  if (diff < DAY) return `${Math.round(diff / HOUR)} 小时后`;
  if (diff < 2 * DAY) return `明天 ${formatTime(date)}`;
  return formatDate(date);
}

/** Human-readable locator, e.g. `第 3 页 · 「投资组合」`. */
export function formatLocator(locator: Locator | null | undefined): string {
  if (!locator) return '';
  const parts: string[] = [];
  if (typeof locator.page === 'number') parts.push(`第 ${locator.page} 页`);
  if (typeof locator.slide === 'number') parts.push(`第 ${locator.slide} 张幻灯片`);
  if (locator.sheet) {
    const range =
      typeof locator.rowStart === 'number'
        ? typeof locator.rowEnd === 'number' && locator.rowEnd !== locator.rowStart
          ? `第 ${locator.rowStart}–${locator.rowEnd} 行`
          : `第 ${locator.rowStart} 行`
        : '';
    parts.push([`工作表「${locator.sheet}」`, range].filter(Boolean).join(' '));
  } else if (typeof locator.rowStart === 'number') {
    parts.push(
      typeof locator.rowEnd === 'number' && locator.rowEnd !== locator.rowStart
        ? `第 ${locator.rowStart}–${locator.rowEnd} 行`
        : `第 ${locator.rowStart} 行`,
    );
  }
  if (typeof locator.lineStart === 'number') {
    parts.push(
      typeof locator.lineEnd === 'number' && locator.lineEnd !== locator.lineStart
        ? `第 ${locator.lineStart}–${locator.lineEnd} 行`
        : `第 ${locator.lineStart} 行`,
    );
  }
  if (typeof locator.paragraph === 'number') parts.push(`第 ${locator.paragraph} 段`);
  if (locator.heading) parts.push(`「${locator.heading}」`);
  return parts.join(' · ');
}

/** Short locator for dense lists. */
export function formatLocatorShort(locator: Locator | null | undefined): string {
  if (!locator) return '';
  if (typeof locator.page === 'number') return `P${locator.page}`;
  if (typeof locator.slide === 'number') return `Slide ${locator.slide}`;
  if (locator.sheet) {
    return typeof locator.rowStart === 'number'
      ? `${locator.sheet} 第${locator.rowStart}行`
      : locator.sheet;
  }
  if (typeof locator.lineStart === 'number') return `L${locator.lineStart}`;
  if (typeof locator.paragraph === 'number') return `¶${locator.paragraph}`;
  if (locator.heading) return locator.heading;
  return '';
}

/** `3 天 4 小时` style uptime. */
export function formatUptime(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '—';
  }
  const seconds = Math.floor(totalSeconds);
  if (seconds < 60) return `${seconds} 秒`;
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

/** Normalise a 0..1 relevance score to a clamped percentage. */
export function formatRelevance(relevance: number): string {
  if (!Number.isFinite(relevance)) return '—';
  const normalized = relevance > 1 ? Math.min(1, relevance / 100) : Math.max(0, relevance);
  return `${Math.round(normalized * 100)}%`;
}

export function clampPercent(relevance: number): number {
  if (!Number.isFinite(relevance)) return 0;
  const normalized = relevance > 1 ? Math.min(1, relevance / 100) : Math.max(0, relevance);
  return Math.round(normalized * 100);
}

/** Trim the middle of long hashes for display. */
export function shortHash(hash: string | null | undefined, length = 12): string {
  if (!hash) return '—';
  if (hash.length <= length) return hash;
  return `${hash.slice(0, length)}…`;
}

/** Initials for an avatar: first character of the username, uppercased. */
export function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'K';
  return Array.from(trimmed)[0]?.toUpperCase() ?? 'K';
}

/** Safe file size text without throwing. */
export function safeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Add `now`-relative progress to render helper for tests. */
export function relativeMs(ms: number): string {
  return formatRelativeTime(Date.now() - ms);
}
