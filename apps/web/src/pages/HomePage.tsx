import type { ComponentType, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Badge, Button, Group, Progress, Skeleton } from '@mantine/core';
import {
  IconActivity,
  IconAdjustments,
  IconAlertTriangle,
  IconArrowRight,
  IconArrowUpRight,
  IconCards,
  IconCloudUpload,
  IconDatabase,
  IconFolders,
  IconHistory,
  IconInbox,
  IconMessageCircle,
  IconSearch,
  IconShieldLock,
  IconSparkles,
} from '@tabler/icons-react';
import { useAuth } from '../auth/AuthContext';
import { modelsApi, statsApi } from '../api/endpoints';
import type { OverviewStats, SearchMode } from '../api/types';
import { FileTypeIcon } from '../components/FileTypeIcon';
import { EmptyState, ErrorState, CardGridSkeleton, ListSkeleton } from '../components/States';
import { ProcessingBadge } from '../components/StatusBadge';
import {
  formatBytes,
  formatDate,
  formatRelativeTime,
} from '../lib/format';
import { extensionMeta, SEARCH_MODE_META } from '../lib/labels';

function greetingFor(hour: number): string {
  if (hour < 5) return '夜深了';
  if (hour < 12) return '上午好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function todayText(): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
  } catch {
    return formatDate(new Date());
  }
}

type Tone = 'jade' | 'amber' | 'violet' | 'blue' | 'gray' | 'red';

interface StatCardProps {
  icon: ComponentType<{ size?: number | string; stroke?: number | string }>;
  label: string;
  value: ReactNode;
  sub: ReactNode;
  to: string;
  tone: Tone;
}

function StatCard({ icon: Icon, label, value, sub, to, tone }: StatCardProps) {
  return (
    <Link to={to} className={`kf-stat-card kf-stat-card--${tone}`}>
      <span className="kf-stat-card-icon" aria-hidden="true">
        <Icon size={19} stroke={1.7} />
      </span>
      <span className="kf-stat-card-body">
        <span className="kf-stat-card-label">{label}</span>
        <span className="kf-stat-card-value">{value}</span>
        <span className="kf-stat-card-sub">{sub}</span>
      </span>
      <IconArrowUpRight className="kf-stat-card-arrow" size={15} aria-hidden="true" />
    </Link>
  );
}

interface Hint {
  color: string;
  icon: ReactNode;
  title: string;
  text: string;
  to: string;
  action: string;
}

function AiHints({ hints }: { hints: Hint[] }) {
  if (hints.length === 0) return null;
  return (
    <div className="kf-home-hints">
      {hints.map((hint) => (
        <Alert
          key={hint.title}
          color={hint.color}
          variant="light"
          icon={hint.icon}
          title={hint.title}
          className="kf-home-hint"
        >
          <div className="kf-between kf-home-hint-row">
            <span>{hint.text}</span>
            <Button
              component={Link}
              to={hint.to}
              size="xs"
              variant="light"
              color={hint.color}
              rightSection={<IconArrowRight size={14} />}
            >
              {hint.action}
            </Button>
          </div>
        </Alert>
      ))}
    </div>
  );
}

