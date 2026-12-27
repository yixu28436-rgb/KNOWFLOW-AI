import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  SegmentedControl,
  Select,
  Skeleton,
  TextInput,
} from '@mantine/core';
import {
  IconBulb,
  IconExternalLink,
  IconFileSearch,
  IconHistory,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { collectionsApi, searchApi, settingsApi, statsApi, tagsApi } from '../api/endpoints';
import { isApiError } from '../api/client';
import type { SearchMode, SearchResult } from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';
import { FileTypeIcon } from '../components/FileTypeIcon';
import { HighlightText } from '../components/HighlightText';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import {
  clampPercent,
  formatDateTime,
  formatLocator,
  formatRelevance,
  formatRelativeTime,
} from '../lib/format';
import {
  DOCUMENT_TYPE_OPTIONS,
  extensionMeta,
  MATCHED_BY_LABEL,
  SEARCH_MODE_META,
} from '../lib/labels';
import { notifySuccess } from '../lib/notify';
import { QK } from '../lib/query';
import { documentPreviewPath } from '../lib/routes';
import { buildTree, compareCollections, flattenTree } from '../lib/tree';

interface SearchFormState {
  q: string;
  mode: SearchMode;
  type: string;
  collectionId: string;
  tagId: string;
  from: string;
  to: string;
}

function normalizeMode(value: string | null | undefined): SearchMode {
  return value === 'keyword' || value === 'semantic' || value === 'hybrid' ? value : 'hybrid';
}

/** Local start-of-day → ISO datetime (filters compare against importedAt). */
function dayStartIso(date: string): string | undefined {
  if (!date) return undefined;
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function dayEndIso(date: string): string | undefined {
  if (!date) return undefined;
  const parsed = new Date(`${date}T23:59:59.999`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

interface ResultCardProps {
  result: SearchResult;
  query: string;
  onOpen: () => void;
}

function ResultCard({ result, query, onOpen }: ResultCardProps) {
  const locatorText = formatLocator(result.locator);
  const percent = clampPercent(result.relevance);
  return (
    <article className="kf-card kf-result-card">
      <FileTypeIcon extension={result.extension} size="md" />
      <div className="kf-result-main">
        <div className="kf-result-title-row">
          <button type="button" className="kf-result-title" onClick={onOpen} title={result.title}>
            <HighlightText text={result.title} query={query} />
          </button>
          <span className="kf-pill kf-pill--jade">{MATCHED_BY_LABEL[result.matchedBy] ?? result.matchedBy}</span>
        </div>
        <p className="kf-result-snippet kf-clamp-2">
          <HighlightText text={result.snippet} query={query} />
        </p>
        <div className="kf-result-meta">
          <span className="kf-result-file">
            <FileTypeIcon extension={result.extension} size="sm" />
            <span className="kf-truncate" title={result.originalFilename}>
              {result.originalFilename}
            </span>
          </span>
          {locatorText ? (
            <span className="kf-pill kf-pill--gray kf-result-locator">
              <IconFileSearch size={12} aria-hidden="true" />
              {locatorText}
            </span>
          ) : null}
          <span
            className="kf-result-relevance"
            title={`相关度 ${formatRelevance(result.relevance)}`}
            aria-label={`相关度 ${percent}%`}
          >
            <span className="kf-result-relevance-track" aria-hidden="true">
              <span className="kf-result-relevance-fill" style={{ width: `${Math.max(4, percent)}%` }} />
            </span>
            <span className="kf-tnum">{percent}%</span>
          </span>
          <span title={formatDateTime(result.updatedAt)}>更新于 {formatRelativeTime(result.updatedAt)}</span>
        </div>
      </div>
      <Button
        className="kf-result-open"
        variant="light"
        size="sm"
        leftSection={<IconExternalLink size={14} />}
        onClick={onOpen}
        aria-label={`打开「${result.title}」原文`}
      >
        打开原文
      </Button>
    </article>
  );
}

/**
 * 智能搜索 — keyword / semantic / hybrid retrieval with filters, source
 * locators, recent searches and graceful NO_EMBEDDING_MODEL handling.
 * State is URL-driven (?q=&mode=&type=&collectionId=&tagId=&from=&to=) so
 * dashboard recents and browser history work.
 */
export function SearchPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const appliedQ = (searchParams.get('q') ?? '').trim();
  const appliedMode = normalizeMode(searchParams.get('mode'));
  const appliedType = searchParams.get('type') ?? '';
  const appliedCollectionId = searchParams.get('collectionId') ?? '';
  const appliedTagId = searchParams.get('tagId') ?? '';
  const appliedFrom = searchParams.get('from') ?? '';
  const appliedTo = searchParams.get('to') ?? '';

  const [form, setForm] = useState<SearchFormState>({
    q: appliedQ,
    mode: appliedMode,
    type: appliedType,
    collectionId: appliedCollectionId,
    tagId: appliedTagId,
    from: appliedFrom,
    to: appliedTo,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [limit, setLimit] = useState(20);
  const [clearOpen, setClearOpen] = useState(false);

  // Keep the form in sync when the URL changes (history, back/forward, links).
  useEffect(() => {
    setForm({
      q: appliedQ,
      mode: appliedMode,
      type: appliedType,
      collectionId: appliedCollectionId,
      tagId: appliedTagId,
      from: appliedFrom,
      to: appliedTo,
    });
    setFormError(null);
  }, [appliedQ, appliedMode, appliedType, appliedCollectionId, appliedTagId, appliedFrom, appliedTo]);

  const searchQuery = useQuery({
    queryKey: [
      'search',
      {
        q: appliedQ,
        mode: appliedMode,
        type: appliedType,
        collectionId: appliedCollectionId,
        tagId: appliedTagId,
        from: appliedFrom,
        to: appliedTo,
        limit,
        nonce,
      },
    ],
    queryFn: () =>
      searchApi.search({
        q: appliedQ,
        mode: appliedMode,
        type: appliedType || undefined,
        collectionId: appliedCollectionId || undefined,
        tagId: appliedTagId || undefined,
        from: dayStartIso(appliedFrom),
        to: dayEndIso(appliedTo),
        limit,
        offset: 0,
      }),
    enabled: appliedQ.length > 0,
    retry: false,
  });

  const historyQuery = useQuery({
    queryKey: QK.searchHistory,
    queryFn: () => searchApi.history(10),
    staleTime: 5_000,
  });
  const collectionsQuery = useQuery({ queryKey: QK.collections, queryFn: collectionsApi.list });
  const tagsQuery = useQuery({ queryKey: QK.tags, queryFn: tagsApi.list });
  const overviewQuery = useQuery({ queryKey: QK.overview, queryFn: statsApi.overview, staleTime: 60_000 });
  const settingsQuery = useQuery({ queryKey: QK.settings, queryFn: settingsApi.get, staleTime: 60_000 });

  // Refresh recent searches after every successful search.
  useEffect(() => {
    if (searchQuery.data) {
      void queryClient.invalidateQueries({ queryKey: QK.searchHistory });
    }
  }, [searchQuery.data, queryClient]);

  const collections = collectionsQuery.data?.items ?? [];
  const collectionOptions = flattenTree(
    buildTree(collections, { compare: compareCollections }),
  ).map(({ node, depth }) => ({ value: node.id, label: `${'　'.repeat(depth)}${node.name}` }));
  const tagOptions = (tagsQuery.data?.items ?? []).map((tag) => ({ value: tag.id, label: tag.name }));

  const embeddingConfigured = overviewQuery.data?.ai.embeddingConfigured ?? true;
  const appliedHasFilters = Boolean(appliedType || appliedCollectionId || appliedTagId || appliedFrom || appliedTo);
  const formHasFilters = Boolean(form.type || form.collectionId || form.tagId || form.from || form.to);

  const updateUrl = (next: SearchFormState, options: { replace?: boolean } = {}): void => {
    const params = new URLSearchParams();
    const trimmed = next.q.trim();
    if (trimmed) params.set('q', trimmed);
    params.set('mode', next.mode);
    if (next.type) params.set('type', next.type);
    if (next.collectionId) params.set('collectionId', next.collectionId);
    if (next.tagId) params.set('tagId', next.tagId);
    if (next.from) params.set('from', next.from);
    if (next.to) params.set('to', next.to);
    setSearchParams(params, { replace: options.replace ?? false });
  };

  const runSearch = (overrides: Partial<SearchFormState> = {}, replace = false): void => {
    const next = { ...form, ...overrides };
    const trimmed = next.q.trim();
    if (!trimmed) {
      setFormError('请输入关键词或问题后再搜索。');
      return;
    }
    setFormError(null);
    setForm(next);
    setLimit(20);
    setNonce((value) => value + 1);
    updateUrl(next, { replace });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    runSearch();
  };

  const handleModeChange = (value: SearchMode): void => {
    if (appliedQ) runSearch({ mode: value });
    else setForm((prev) => ({ ...prev, mode: value }));
  };

  const resetFilters = (): void => {
    const cleared: Partial<SearchFormState> = { type: '', collectionId: '', tagId: '', from: '', to: '' };
    if (appliedQ) runSearch(cleared);
    else {
      setForm((prev) => ({ ...prev, ...cleared }));
      setFormError(null);
    }
  };

  const clearHistory = async (): Promise<void> => {
    await searchApi.clearHistory();
    await queryClient.invalidateQueries({ queryKey: QK.searchHistory });
    notifySuccess('搜索历史已清除', '已清除');
  };

  const openResult = (result: SearchResult): void => {
    navigate(
      documentPreviewPath(result.documentId, {
        tab: 'preview',
        chunkId: result.chunkId,
        page: result.locator?.page,
      }),
    );
  };

  const history = historyQuery.data?.items ?? [];
  const data = searchQuery.data;
  const error = searchQuery.error;
  const errorCode = isApiError(error) ? error.code : null;
  const noEmbedding = errorCode === 'NO_EMBEDDING_MODEL';
  const fallbackMode: SearchMode = appliedMode === 'semantic' ? 'hybrid' : 'keyword';
  const fallbackLabel = fallbackMode === 'hybrid' ? '混合检索' : '关键词检索';
  const currentModeMeta = SEARCH_MODE_META[appliedMode];
  const maxUploadHint = settingsQuery.data
    ? `单文件上限 ${settingsQuery.data.maxUploadMb} MB`
    : null;

  return (
    <div className="kf-page kf-search-page">
      <PageHeader
        eyebrow="智能洞察 · 智能搜索"
        title="智能搜索"
        description={
          <>
            在全部资料中查找：关键词、语义与混合检索，支持类型、分类、标签与导入日期筛选。
            每条结果都会说明命中原因与相关度；点击即可打开原文预览并定位到页码或文本片段。
          </>
        }
        actions={
          embeddingConfigured ? (
            <span className="kf-pill kf-pill--jade">
              <IconSparkles size={13} aria-hidden="true" />
              语义检索已启用
            </span>
          ) : (
            <Button
              component={Link}
              to="/settings?tab=ai"
              variant="light"
              leftSection={<IconSettings size={16} />}
            >
              配置 Embedding 模型
            </Button>
          )
        }
      />

      <div className="kf-search-layout">
        <div className="kf-search-main">
          <section className="kf-card kf-card--pad kf-search-panel" aria-label="搜索条件">
            <form onSubmit={handleSubmit} noValidate data-testid="search-form">
              <div className="kf-search-bar">
                <TextInput
                  id="kf-search-input"
                  size="lg"
                  className="kf-search-input"
                  aria-label="搜索关键词或问题"
                  placeholder="输入关键词或自然语言问题，例如「ETF 的资产配置原则」"
                  leftSection={<IconSearch size={18} />}
                  rightSection={
                    form.q ? (
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        size="sm"
                        aria-label="清空搜索框"
                        onClick={() => setForm((prev) => ({ ...prev, q: '' }))}
                      >
                        <IconX size={14} />
                      </ActionIcon>
                    ) : undefined
                  }
                  value={form.q}
                  onChange={(event) => {
                    // React 19 may run the functional updater after the handler
                    // returns (currentTarget is null by then) — capture the value first.
                    const value = event.currentTarget.value;
                    setForm((prev) => ({ ...prev, q: value }));
                    if (formError) setFormError(null);
                  }}
                  error={formError ?? undefined}
                  autoComplete="off"
                  autoFocus={!appliedQ}
                  data-testid="search-input"
                />
                <Button
                  type="submit"
                  size="lg"
                  leftSection={<IconSearch size={17} />}
                  data-testid="search-submit"
                >
                  搜索
                </Button>
              </div>

              <div className="kf-search-mode-row">
                <SegmentedControl
                  aria-label="检索模式"
                  value={form.mode}
                  onChange={(value) => handleModeChange(normalizeMode(value))}
                  data={[
                    { value: 'hybrid', label: '混合检索' },
                    { value: 'semantic', label: '语义检索' },
                    { value: 'keyword', label: '关键词检索' },
                  ]}
                />
                <span className="kf-search-mode-desc">{SEARCH_MODE_META[form.mode].description}</span>
              </div>

              <div className="kf-search-filters">
                <Select
                  label="资料类型"
                  placeholder="全部类型"
                  data={DOCUMENT_TYPE_OPTIONS}
                  value={form.type || null}
                  onChange={(value) => setForm((prev) => ({ ...prev, type: value ?? '' }))}
                  clearable
                  searchable
                  nothingFoundMessage="没有匹配的类型"
                  comboboxProps={{ withinPortal: true }}
                />
                <Select
                  label="知识分类"
                  placeholder="全部分类"
                  data={collectionOptions}
                  value={form.collectionId || null}
                  onChange={(value) => setForm((prev) => ({ ...prev, collectionId: value ?? '' }))}
                  clearable
                  searchable
                  nothingFoundMessage="没有匹配的分类"
                  comboboxProps={{ withinPortal: true }}
                />
                <Select
                  label="标签"
                  placeholder="全部标签"
                  data={tagOptions}
                  value={form.tagId || null}
                  onChange={(value) => setForm((prev) => ({ ...prev, tagId: value ?? '' }))}
                  clearable
                  searchable
                  nothingFoundMessage="没有匹配的标签"
                  comboboxProps={{ withinPortal: true }}
                />
                <TextInput
                  type="date"
                  label="导入日期（起）"
                  value={form.from}
                  max={form.to || undefined}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setForm((prev) => ({ ...prev, from: value }));
                  }}
                />
                <TextInput
                  type="date"
                  label="导入日期（止）"
                  value={form.to}
                  min={form.from || undefined}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setForm((prev) => ({ ...prev, to: value }));
                  }}
                />
              </div>

              {formHasFilters ? (
                <div className="kf-search-filter-actions">
                  <Button type="button" variant="subtle" size="sm" color="gray" onClick={resetFilters}>
                    重置筛选条件
                  </Button>
                  <span className="kf-tiny kf-muted">筛选条件在点击「搜索」后生效</span>
                </div>
              ) : null}
            </form>
          </section>

          {!embeddingConfigured ? (
            <Alert
              className="kf-search-hint"
              color="blue"
              variant="light"
              icon={<IconBulb size={18} />}
              title="当前未配置 Embedding 模型"
            >
              语义检索不可用；混合检索会自动退化为关键词检索，结果中的「命中方式」会如实显示。配置本地或外部
              Embedding 模型后可启用语义与混合检索。
              <Link to="/settings?tab=ai" className="kf-inline-link kf-small" style={{ marginLeft: 6 }}>
                去配置
              </Link>
            </Alert>
          ) : null}

          {!appliedQ ? (
            <div className="kf-card kf-search-empty">
              <EmptyState
                icon={<IconFileSearch size={26} stroke={1.6} />}
                title="从一个关键词或问题开始"
                description="关键词模式不依赖 Embedding 模型；语义与混合模式在配置 Embedding 后效果更佳。搜索历史只记录查询词、检索模式与时间，不保存结果内容。"
                action={
                  !embeddingConfigured ? (
                    <Button
                      component={Link}
                      to="/settings?tab=ai"
                      variant="light"
                      leftSection={<IconSettings size={15} />}
                    >
                      配置 Embedding 模型以启用语义检索
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : searchQuery.isPending ? (
            <div className="kf-card kf-card--pad" aria-busy="true">
              <ListSkeleton rows={3} />
            </div>
          ) : searchQuery.isError ? (
            noEmbedding ? (
              <Alert
                color="orange"
                variant="light"
                icon={<IconBulb size={18} />}
                title="未配置 Embedding 模型，无法执行语义检索"
                role="alert"
              >
                <div style={{ lineHeight: 1.7 }}>
                  语义检索需要可用的 Embedding 模型。你可以先切换到{fallbackLabel}
                  ，或在系统设置中配置 Embedding 模型后重试。
                </div>
                <Group gap="sm" mt="sm">
                  <Button
                    size="sm"
                    variant="light"
                    leftSection={<IconSearch size={14} />}
                    onClick={() => runSearch({ mode: fallbackMode })}
                  >
                    改用{fallbackLabel}
                  </Button>
                  <Button
                    component={Link}
                    to="/settings?tab=ai"
                    size="sm"
                    variant="default"
                    leftSection={<IconSettings size={14} />}
                  >
                    配置 Embedding 模型
                  </Button>
                </Group>
              </Alert>
            ) : (
              <div className="kf-card" style={{ padding: 8 }}>
                <ErrorState
                  error={error}
                  title="搜索失败"
                  onRetry={() => void searchQuery.refetch()}
                />
              </div>
            )
          ) : data ? (
            <>
              <div className="kf-search-results-head" role="status" aria-live="polite">
                <span>
                  找到 <strong>{data.total}</strong> 条结果 · 用时 {data.tookMs} ms · 检索模式：
                  {SEARCH_MODE_META[appliedMode].label}
                  {normalizeMode(data.mode ?? appliedMode) !== appliedMode
                    ? `（Embedding 不可用，已回退为${SEARCH_MODE_META[normalizeMode(data.mode ?? appliedMode)].label}检索）`
                    : ''}
                  {appliedHasFilters ? ' · 已应用筛选' : ''}
                </span>
                <span>
                  {data.results.length > 0
                    ? `显示第 1–${data.results.length} 条`
                    : '没有匹配结果'}
                </span>
              </div>

              {data.results.length === 0 ? (
                <div className="kf-card">
                  <EmptyState
                    icon={<IconSearch size={26} stroke={1.6} />}
                    title="没有找到相关内容"
                    description={
                      appliedMode === 'semantic'
                        ? '语义检索没有找到相近内容。可以换一种问法、放宽筛选条件，或改用混合 / 关键词模式再试。'
                        : '可以尝试缩短关键词、换用同义表达、切换到语义或混合模式，或清除部分类型、分类、标签与日期筛选。'
                    }
                    action={
                      <Group gap="sm">
                        {appliedMode !== 'hybrid' ? (
                          <Button variant="light" onClick={() => runSearch({ mode: 'hybrid' })}>
                            改用混合检索
                          </Button>
                        ) : null}
                        {appliedHasFilters ? (
                          <Button variant="default" onClick={resetFilters}>
                            清除筛选条件
                          </Button>
                        ) : null}
                      </Group>
                    }
                  />
                </div>
              ) : (
                <>
                  <ol className="kf-result-list" aria-label="搜索结果">
                    {data.results.map((result) => (
                      <li key={`${result.documentId}-${result.chunkId ?? 'doc'}-${result.matchedBy}`}>
                        <ResultCard result={result} query={appliedQ} onOpen={() => openResult(result)} />
                      </li>
                    ))}
                  </ol>
                  {data.total > data.results.length ? (
                    <div className="kf-search-more">
                      <span className="kf-tiny kf-muted">
                        当前显示前 {data.results.length} 条，共 {data.total} 条。
                        {limit >= 50
                          ? '结果较多，请缩小关键词范围或添加筛选条件。'
                          : '可继续加载更多（每次最多显示 50 条）。'}
                      </span>
                      {limit < 50 ? (
                        <Button
                          variant="light"
                          size="sm"
                          onClick={() => setLimit(50)}
                        >
                          显示更多结果
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </>
          ) : null}
        </div>

        <aside className="kf-search-aside" aria-label="搜索历史与提示">
          <section className="kf-card kf-card--pad kf-search-aside-card" aria-labelledby="search-history-title">
            <div className="kf-card-head">
              <h2 id="search-history-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconHistory size={17} />
                </span>
                最近搜索
              </h2>
              {history.length > 0 ? (
                <Button
                  size="xs"
                  variant="subtle"
                  color="gray"
                  leftSection={<IconTrash size={14} />}
                  onClick={() => setClearOpen(true)}
                  data-testid="clear-search-history"
                >
                  清除
                </Button>
              ) : null}
            </div>
            {historyQuery.isPending ? (
              <div aria-hidden="true">
                <Skeleton height={14} width="80%" mb={10} />
                <Skeleton height={14} width="62%" mb={10} />
                <Skeleton height={14} width="72%" />
              </div>
            ) : historyQuery.isError ? (
              <ErrorState compact error={historyQuery.error} onRetry={() => void historyQuery.refetch()} />
            ) : history.length === 0 ? (
              <p className="kf-tiny kf-muted" style={{ lineHeight: 1.7 }}>
                还没有搜索记录。每次搜索只会保存查询词、检索模式与时间，不会保存结果内容。
              </p>
            ) : (
              <ul className="kf-history-list">
                {history.map((item) => {
                  const mode = normalizeMode(item.mode);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="kf-history-item"
                        onClick={() =>
                          runSearch({
                            q: item.query,
                            mode,
                            type: '',
                            collectionId: '',
                            tagId: '',
                            from: '',
                            to: '',
                          })
                        }
                        aria-label={`重新搜索：${item.query}（${SEARCH_MODE_META[mode].label}）`}
                        title={`${item.query} · ${SEARCH_MODE_META[mode].label} · ${formatDateTime(item.createdAt)}`}
                      >
                        <IconSearch size={14} aria-hidden="true" />
                        <span className="kf-history-query kf-truncate">{item.query}</span>
                        <span className="kf-pill kf-pill--gray">{SEARCH_MODE_META[mode].label}</span>
                        <span className="kf-tiny kf-muted kf-history-time">
                          {formatRelativeTime(item.createdAt)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="kf-card kf-card--pad kf-search-aside-card" aria-labelledby="search-tips-title">
            <div className="kf-card-head">
              <h2 id="search-tips-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconBulb size={17} />
                </span>
                检索提示
              </h2>
            </div>
            <ul className="kf-search-tip-list">
              <li>
                <IconSparkles size={14} aria-hidden="true" />
                <span>
                  <strong>关键词</strong>：匹配标题、文件名与正文片段，不依赖 Embedding 模型。
                </span>
              </li>
              <li>
                <IconSparkles size={14} aria-hidden="true" />
                <span>
                  <strong>语义</strong>：用向量理解相近含义；需要可用的 Embedding 模型，否则会提示错误。
                </span>
              </li>
              <li>
                <IconSparkles size={14} aria-hidden="true" />
                <span>
                  <strong>混合</strong>：融合关键词与语义结果并重排；没有 Embedding 时自动退化为关键词检索。
                </span>
              </li>
              <li>
                <IconFileSearch size={14} aria-hidden="true" />
                <span>点击结果会打开资料预览，并定位到对应页码或文本片段。</span>
              </li>
              <li>
                <IconHistory size={14} aria-hidden="true" />
                <span>搜索历史只保存查询词、模式与时间，不保存结果内容；可以随时清除。</span>
              </li>
            </ul>
            {maxUploadHint ? (
              <p className="kf-tiny kf-muted" style={{ marginTop: 10 }}>
                资料{maxUploadHint}；没有找到想要的内容时，可以先确认资料是否已经上传并处理完成。
              </p>
            ) : null}
          </section>
        </aside>
      </div>

      <ConfirmModal
        opened={clearOpen}
        onClose={() => setClearOpen(false)}
        title="清除搜索历史"
        confirmLabel="清除全部"
        color="orange"
        onConfirm={clearHistory}
      >
        <p>
          将清除全部 {history.length} 条最近搜索记录。历史只包含查询词、检索模式与时间，不包含结果内容；清除后无法恢复。
        </p>
      </ConfirmModal>
    </div>
  );
}
