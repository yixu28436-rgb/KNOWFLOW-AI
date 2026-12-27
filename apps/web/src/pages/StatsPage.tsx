import type { ComponentType, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Group, Skeleton, Tooltip } from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowRight,
  IconCards,
  IconChartBar,
  IconCloudUpload,
  IconDatabase,
  IconFlame,
  IconFolders,
  IconRefresh,
  IconTag,
} from '@tabler/icons-react';
import { statsApi } from '../api/endpoints';
import type { KnowledgeStats, OverviewStats } from '../api/types';
import { FileTypeIcon } from '../components/FileTypeIcon';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState } from '../components/States';
import { getErrorMessage } from '../api/client';
import { formatBytes, formatMonth } from '../lib/format';
import { extensionMeta } from '../lib/labels';
import { QK } from '../lib/query';

/* ------------------------------------------------------------------ */
/* Small chart components (custom CSS/SVG, no extra dependencies)      */
/* ------------------------------------------------------------------ */

function KpiCard({
  icon: Icon,
  label,
  value,
  sub,
  tone = 'jade',
}: {
  icon: ComponentType<{ size?: number | string; stroke?: number | string }>;
  label: string;
  value: ReactNode;
  sub: ReactNode;
  tone?: 'jade' | 'blue' | 'amber' | 'violet' | 'gray';
}) {
  return (
    <div className={`kf-card kf-stats-kpi kf-stats-kpi--${tone}`}>
      <span className="kf-stats-kpi-icon" aria-hidden="true">
        <Icon size={18} stroke={1.7} />
      </span>
      <span className="kf-stats-kpi-body">
        <span className="kf-tiny kf-muted">{label}</span>
        <span className="kf-stats-kpi-value kf-tnum">{value}</span>
        <span className="kf-tiny kf-muted kf-stats-kpi-sub">{sub}</span>
      </span>
    </div>
  );
}

interface HBarItem {
  key: string;
  label: string;
  value: number;
  color?: string;
  to?: string;
  icon?: ReactNode;
}