function Onboarding() {
  const steps = [
    {
      title: '配置 AI 模型（可选）',
      desc: '对话模型用于问答与摘要，Embedding 模型用于语义检索。支持 DeepSeek、OpenAI 兼容服务、Ollama 与本地内置向量模型。',
      to: '/settings?tab=ai',
      action: '前往模型设置',
    },
    {
      title: '上传第一份资料',
      desc: '支持 PDF、Word、Excel、PPT、TXT、Markdown、CSV 与图片。原件按内容哈希保存，重命名与归类不会改动原件。',
      to: '/library?upload=1',
      action: '上传资料',
    },
    {
      title: '搜索与提问',
      desc: '关键词、语义与混合检索；AI 回答附带可点击的来源引用，事实与推断分开呈现。',
      to: '/search',
      action: '打开智能搜索',
    },
    {
      title: '生成卡片并复习',
      desc: 'AI 可自动生成知识卡片，也可以手动创建；按 SM-2 间隔复习，把读过的内容留下来。',
      to: '/review',
      action: '前往学习与复习',
    },
  ];
  return (
    <section className="kf-card kf-onboarding kf-rise" aria-labelledby="home-onboarding-title">
      <div className="kf-onboarding-head">
        <div className="kf-eyebrow">开始使用</div>
        <h2 id="home-onboarding-title" className="kf-onboarding-title">
          四步建立你的知识流
        </h2>
        <p className="kf-onboarding-lede">
          知识库还是空的。先把资料放进来，再让检索、AI 与复习把它变成随时可用的知识；所有内容只保存在这台服务器上。
        </p>
      </div>
      <ol className="kf-onboarding-steps">
        {steps.map((step, index) => (
          <li key={step.title} className="kf-onboarding-step">
            <span className="kf-onboarding-num" aria-hidden="true">
              {index + 1}
            </span>
            <div className="kf-onboarding-step-body">
              <div className="kf-onboarding-step-title">{step.title}</div>
              <p className="kf-onboarding-step-desc">{step.desc}</p>
              <Link to={step.to} className="kf-inline-link">
                {step.action}
                <IconArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function HomeSkeleton() {
  return (
    <div className="kf-page kf-home">
      <div className="kf-card" style={{ padding: 28, marginBottom: 20 }}>
        <Skeleton height={14} width={180} mb={18} />
        <Skeleton height={38} width="min(560px, 88%)" mb={14} />
        <Skeleton height={14} width="min(620px, 96%)" mb={8} />
        <Skeleton height={14} width="min(480px, 76%)" mb={22} />
        <Group gap="sm">
          <Skeleton height={40} width={132} radius="md" />
          <Skeleton height={40} width={120} radius="md" />
          <Skeleton height={40} width={132} radius="md" />
        </Group>
      </div>
      <CardGridSkeleton cards={6} />
      <div className="kf-home-grid" style={{ marginTop: 20 }}>
        <div className="kf-card kf-card--pad">
          <Skeleton height={18} width={120} mb={16} />
          <ListSkeleton rows={4} />
        </div>
        <div className="kf-card kf-card--pad">
          <Skeleton height={18} width={120} mb={16} />
          <Skeleton height={14} width="100%" mb={10} />
          <Skeleton height={14} width="86%" mb={10} />
          <Skeleton height={14} width="64%" />
        </div>
      </div>
    </div>
  );
}

function RecentImports({ overview }: { overview: OverviewStats }) {
  return (
    <section className="kf-card kf-card--pad" aria-labelledby="home-recent-imports">
      <div className="kf-card-head">
        <h2 id="home-recent-imports" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconCloudUpload size={17} />
          </span>
          最近导入
        </h2>
        <Link to="/library" className="kf-inline-link kf-small">
          全部资料
          <IconArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      {overview.recentDocuments.length === 0 ? (
        <EmptyState
          compact
          icon={<IconCloudUpload size={24} stroke={1.6} />}
          title="还没有导入资料"
          description="上传第一份资料后，它会出现在这里并自动进入解析与索引流程。"
          action={
            <Button component={Link} to="/library?upload=1" size="sm" leftSection={<IconCloudUpload size={15} />}>
              上传资料
            </Button>
          }
        />
      ) : (
        <div className="kf-doc-list">
          {overview.recentDocuments.map((doc) => (
            <Link key={doc.id} to={`/documents/${doc.id}`} className="kf-doc-row">
              <FileTypeIcon extension={doc.extension} />
              <span className="kf-doc-row-main">
                <span className="kf-doc-row-title kf-truncate">{doc.title}</span>
                <span className="kf-doc-row-meta kf-truncate">
                  {extensionMeta(doc.extension).label} · {formatBytes(doc.sizeBytes)} · {formatRelativeTime(doc.importedAt)}
                  {doc.folderName ? ` · ${doc.folderName}` : ''}
                </span>
              </span>
              <ProcessingBadge status={doc.processingStatus} tooltip={false} />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

function RecentlyUpdated({ overview }: { overview: OverviewStats }) {
  return (
    <section className="kf-card kf-card--pad" aria-labelledby="home-recently-updated">
      <div className="kf-card-head">
        <h2 id="home-recently-updated" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconHistory size={17} />
          </span>
          最近更新
        </h2>
        <span className="kf-tiny kf-muted">按更新时间排序</span>
      </div>
      {overview.recentlyUpdated.length === 0 ? (
        <EmptyState
          compact
          icon={<IconHistory size={24} stroke={1.6} />}
          title="暂无更新记录"
          description="重命名、移动、编辑归类或上传新版本后，资料会出现在这里。"
        />
      ) : (
        <ul className="kf-timeline">
          {overview.recentlyUpdated.map((item) => (
            <li key={item.id} className="kf-timeline-item">
              <span className="kf-timeline-dot" aria-hidden="true" />
              <Link to={`/documents/${item.id}`} className="kf-timeline-main">
                <span className="kf-timeline-title kf-truncate">{item.title}</span>
                <span className="kf-timeline-meta">{formatRelativeTime(item.updatedAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CategoryStats({ overview }: { overview: OverviewStats }) {
  const collections = overview.collections;
  const maxCount = Math.max(1, ...collections.map((item) => item.count));
  const sorted = [...collections].sort((a, b) => b.count - a.count);
  const visible = sorted.slice(0, 8);
  return (
    <section className="kf-card kf-card--pad" aria-labelledby="home-category-stats">
      <div className="kf-card-head">
        <h2 id="home-category-stats" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconFolders size={17} />
          </span>
          分类统计
        </h2>
        <Link to="/collections" className="kf-inline-link kf-small">
          管理分类
          <IconArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      {collections.length === 0 ? (
        <EmptyState
          compact
          icon={<IconFolders size={24} stroke={1.6} />}
          title="还没有分类数据"
          description="在知识分类中建立多级分类，资料归类后这里会显示分布。"
        />
      ) : (
        <ul className="kf-bars">
          {visible.map((item) => (
            <li key={item.id} className="kf-bar-row">
              <Link to={`/library?collectionId=${item.id}`} className="kf-bar-name kf-truncate" title={item.name}>
                {item.name}
              </Link>
              <span className="kf-bar-track" aria-hidden="true">
                <span
                  className="kf-bar-fill"
                  style={{ width: `${Math.max(3, Math.round((item.count / maxCount) * 100))}%` }}
                />
              </span>
              <span className="kf-bar-value kf-tnum">{item.count}</span>
            </li>
          ))}
        </ul>
      )}
      {sorted.length > visible.length ? (
        <div className="kf-tiny kf-muted" style={{ marginTop: 10 }}>
          另有 {sorted.length - visible.length} 个分类未显示，可在知识分类页查看全部。
        </div>
      ) : null}
    </section>
  );
}

function AssistantCard({
  overview,
  chatReady,
  chatModelLabel,
  embeddingModelLabel,
  needsConsent,
}: {
  overview: OverviewStats;
  chatReady: boolean;
  chatModelLabel: string | null;
  embeddingModelLabel: string | null;
  needsConsent: boolean;
}) {
  const chatConfigured = overview.ai.chatConfigured;
  const embeddingConfigured = overview.ai.embeddingConfigured;
  return (
    <section className="kf-ai-card" aria-labelledby="home-ai-title">
      <div className="kf-ai-card-deco" aria-hidden="true" />
      <div className="kf-eyebrow kf-ai-eyebrow">AI 知识助手</div>
      <h2 id="home-ai-title" className="kf-ai-title">
        问问你的知识库
      </h2>
      <p className="kf-ai-desc">
        基于你的资料检索并回答，每个结论都附带可点击的来源引用；事实与推断分开呈现，也支持选择多份资料进行对比。
      </p>
      <ul className="kf-ai-status-list">
        <li data-ok={chatConfigured}>
          <IconMessageCircle size={15} aria-hidden="true" />
          <span>对话模型</span>
          <strong>{chatConfigured ? (chatModelLabel ?? '已配置') : '未配置'}</strong>
        </li>
        <li data-ok={embeddingConfigured}>
          <IconSearch size={15} aria-hidden="true" />
          <span>向量检索</span>
          <strong>{embeddingConfigured ? (embeddingModelLabel ?? '已启用') : '未配置'}</strong>
        </li>
        <li data-ok={overview.ai.externalAiConsent}>
          <IconShieldLock size={15} aria-hidden="true" />
          <span>外部 AI 授权</span>
          <strong>{overview.ai.externalAiConsent ? '已开启' : '未开启'}</strong>
        </li>
      </ul>
      {needsConsent ? (
        <div className="kf-ai-warn" role="status">
          <IconAlertTriangle size={15} aria-hidden="true" />
          <span>
            对话模型为外部服务，需在设置中开启外部 AI 授权后才能调用。
            <Link to="/settings?tab=ai" className="kf-ai-warn-link">
              去开启
            </Link>
          </span>
        </div>
      ) : null}
      <Group gap="sm" mt="lg">
        {chatReady ? (
          <Button
            component={Link}
            to="/assistant"
            variant="white"
            color="jade"
            leftSection={<IconSparkles size={16} />}
          >
            开始提问
          </Button>
        ) : (
          <Button
            component={Link}
            to="/settings?tab=ai"
            variant="white"
            color="jade"
            leftSection={<IconSparkles size={16} />}
          >
            {chatConfigured ? '开启外部 AI 授权' : '配置 AI 模型'}
          </Button>
        )}
        <Button component={Link} to="/assistant" variant="subtle" className="kf-ai-secondary">
          查看对话
        </Button>
      </Group>
    </section>
  );
}

function ReviewEntry({ overview }: { overview: OverviewStats }) {
  const { cards } = overview;
  return (
    <section className="kf-card kf-card--pad" aria-labelledby="home-review-title">
      <div className="kf-card-head">
        <h2 id="home-review-title" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconCards size={17} />
          </span>
          学习与复习
        </h2>
        <Badge color={cards.dueToday > 0 ? 'orange' : 'gray'} variant="light" tt="none" radius="sm">
          {cards.dueToday > 0 ? `${cards.dueToday} 张待复习` : '今日无到期'}
        </Badge>
      </div>
      {cards.total === 0 ? (
        <EmptyState
          compact
          icon={<IconCards size={24} stroke={1.6} />}
          title="还没有复习卡片"
          description="配置 AI 后，处理资料时会自动生成知识卡片；也可以在学习与复习中手动创建。"
          action={
            <Button component={Link} to="/review?tab=cards" size="sm" variant="light" leftSection={<IconCards size={15} />}>
              打开卡片库
            </Button>
          }
        />
      ) : (
        <>
          <div className="kf-review-metrics">
            <div className="kf-review-metric">
              <span className="kf-review-metric-value" style={{ color: cards.dueToday > 0 ? 'var(--kf-amber-ink)' : undefined }}>
                {cards.dueToday}
              </span>
              <span className="kf-review-metric-label">今日待复习</span>
            </div>
            <div className="kf-review-metric">
              <span className="kf-review-metric-value">{cards.reviewedToday}</span>
              <span className="kf-review-metric-label">今日已复习</span>
            </div>
            <div className="kf-review-metric">
              <span className="kf-review-metric-value">{cards.total}</span>
              <span className="kf-review-metric-label">卡片总数</span>
            </div>
          </div>
          <Group gap="sm">
            <Button
              component={Link}
              to="/review"
              leftSection={<IconCards size={16} />}
              color={cards.dueToday > 0 ? 'jade' : 'gray'}
              variant={cards.dueToday > 0 ? 'filled' : 'light'}
            >
              {cards.dueToday > 0 ? '开始复习' : '查看复习'}
            </Button>
            <Button component={Link} to="/review?tab=cards" variant="subtle" size="sm">
              卡片库
            </Button>
          </Group>
        </>
      )}
    </section>
  );
}

function PendingAndTasks({ overview }: { overview: OverviewStats }) {
  const readyPct =
    overview.documents.total > 0
      ? Math.round((overview.documents.ready / overview.documents.total) * 100)
      : 0;
  return (
    <section className="kf-card kf-card--pad" aria-labelledby="home-pending-title">
      <div className="kf-card-head">
        <h2 id="home-pending-title" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconInbox size={17} />
          </span>
          待整理与任务
        </h2>
        <Link to="/settings?tab=jobs" className="kf-inline-link kf-small">
          任务队列
          <IconArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      <div className="kf-pending-row">
        <div className="kf-pending-count">
          <span className="kf-pending-num">{overview.documents.pendingOrganize}</span>
          <span className="kf-tiny kf-muted">份资料待整理</span>
        </div>
        <div className="kf-grow">
          <div className="kf-between kf-tiny kf-muted" style={{ marginBottom: 5 }}>
            <span>资料就绪率</span>
            <span className="kf-tnum">
              {overview.documents.ready} / {overview.documents.total}
            </span>
          </div>
          <Progress value={readyPct} color="jade" size="sm" radius="xl" aria-label={`资料就绪率 ${readyPct}%`} />
        </div>
      </div>
      <p className="kf-tiny kf-muted" style={{ marginTop: 10 }}>
        待整理 = 处理未完成、尚未确认分类，或 AI 分析待完成 / 失败。处理与归类完成后会回到 0。
      </p>
      <div className="kf-task-chips">
        <span className="kf-task-chip">
          <IconActivity size={14} aria-hidden="true" /> 排队 {overview.tasks.queued}
        </span>
        <span className="kf-task-chip">
          运行中 {overview.tasks.running}
        </span>
        <span className="kf-task-chip" data-tone={overview.tasks.failed > 0 ? 'danger' : undefined}>
          失败 {overview.tasks.failed}
        </span>
        <Link to="/library" className="kf-inline-link kf-small" style={{ marginLeft: 'auto' }}>
          查看资料
          <IconArrowRight size={13} aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}

function RecentSearches({ overview }: { overview: OverviewStats }) {
  return (
    <section className="kf-card kf-card--pad" aria-labelledby="home-recent-searches">
      <div className="kf-card-head">
        <h2 id="home-recent-searches" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconSearch size={17} />
          </span>
          最近搜索
        </h2>
        <Link to="/search" className="kf-inline-link kf-small">
          搜索历史
          <IconArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      {overview.recentSearches.length === 0 ? (
        <EmptyState
          compact
          icon={<IconSearch size={24} stroke={1.6} />}
          title="还没有搜索记录"
          description="搜索只记录查询词与模式，不保存结果内容。"
          action={
            <Button component={Link} to="/search" size="sm" variant="light" leftSection={<IconSearch size={15} />}>
              去搜索
            </Button>
          }
        />
      ) : (
        <ul className="kf-search-history">
          {overview.recentSearches.slice(0, 6).map((item) => {
            const mode = SEARCH_MODE_META[item.mode as SearchMode];
            return (
              <li key={item.id}>
                <Link
                  to={`/search?q=${encodeURIComponent(item.query)}&mode=${encodeURIComponent(item.mode)}`}
                  className="kf-search-history-item"
                >
                  <IconSearch size={15} aria-hidden="true" />
                  <span className="kf-search-history-query kf-truncate">{item.query}</span>
                  <span className="kf-pill kf-pill--gray">{mode?.label ?? item.mode}</span>
                  <span className="kf-tiny kf-muted kf-nowrap">{formatRelativeTime(item.createdAt)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 知识库首页 — real dashboard data from GET /api/stats/overview. */
export function HomePage() {
  const auth = useAuth();
  const overviewQuery = useQuery({ queryKey: ['stats', 'overview'], queryFn: statsApi.overview });
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: modelsApi.list, staleTime: 60_000 });

  if (overviewQuery.isPending) return <HomeSkeleton />;
  if (overviewQuery.isError) {
    return (
      <div className="kf-page kf-home">
        <div className="kf-card" style={{ padding: 12 }}>
          <ErrorState
            error={overviewQuery.error}
            title="首页数据加载失败"
            onRetry={() => void overviewQuery.refetch()}
          />
        </div>
      </div>
    );
  }

  const overview = overviewQuery.data;
  const models = modelsQuery.data?.items ?? [];
  const enabledModels = models.filter((model) => model.enabled);
  const defaultChat =
    enabledModels.find((model) => model.role === 'chat' && model.isDefault) ??
    enabledModels.find((model) => model.role === 'chat');
  const defaultEmbedding =
    enabledModels.find((model) => model.role === 'embedding' && model.isDefault) ??
    enabledModels.find((model) => model.role === 'embedding');
  const chatConfigured = overview.ai.chatConfigured;
  const embeddingConfigured = overview.ai.embeddingConfigured;
  const needsConsent = Boolean(defaultChat?.isExternal) && !overview.ai.externalAiConsent;
  const chatReady = chatConfigured && !needsConsent;
  const chatModelLabel = defaultChat?.label ?? defaultChat?.model ?? null;
  const embeddingModelLabel = defaultEmbedding?.label ?? overview.ai.embeddingModel ?? null;
  const username = auth.user?.username ?? '朋友';
  const now = new Date();
  const greet = greetingFor(now.getHours());
  const total = overview.documents.total;
  const readyPct = total > 0 ? Math.round((overview.documents.ready / total) * 100) : 0;
  const categorized = overview.collections.filter((item) => item.count > 0).length;

  const hints: Hint[] = [];
  if (!chatConfigured) {
    hints.push({
      color: 'blue',
      icon: <IconSparkles size={18} />,
      title: '尚未配置对话模型',
      text: 'AI 知识助手、自动摘要与知识提取暂不可用；资料管理、关键词搜索、知识图谱的手动维护与复习卡片仍可正常使用。',
      to: '/settings?tab=ai',
      action: '配置对话模型',
    });
  }
  if (!embeddingConfigured) {
    hints.push({
      color: 'blue',
      icon: <IconSearch size={18} />,
      title: '未配置 Embedding 模型',
      text: '语义搜索不可用，混合检索会自动退化为关键词检索。可在设置中添加本地模型、Ollama 或 OpenAI 兼容的 Embedding 服务。',
      to: '/settings?tab=ai',
      action: '配置 Embedding',
    });
  }
  if (needsConsent) {
    hints.push({
      color: 'orange',
      icon: <IconShieldLock size={18} />,
      title: '外部 AI 调用尚未授权',
      text: '当前默认对话模型是外部服务。开启外部 AI 授权后才会调用模型，且只发送检索到的文本片段，不发送原件。',
      to: '/settings?tab=ai',
      action: '查看授权设置',
    });
  }

  const statCards: StatCardProps[] = [
    {
      icon: IconFolders,
      label: '资料总数',
      value: overview.documents.total,
      sub: `就绪 ${overview.documents.ready} · 处理中 ${overview.documents.processing} · 失败 ${overview.documents.failed}`,
      to: '/library',
      tone: 'jade',
    },
    {
      icon: IconAdjustments,
      label: '待整理',
      value: overview.documents.pendingOrganize,
      sub: '处理未完成、未归类或 AI 待分析',
      to: '/library',
      tone: overview.documents.pendingOrganize > 0 ? 'amber' : 'gray',
    },
    {
      icon: IconCards,
      label: '知识卡片',
      value: overview.cards.total,
      sub: `今日到期 ${overview.cards.dueToday} · 今日已复习 ${overview.cards.reviewedToday}`,
      to: '/review',
      tone: 'violet',
    },
    {
      icon: IconDatabase,
      label: '存储占用',
      value: formatBytes(overview.storage.usedBytes),
      sub: `存储驱动 ${overview.storage.driver}`,
      to: '/settings?tab=health',
      tone: 'blue',
    },
    {
      icon: IconSparkles,
      label: 'AI 能力',
      value: chatConfigured && embeddingConfigured ? '已就绪' : chatConfigured ? '仅对话' : embeddingConfigured ? '仅向量' : '未配置',
      sub: chatConfigured
        ? `对话：${chatModelLabel ?? '已配置'}`
        : embeddingConfigured
          ? `向量：${embeddingModelLabel ?? '已启用'}`
          : '前往设置配置模型',
      to: '/settings?tab=ai',
      tone: chatConfigured || embeddingConfigured ? 'jade' : 'amber',
    },
    {
      icon: IconActivity,
      label: '任务队列',
      value: overview.tasks.queued + overview.tasks.running,
      sub: `排队 ${overview.tasks.queued} · 运行 ${overview.tasks.running} · 失败 ${overview.tasks.failed}`,
      to: '/settings?tab=jobs',
      tone: overview.tasks.failed > 0 ? 'red' : 'gray',
    },
  ];

  return (
    <div className="kf-page kf-home">
      <section className="kf-home-hero kf-rise" aria-labelledby="home-hero-title">
        <div className="kf-home-hero-main">
          <div className="kf-home-hero-eyebrow">
            <span className="kf-dot" aria-hidden="true" />
            {greet}，{username} · {todayText()}
          </div>
          <h1 id="home-hero-title" className="kf-home-hero-title">
            把读过的，变成<em>用得上的</em>。
          </h1>
          <p className="kf-home-hero-lede">
            资料、检索、问答、图谱与复习，都在你的私有知识中枢里。所有原件与索引只保存在这台服务器上；AI 能力由你配置，外部调用由你授权。
          </p>
          <div className="kf-home-hero-actions">
            <Button
              component={Link}
              to="/library?upload=1"
              variant="white"
              color="jade"
              leftSection={<IconCloudUpload size={17} />}
              size="md"
            >
              上传资料
            </Button>
            <Button
              component={Link}
              to="/search"
              variant="default"
              leftSection={<IconSearch size={16} />}
              size="md"
              className="kf-home-hero-ghost"
            >
              智能搜索
            </Button>
            <Button
              component={Link}
              to="/assistant"
              variant="default"
              leftSection={<IconSparkles size={16} />}
              size="md"
              className="kf-home-hero-ghost"
            >
              问 AI 助手
            </Button>
            {overview.cards.dueToday > 0 ? (
              <Button
                component={Link}
                to="/review"
                variant="default"
                leftSection={<IconCards size={16} />}
                size="md"
                className="kf-home-hero-ghost"
              >
                开始复习 · {overview.cards.dueToday}
              </Button>
            ) : null}
          </div>
        </div>

        <aside className="kf-home-pulse" aria-label="知识库状态概览">
          <div
            className="kf-home-pulse-ring"
            style={{
              background: `conic-gradient(var(--kf-jade) ${readyPct * 3.6}deg, var(--kf-border-strong) 0deg)`,
            }}
            role="img"
            aria-label={`资料就绪率 ${readyPct}%`}
          >
            <div className="kf-home-pulse-hole">
              <span className="kf-home-pulse-num">{readyPct}%</span>
              <span className="kf-home-pulse-label">资料已就绪</span>
            </div>
          </div>
          <div className="kf-home-pulse-info">
            <div className="kf-home-pulse-title">知识库状态</div>
            <ul>
              <li>
                <span className="kf-dot" data-on={chatConfigured} aria-hidden="true" />
                对话模型
                <strong>{chatConfigured ? '已配置' : '未配置'}</strong>
              </li>
              <li>
                <span className="kf-dot" data-on={embeddingConfigured} aria-hidden="true" />
                向量检索
                <strong>{embeddingConfigured ? '已启用' : '未配置'}</strong>
              </li>
              <li>
                <span className="kf-dot" data-on={overview.ai.externalAiConsent} aria-hidden="true" />
                外部 AI
                <strong>{overview.ai.externalAiConsent ? '已授权' : '未授权'}</strong>
              </li>
              <li>
                <span className="kf-dot" data-on={overview.documents.pendingOrganize === 0} aria-hidden="true" />
                待整理
                <strong>{overview.documents.pendingOrganize} 份</strong>
              </li>
            </ul>
            <div className="kf-home-pulse-foot">
              已归类至 {categorized} 个分类 · 知识卡片 {overview.cards.total} 张
            </div>
          </div>
        </aside>
      </section>

      <AiHints hints={hints} />

      {total === 0 ? <Onboarding /> : null}

      <section aria-label="知识库关键指标" className="kf-home-stats">
        <div className="kf-stat-grid">
          {statCards.map((card) => (
            <StatCard key={card.label} {...card} />
          ))}
        </div>
      </section>

      <div className="kf-home-grid">
        <div className="kf-home-col kf-home-col--main">
          <RecentImports overview={overview} />
          <RecentlyUpdated overview={overview} />
          <CategoryStats overview={overview} />
        </div>
        <div className="kf-home-col kf-home-col--side">
          <AssistantCard
            overview={overview}
            chatReady={chatReady}
            chatModelLabel={chatModelLabel}
            embeddingModelLabel={embeddingModelLabel}
            needsConsent={needsConsent}
          />
          <ReviewEntry overview={overview} />
          <PendingAndTasks overview={overview} />
          <RecentSearches overview={overview} />
        </div>
      </div>
    </div>
  );
}
