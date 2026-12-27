import type { ComponentType } from 'react';
import {
  IconCards,
  IconChartBar,
  IconFolders,
  IconHome2,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconStack2,
  IconTags,
  IconTopologyStar3,
} from '@tabler/icons-react';

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ size?: number | string; stroke?: number | string }>;
  /** Extra path prefixes that should highlight this item. */
  matches?: string[];
  /** Exact match only (used for the home route). */
  end?: boolean;
  /** Optional badge key resolved by the shell. */
  badgeKey?: 'due';
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: '知识空间',
    items: [
      { to: '/', label: '知识库首页', icon: IconHome2, end: true },
      { to: '/library', label: '全部资料', icon: IconFolders, matches: ['/documents'] },
      { to: '/collections', label: '知识分类', icon: IconStack2 },
      { to: '/tags', label: '标签管理', icon: IconTags },
    ],
  },
  {
    label: '智能洞察',
    items: [
      { to: '/search', label: '智能搜索', icon: IconSearch },
      { to: '/assistant', label: 'AI 知识助手', icon: IconSparkles },
      { to: '/graph', label: '知识图谱', icon: IconTopologyStar3 },
    ],
  },
  {
    label: '学习成长',
    items: [
      { to: '/review', label: '学习与复习', icon: IconCards, badgeKey: 'due' },
      { to: '/stats', label: '知识统计', icon: IconChartBar },
    ],
  },
  {
    label: '系统',
    items: [{ to: '/settings', label: '系统设置', icon: IconSettings }],
  },
];

export interface NavMatch {
  item: NavItem;
  group: string;
}

/** Find the navigation entry that owns the current pathname (for title + active state). */
export function findNavItem(pathname: string): NavMatch | null {
  let best: (NavMatch & { score: number }) | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      let matched = false;
      if (item.end) {
        matched = pathname === item.to;
      } else if (pathname === item.to || pathname.startsWith(`${item.to}/`)) {
        matched = true;
      } else if (item.matches?.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
        matched = true;
      }
      if (matched) {
        const score = item.to === '/' ? 0 : item.to.length;
        if (!best || score > best.score) best = { item, group: group.label, score };
      }
    }
  }
  return best ? { item: best.item, group: best.group } : null;
}