function HBars({ items, empty }: { items: HBarItem[]; empty: ReactNode }) {
  if (items.length === 0) return <>{empty}</>;
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <ul className="kf-stats-bars">
      {items.map((item) => {
        const bar = (
          <>
            <span className="kf-stats-bar-label">
              {item.icon}
              <span className="kf-truncate" title={item.label}>
                {item.label}
              </span>
            </span>
            <span className="kf-bar-track" aria-hidden="true">
              <span
                className="kf-bar-fill"
                style={{
                  width: item.value > 0 ? `${Math.max(3, Math.round((item.value / max) * 100))}%` : '0%',
                  ...(item.color ? { background: item.color } : {}),
                }}
              />
            </span>
            <span className="kf-stats-bar-value kf-tnum">{item.value}</span>
          </>
        );
        return (
          <li key={item.key} className="kf-stats-bar-row">
            {item.to ? (
              <Link to={item.to} className="kf-stats-bar-link kf-stats-bar-link--row" aria-label={`${item.label}：${item.value}`}>
                {bar}
              </Link>
            ) : (
              <div className="kf-stats-bar-link kf-stats-bar-link--row">{bar}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function MonthlyImportChart({
  data,
  hasAnyDocuments,
}: {
  data: KnowledgeStats['importsByMonth'];
  hasAnyDocuments: boolean;
}) {
  const months = [...data].sort((a, b) => a.month.localeCompare(b.month)).slice(-12);
  const max = Math.max(1, ...months.map((item) => item.count));
  const total = months.reduce((sum, item) => sum + item.count, 0);
  if (months.length === 0 || total === 0) {
    return (
      <EmptyState
        compact
        icon={<IconChartBar size={24} stroke={1.6} />}
        title={hasAnyDocuments ? '最近 12 个月没有导入记录' : '还没有导入记录'}
        description={
          hasAnyDocuments
            ? '知识库里的资料都导入于更早的时间。这里按自然月显示最近 12 个月的导入数量（包含为 0 的月份）。'
            : '上传第一份资料后，这里会按月份显示导入趋势。'
        }
        action={
          hasAnyDocuments ? undefined : (
            <Button component={Link} to="/library?upload=1" size="sm" leftSection={<IconCloudUpload size={15} />}>
              上传资料
            </Button>
          )
        }
      />
    );
  }
  return (
    <div className="kf-month-chart">
      <div
        className="kf-month-bars"
        role="img"
        aria-label={`最近 ${months.length} 个月导入趋势：${months.map((item) => `${formatMonth(item.month)} ${item.count} 份`).join('，')}`}
      >
        {months.map((item) => {
          const height = item.count > 0 ? Math.max(5, Math.round((item.count / max) * 100)) : 2;
          return (
            <div key={item.month} className="kf-month-col" title={`${formatMonth(item.month)}：${item.count} 份资料`}>
              <span className="kf-month-value kf-tnum">{item.count > 0 ? item.count : ''}</span>
              <span className="kf-month-track" aria-hidden="true">
                <span
                  className="kf-month-fill"
                  style={{ height: `${height}%` }}
                />
              </span>
              <span className="kf-month-label">{formatMonth(item.month, true)}</span>
            </div>
          );
        })}
      </div>
      <div className="kf-month-foot">
        <span className="kf-tiny kf-muted">
          最近 {months.length} 个月共导入 <strong>{total}</strong> 份资料
        </span>
        <span className="kf-tiny kf-muted">按自然月统计 · 显示最近 12 个月（含无导入的月份）</span>
        <span className="kf-tiny kf-muted kf-month-scroll-hint">左右滑动可查看全部月份</span>
      </div>
    </div>
  );
}

function StatusAndStorage({ overview }: { overview: OverviewStats }) {
  const { documents, storage } = overview;
  const partial = Math.max(0, documents.total - documents.ready - documents.processing - documents.failed);
  const barTotal = Math.max(1, documents.ready + documents.processing + documents.failed + partial);
  const segments = [
    { key: 'ready', label: '已就绪', value: documents.ready, color: '#1c9a82' },
    { key: 'processing', label: '处理中', value: documents.processing, color: '#5b8fe0' },
    { key: 'partial', label: '部分完成', value: partial, color: '#dfa13f' },
    { key: 'failed', label: '失败', value: documents.failed, color: '#d9635a' },
  ];
  return (
    <div className="kf-stats-status">
      <div
        className="kf-stats-stack"
        role="img"
        aria-label={`资料处理状态：${segments.map((segment) => `${segment.label} ${segment.value} 份`).join('，')}；回收站 ${documents.trash} 份`}
      >
        {segments.map((segment) =>
          segment.value > 0 ? (
            <Tooltip key={segment.key} label={`${segment.label} ${segment.value} 份`} withArrow>
              <span
                className="kf-stats-stack-seg"
                style={{ width: `${(segment.value / barTotal) * 100}%`, background: segment.color }}
                aria-hidden="true"
              />
            </Tooltip>
          ) : null,
        )}
        {documents.total === 0 ? <span className="kf-stats-stack-empty" /> : null}
      </div>
      <ul className="kf-stats-legend">
        {segments.map((segment) => (
          <li key={segment.key}>
            <span className="kf-dot" style={{ background: segment.color }} aria-hidden="true" />
            {segment.label}
            <strong className="kf-tnum">{segment.value}</strong>
          </li>
        ))}
      </ul>
      <div className="kf-stats-storage">
        <div className="kf-stats-storage-row">
          <span className="kf-row">
            <IconDatabase size={15} aria-hidden="true" />
            实际存储占用
          </span>
          <strong className="kf-tnum">{formatBytes(storage.usedBytes)}</strong>
        </div>
        <div className="kf-stats-storage-row">
          <span className="kf-muted">存储驱动</span>
          <span>{storage.driver}</span>
        </div>
        <div className="kf-stats-storage-row">
          <span className="kf-muted">待整理资料</span>
          <span className="kf-tnum">{documents.pendingOrganize} 份</span>
        </div>
        <div className="kf-stats-storage-row">
          <span className="kf-muted">回收站资料</span>
          <span className="kf-tnum">{documents.trash} 份</span>
        </div>
      </div>
      <p className="kf-tiny kf-muted" style={{ lineHeight: 1.65 }}>
        「实际存储占用」是对象存储中去重后的原件总大小（含回收站与历史版本），可能高于上方按当前资料累加的「资料总大小」。
      </p>
      <Button
        component={Link}
        to="/settings?tab=health"
        variant="subtle"
        size="xs"
        rightSection={<IconArrowRight size={14} />}
        style={{ alignSelf: 'flex-start' }}
      >
        查看系统健康
      </Button>
    </div>
  );
}

function CardsOverview({ knowledge, totalDocs }: { knowledge: KnowledgeStats; totalDocs: number }) {
  const { cards } = knowledge;
  const total = Math.max(0, cards.total);
  const dueShare = total > 0 ? Math.min(100, Math.round((cards.due / total) * 100)) : 0;
  return (
    <div className="kf-stats-cards-overview">
      <div className="kf-stats-rings">
        <div
          className="kf-stats-ring"
          style={{ background: `conic-gradient(var(--kf-amber) ${dueShare * 3.6}deg, var(--kf-surface-3) 0deg)` }}
          role="img"
          aria-label={
            total > 0
              ? `${cards.due} 张卡片待复习，占全部 ${total} 张卡片的 ${dueShare}%`
              : '暂无知识卡片'
          }
        >
          <div className="kf-stats-ring-hole">
            <strong className="kf-tnum">{cards.due}</strong>
            <span>当前待复习</span>
          </div>
        </div>
      </div>
      <div className="kf-stats-cards-copy">
        <div className="kf-stats-cards-total">
          <IconCards size={18} aria-hidden="true" />
          知识卡片共 <strong className="kf-tnum">{total}</strong> 张
        </div>
        <div className="kf-stats-cards-mini">
          <div>
            <span className="kf-tnum kf-strong">{cards.reviewedThisWeek}</span>
            <span className="kf-tiny kf-muted">本周复习次数</span>
          </div>
          <div>
            <span className="kf-tnum kf-strong">{cards.due}</span>
            <span className="kf-tiny kf-muted">当前待复习</span>
          </div>
          <div>
            <span className="kf-tnum kf-strong">{Math.max(0, total - cards.due)}</span>
            <span className="kf-tiny kf-muted">暂未到期</span>
          </div>
        </div>
        <p className="kf-tiny kf-muted" style={{ lineHeight: 1.7 }}>
          卡片来自 AI 知识提取或手动创建，按 SM-2 间隔调度。本周共记录 {cards.reviewedThisWeek} 次复习；当前有{' '}
          {cards.due} 张卡片待复习
          {totalDocs > 0 ? `，知识库现有 ${totalDocs} 份资料。` : '。'}
        </p>
        <Group gap="sm">
          <Button
            component={Link}
            to="/review"
            size="sm"
            leftSection={<IconFlame size={15} />}
            variant={cards.due > 0 ? 'filled' : 'light'}
          >
            {cards.due > 0 ? '去复习' : '查看复习'}
          </Button>
          <Button component={Link} to="/review?tab=stats" size="sm" variant="subtle">
            复习周报
          </Button>
        </Group>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/**
 * 知识统计 — all numbers and charts come from GET /api/stats/knowledge and
 * GET /api/stats/overview. Charts are hand-built with CSS/SVG (no chart
 * dependency); an empty knowledge base shows zeros and guidance, not demo data.
 */
export function StatsPage() {
  const knowledgeQuery = useQuery({ queryKey: QK.knowledge, queryFn: statsApi.knowledge });
  const overviewQuery = useQuery({ queryKey: QK.overview, queryFn: statsApi.overview });

  const loading = knowledgeQuery.isPending || overviewQuery.isPending;
  const error = knowledgeQuery.error ?? overviewQuery.error;
  const refetchAll = (): void => {
    void knowledgeQuery.refetch();
    void overviewQuery.refetch();
  };

  if (loading) {
    return (
      <div className="kf-page kf-stats-page" role="status" aria-live="polite" aria-label="正在加载知识统计">
        <PageHeader
          eyebrow="学习成长 · 知识统计"
          title="知识统计"
          description="从真实数据了解你的知识库：资料构成、分类与标签分布、导入趋势，以及学习与复习的进展。"
        />
        <div className="kf-stat-grid" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="kf-card kf-card--pad">
              <Skeleton height={12} width="45%" mb={12} />
              <Skeleton height={26} width="55%" mb={8} />
              <Skeleton height={10} width="70%" />
            </div>
          ))}
        </div>
        <div className="kf-card kf-card--pad" style={{ marginTop: 18 }} aria-hidden="true">
          <Skeleton height={16} width={160} mb={16} />
          <Skeleton height={190} radius="md" />
        </div>
      </div>
    );
  }

  if (!knowledgeQuery.data || !overviewQuery.data) {
    return (
      <div className="kf-page kf-stats-page">
        <PageHeader eyebrow="学习成长 · 知识统计" title="知识统计" />
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState error={error} title="知识统计加载失败" onRetry={refetchAll} />
        </div>
      </div>
    );
  }

  const knowledge = knowledgeQuery.data;
  const overview = overviewQuery.data;
  const backgroundError = knowledgeQuery.error ?? overviewQuery.error;
  const totalDocs = overview.documents.total;
  const totalCards = knowledge.cards.total;
  const partialDocs = Math.max(0, totalDocs - overview.documents.ready - overview.documents.processing - overview.documents.failed);
  const categorizedCollections = overview.collections.filter((item) => item.count > 0).length;
  const topTag = [...knowledge.topTags].sort((a, b) => b.count - a.count)[0] ?? null;
  const typeItems: HBarItem[] = [...knowledge.byType]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((item) => {
      const meta = extensionMeta(item.type);
      const label = meta.label === item.type.toUpperCase() ? item.type.toUpperCase() : `${meta.label}（${item.type.toUpperCase()}）`;
      return {
        key: item.type,
        label,
        value: item.count,
        color: meta.color,
        to: `/library?type=${encodeURIComponent(item.type)}`,
        icon: <FileTypeIcon extension={item.type} size="sm" />,
      };
    });
  // overview.collections lists the 5 top-level categories with subtree counts; knowledge.byCollection
  // contains all 27 preset categories (most with zero documents), so chart the top-level ones that
  // actually contain documents.
  const collectionItems: HBarItem[] = overview.collections
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((item) => ({
      key: item.id,
      label: item.name,
      value: item.count,
      to: `/library?collectionId=${encodeURIComponent(item.id)}`,
      icon: <IconFolders size={14} aria-hidden="true" />,
    }));
  const tagItems: HBarItem[] = [...knowledge.topTags]
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((item) => ({
      key: item.id,
      label: `#${item.name}`,
      value: item.count,
      to: `/library?tagId=${encodeURIComponent(item.id)}`,
      icon: <IconTag size={13} aria-hidden="true" />,
    }));
  const isEmpty = totalDocs === 0 && totalCards === 0 && knowledge.totalSizeBytes === 0;

  return (
    <div className="kf-page kf-stats-page">
      <PageHeader
        eyebrow="学习成长 · 知识统计"
        title="知识统计"
        description={
          <>
            从真实数据了解你的知识库：资料构成、分类与标签分布、导入趋势，以及学习与复习的进展。
            所有数字都来自数据库实时聚合；空知识库会如实显示 0，不使用演示数据。
          </>
        }
        actions={
          <>
            <Button
              variant="default"
              leftSection={<IconRefresh size={16} />}
              onClick={refetchAll}
              loading={knowledgeQuery.isFetching || overviewQuery.isFetching}
            >
              刷新统计
            </Button>
            <Button
              component={Link}
              to="/library?upload=1"
              leftSection={<IconCloudUpload size={16} />}
            >
              上传资料
            </Button>
          </>
        }
      />

      {isEmpty ? (
        <div className="kf-card kf-stats-empty-banner">
          <EmptyState
            compact
            icon={<IconChartBar size={26} stroke={1.6} />}
            title="知识库还是空的"
            description="上传资料并完成解析后，这里会出现真实的类型、分类、标签、导入趋势与复习统计。配置 AI 后，摘要、知识与卡片也会纳入统计。"
            action={
              <Group gap="sm">
                <Button component={Link} to="/library?upload=1" leftSection={<IconCloudUpload size={16} />}>
                  上传第一份资料
                </Button>
                <Button component={Link} to="/settings?tab=ai" variant="light">
                  配置 AI 模型
                </Button>
              </Group>
            }
          />
        </div>
      ) : null}

      {backgroundError ? (
        <Alert color="orange" variant="light" icon={<IconAlertTriangle size={17} />} role="status" className="kf-stats-bg-alert">
          <div className="kf-between kf-stats-bg-alert-row">
            <span>统计刷新失败，下面显示的是上一次成功获取的数据：{getErrorMessage(backgroundError, '请稍后重试')}</span>
            <Button size="xs" variant="light" color="orange" onClick={refetchAll}>
              重试刷新
            </Button>
          </div>
        </Alert>
      ) : null}

      <section role="group" aria-label="知识库关键指标" className="kf-stats-kpis">
        <div className="kf-stat-grid">
          <KpiCard
            icon={IconFolders}
            label="资料总数"
            value={overview.documents.total}
            sub={`已就绪 ${overview.documents.ready} · 处理中 ${overview.documents.processing} · 部分完成 ${partialDocs} · 失败 ${overview.documents.failed}`}
            tone="jade"
          />
          <KpiCard
            icon={IconDatabase}
            label="资料总大小"
            value={formatBytes(knowledge.totalSizeBytes)}
            sub={
              totalDocs > 0
                ? `按当前资料累加 · 平均 ${formatBytes(knowledge.totalSizeBytes / totalDocs)} / 份`
                : '尚无资料'
            }
            tone="blue"
          />
          <KpiCard
            icon={IconCards}
            label="知识卡片"
            value={knowledge.cards.total}
            sub={`待复习 ${knowledge.cards.due} 张 · 本周复习 ${knowledge.cards.reviewedThisWeek} 次`}
            tone="violet"
          />
          <KpiCard
            icon={IconTag}
            label="高频标签"
            value={topTag ? topTag.name : '—'}
            sub={topTag ? `${topTag.count} 份资料使用 · 共 ${knowledge.topTags.length} 个标签上榜` : '还没有标签使用记录'}
            tone="amber"
          />
          <KpiCard
            icon={IconFolders}
            label="已使用分类"
            value={categorizedCollections}
            sub={`共 ${overview.collections.length} 个一级分类 · ${knowledge.byType.length} 种文件类型`}
            tone="jade"
          />
          <KpiCard
            icon={IconFlame}
            label="本周复习"
            value={knowledge.cards.reviewedThisWeek}
            sub={`当前待复习 ${knowledge.cards.due} 张（含逾期）`}
            tone="amber"
          />
        </div>
      </section>

      <div className="kf-stats-grid">
        <section className="kf-card kf-card--pad kf-stats-card kf-stats-card--wide" aria-labelledby="stats-monthly-title">
          <div className="kf-card-head">
            <h2 id="stats-monthly-title" className="kf-card-title">
              <span className="kf-card-title-icon">
                <IconChartBar size={17} />
              </span>
              月度导入趋势
            </h2>
            <span className="kf-tiny kf-muted">按导入月份统计资料数量</span>
          </div>
          <MonthlyImportChart data={knowledge.importsByMonth} hasAnyDocuments={totalDocs > 0} />
        </section>

        <section className="kf-card kf-card--pad kf-stats-card" aria-labelledby="stats-type-title">
          <div className="kf-card-head">
            <h2 id="stats-type-title" className="kf-card-title">
              <span className="kf-card-title-icon">
                <IconFolders size={17} />
              </span>
              资料类型分布
            </h2>
            <Link to="/library" className="kf-inline-link kf-small">
              全部资料
              <IconArrowRight size={13} aria-hidden="true" />
            </Link>
          </div>
          <HBars
            items={typeItems}
            empty={
              <EmptyState
                compact
                title="还没有资料类型数据"
                description="上传 PDF、Word、Excel、PPT、文本、Markdown、CSV 或图片后，这里会按类型统计。"
              />
            }
          />
        </section>

        <section className="kf-card kf-card--pad kf-stats-card" aria-labelledby="stats-collection-title">
          <div className="kf-card-head">
            <h2 id="stats-collection-title" className="kf-card-title">
              <span className="kf-card-title-icon">
                <IconFolders size={17} />
              </span>
              知识分类分布
            </h2>
            <Link to="/collections" className="kf-inline-link kf-small">
              管理分类
              <IconArrowRight size={13} aria-hidden="true" />
            </Link>
          </div>
          <HBars
            items={collectionItems}
            empty={
              <EmptyState
                compact
                title="还没有分类统计"
                description="在资料详情中为资料确认分类后，这里会按一级分类显示资料数量（仅显示有资料的分类）。"
                action={
                  <Button component={Link} to="/collections" size="sm" variant="light">
                    查看知识分类
                  </Button>
                }
              />
            }
          />
        </section>

        <section className="kf-card kf-card--pad kf-stats-card" aria-labelledby="stats-tags-title">
          <div className="kf-card-head">
            <h2 id="stats-tags-title" className="kf-card-title">
              <span className="kf-card-title-icon">
                <IconTag size={17} />
              </span>
              高频标签
            </h2>
            <Link to="/tags" className="kf-inline-link kf-small">
              全部标签
              <IconArrowRight size={13} aria-hidden="true" />
            </Link>
          </div>
          <HBars
            items={tagItems}
            empty={
              <EmptyState
                compact
                title="还没有高频标签"
                description="为资料添加并确认标签后，这里会显示使用次数最多的标签排行（最多 10 个）。"
                action={
                  <Button component={Link} to="/tags" size="sm" variant="light">
                    去标签管理
                  </Button>
                }
              />
            }
          />
        </section>

        <section className="kf-card kf-card--pad kf-stats-card" aria-labelledby="stats-status-title">
          <div className="kf-card-head">
            <h2 id="stats-status-title" className="kf-card-title">
              <span className="kf-card-title-icon">
                <IconDatabase size={17} />
              </span>
              资料处理状态
            </h2>
            <span className="kf-tiny kf-muted">共 {overview.documents.total} 份资料</span>
          </div>
          <StatusAndStorage overview={overview} />
        </section>

        <section className="kf-card kf-card--pad kf-stats-card kf-stats-card--wide" aria-labelledby="stats-cards-title">
          <div className="kf-card-head">
            <h2 id="stats-cards-title" className="kf-card-title">
              <span className="kf-card-title-icon">
                <IconCards size={17} />
              </span>
              学习卡片概览
            </h2>
            <Link to="/review" className="kf-inline-link kf-small">
              学习与复习
              <IconArrowRight size={13} aria-hidden="true" />
            </Link>
          </div>
          <CardsOverview knowledge={knowledge} totalDocs={totalDocs} />
        </section>
      </div>

      {!isEmpty ? (
        <p className="kf-tiny kf-muted kf-stats-foot">
          统计口径：资料数量来自当前知识库（不含回收站）；资料总大小为当前资料原件累加，实际存储占用为去重后的对象存储总量（含回收站与历史版本）；
          分类与标签计数为已确认的归类关系；卡片统计不含已暂停卡片与已删除资料。数据实时计算，刷新页面即可看到最新结果。
        </p>
      ) : null}
    </div>
  );
}
