import { describe, expect, it } from 'vitest';
import {
  clampPercent,
  formatBytes,
  formatDue,
  formatLocator,
  formatMonth,
  formatRelevance,
  formatRelativeTime,
  formatUptime,
  shortHash,
} from './format';

describe('formatBytes', () => {
  it('formats human-readable binary sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1 GB');
  });

  it('returns a dash for missing or invalid values', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
  });
});

describe('relative time helpers', () => {
  const now = new Date(2026, 11, 27, 12, 0, 0).getTime();

  it('formats recent times in Chinese', () => {
    expect(formatRelativeTime(new Date(now - 30_000), now)).toBe('刚刚');
    expect(formatRelativeTime(new Date(now - 5 * 60_000), now)).toBe('5 分钟前');
    expect(formatRelativeTime(new Date(now - 2 * 3_600_000), now)).toBe('2 小时前');
    expect(formatRelativeTime(new Date(now - 3 * 86_400_000), now)).toBe('3 天前');
  });

  it('uses yesterday + time for the previous calendar day', () => {
    const earlyMorning = new Date(2026, 11, 27, 1, 0, 0).getTime();
    expect(formatRelativeTime(new Date(2026, 11, 26, 22, 0, 0), earlyMorning)).toBe('昨天 22:00');
  });

  it('formats future due times', () => {
    const base = new Date(2026, 11, 27, 12, 0, 0).getTime();
    expect(formatDue(null, base)).toBe('现在到期');
    expect(formatDue(new Date(base - 60_000).toISOString(), base)).toBe('现在到期');
    expect(formatDue(new Date(base + 30 * 60_000).toISOString(), base)).toBe('30 分钟后');
    expect(formatDue(new Date(base + 3 * 3_600_000).toISOString(), base)).toBe('3 小时后');
  });
});

describe('locator formatting', () => {
  it('describes page / slide / sheet / line / heading locations', () => {
    expect(formatLocator(null)).toBe('');
    expect(formatLocator({ page: 3, heading: '投资组合' })).toBe('第 3 页 · 「投资组合」');
    expect(formatLocator({ slide: 2 })).toBe('第 2 张幻灯片');
    expect(formatLocator({ sheet: '持仓', rowStart: 2, rowEnd: 6 })).toBe('工作表「持仓」 第 2–6 行');
    expect(formatLocator({ lineStart: 10, lineEnd: 18 })).toBe('第 10–18 行');
    expect(formatLocator({ paragraph: 4 })).toBe('第 4 段');
  });
});

describe('misc formatting', () => {
  it('normalises relevance values', () => {
    expect(clampPercent(0.456)).toBe(46);
    expect(clampPercent(45.6)).toBe(46);
    expect(clampPercent(-1)).toBe(0);
    expect(formatRelevance(0.5)).toBe('50%');
    expect(formatRelevance(1)).toBe('100%');
  });

  it('formats months', () => {
    expect(formatMonth('2026-12')).toBe('2026年12月');
    expect(formatMonth('2026-12', true)).toBe('12月');
    expect(formatMonth('unexpected')).toBe('unexpected');
  });

  it('shortens hashes', () => {
    expect(shortHash('abcdef1234567890', 8)).toBe('abcdef12…');
    expect(shortHash('short', 8)).toBe('short');
    expect(shortHash(null)).toBe('—');
  });

  it('formats uptime', () => {
    expect(formatUptime(42)).toBe('42 秒');
    expect(formatUptime(3661)).toBe('1 小时 1 分钟');
    expect(formatUptime(90_061)).toBe('1 天 1 小时');
    expect(formatUptime(null)).toBe('—');
  });
});
