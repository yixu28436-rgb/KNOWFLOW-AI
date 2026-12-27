import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Group,
  Modal,
  MultiSelect,
  NumberInput,
  Pagination,
  Select,
  Skeleton,
  Tabs,
  Textarea,
  TextInput,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconBook2,
  IconBulb,
  IconCards,
  IconChartBar,
  IconCheck,
  IconCircleCheck,
  IconExternalLink,
  IconFlame,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTargetArrow,
  IconTrash,
} from '@tabler/icons-react';
import {
  collectionsApi,
  documentsApi,
  reviewApi,
} from '../api/endpoints';
import { getErrorMessage } from '../api/client';
import type {
  Card,
  Rating,
  ReviewPlan,
  ReviewStats,
  WeeklySummary,
} from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';
import { Markdown } from '../components/Markdown';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import {
  formatDateTime,
  formatDue,
  formatRelativeTime,
  formatShortDate,
} from '../lib/format';
import {
  QUESTION_TYPE_LABEL,
  RATING_META,
} from '../lib/labels';
import { notifyError, notifySuccess } from '../lib/notify';
import { invalidateKeys, QK } from '../lib/query';
import { documentPath, documentPreviewPath } from '../lib/routes';
import { buildTree, compareCollections, flattenTree } from '../lib/tree';

type ReviewTab = 'study' | 'cards' | 'plans' | 'stats';
const TABS: ReviewTab[] = ['study', 'cards', 'plans', 'stats'];
const CARD_PAGE_SIZE = 12;

const RATING_ORDER: Rating[] = [1, 2, 3, 4];

function sourceHref(card: Card): string {
  return card.chunkId
    ? documentPreviewPath(card.documentId, { tab: 'preview', chunkId: card.chunkId })
    : documentPath(card.documentId);
}

function normalizeTab(value: string | null): ReviewTab {
  return value === 'cards' || value === 'plans' || value === 'stats' || value === 'study' ? value : 'study';
}

/* ------------------------------------------------------------------ */
/* Shared cards                                                        */
/* ------------------------------------------------------------------ */

function WeeklySummaryCard({ summary }: { summary: WeeklySummary }) {
  const maxCollection = Math.max(1, ...summary.byCollection.map((item) => item.reviewed));
  return (
    <section className="kf-card kf-weekly-card" aria-labelledby="weekly-summary-title">
      <div className="kf-card-head">
        <h2 id="weekly-summary-title" className="kf-card-title">
          <span className="kf-card-title-icon">
            <IconChartBar size={17} />
          </span>
          本周学习小结
        </h2>
        <span className="kf-tiny kf-muted">
          {summary.weekStart} 至 {summary.weekEnd}
        </span>
      </div>
      <div className="kf-weekly-metrics">
        <div>
          <span className="kf-weekly-num kf-tnum">{summary.cardsReviewed}</span>
          <span className="kf-tiny kf-muted">本周复习卡片</span>
        </div>
        <div>
          <span className="kf-weekly-num kf-tnum">{summary.cardsCreated}</span>
          <span className="kf-tiny kf-muted">本周新建卡片</span>
        </div>
        <div>
          <span className="kf-weekly-num kf-tnum">{summary.newDocuments}</span>
          <span className="kf-tiny kf-muted">本周新增资料</span>
        </div>
        <div>
          <span className="kf-weekly-num kf-tnum">{summary.dueRemaining}</span>
          <span className="kf-tiny kf-muted">仍待复习</span>
        </div>
      </div>
      <div className="kf-weekly-text">
        <Markdown content={summary.summaryText} emptyFallback={<span className="kf-muted">本周暂无学习记录。</span>} />
      </div>
      {summary.byCollection.length > 0 ? (
        <div className="kf-weekly-collections">
          <div className="kf-tiny kf-muted" style={{ marginBottom: 6 }}>
            按分类的复习量
          </div>
          <ul className="kf-bars">
            {summary.byCollection.slice(0, 8).map((item) => (
              <li key={item.id} className="kf-bar-row">
                <span className="kf-bar-name kf-truncate" title={item.name}>
                  {item.name}
                </span>
                <span className="kf-bar-track" aria-hidden="true">
                  <span
                    className="kf-bar-fill"
                    style={{ width: `${Math.max(3, Math.round((item.reviewed / maxCollection) * 100))}%` }}
                  />
                </span>
                <span className="kf-bar-value kf-tnum">{item.reviewed}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="kf-tiny kf-muted" style={{ marginTop: 10 }}>
        周报由真实复习记录确定性生成，不调用 AI。
      </p>
    </section>
  );
}

function DueBarChart({ data }: { data: ReviewStats['dueByDay'] }) {
  const max = Math.max(1, ...data.map((item) => item.count));
  if (data.length === 0) {
    return <p className="kf-tiny kf-muted">暂无到期数据。创建或生成卡片后，这里会显示未来几天的到期分布。</p>;
  }
  return (
    <div className="kf-mini-bars" role="img" aria-label="未来到期卡片分布柱状图">
      {data.map((item) => (
        <div key={item.date} className="kf-mini-bar-col" title={`${item.date}：${item.count} 张`}>
          <span className="kf-mini-bar-value kf-tnum">{item.count}</span>
          <span className="kf-mini-bar-track" aria-hidden="true">
            <span
              className="kf-mini-bar-fill"
              style={{ height: `${Math.max(3, Math.round((item.count / max) * 100))}%` }}
            />
          </span>
          <span className="kf-mini-bar-label">{formatShortDate(item.date)}</span>
        </div>
      ))}
    </div>
  );
}

function MasteryBars({ stats }: { stats: ReviewStats }) {
  const total = Math.max(1, stats.newCards + stats.learning + stats.mastered);
  const rows = [
    { key: 'new', label: '新卡片', value: stats.newCards, color: '#5b8fe0' },
    { key: 'learning', label: '学习中', value: stats.learning, color: '#dfa13f' },
    { key: 'mastered', label: '已掌握', value: stats.mastered, color: '#1c9a82' },
  ];
  return (
    <ul className="kf-mastery-bars" aria-label="卡片掌握程度分布">
      {rows.map((row) => (
        <li key={row.key}>
          <span className="kf-mastery-label">{row.label}</span>
          <span className="kf-bar-track" aria-hidden="true">
            <span
              className="kf-bar-fill"
              style={{ width: `${Math.max(2, Math.round((row.value / total) * 100))}%`, background: row.color }}
            />
          </span>
          <span className="kf-mastery-value kf-tnum">
            {row.value}
            <span className="kf-muted"> · {Math.round((row.value / total) * 100)}%</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Card form modal                                                     */
/* ------------------------------------------------------------------ */

type CardFormState = { mode: 'create' } | { mode: 'edit'; card: Card };

function CardFormModal({
  state,
  documents,
  onClose,
}: {
  state: CardFormState | null;
  documents: { id: string; title: string }[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [sourceQuote, setSourceQuote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const editing = state?.mode === 'edit' ? state.card : null;

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'edit') {
      setDocumentId(state.card.documentId);
      setFront(state.card.front);
      setBack(state.card.back);
      setSourceQuote(state.card.sourceQuote ?? '');
    } else {
      setDocumentId(documents.length === 1 ? (documents[0]?.id ?? null) : null);
      setFront('');
      setBack('');
      setSourceQuote('');
    }
    setError(null);
    setBusy(false);
  }, [state, documents]);

  if (!state) return null;

  const submit = async (): Promise<void> => {
    if (!editing && !documentId) {
      setError('请选择这份卡片所属的资料。');
      return;
    }
    if (!front.trim()) {
      setError('请输入卡片正面（问题或提示）。');
      return;
    }
    if (!back.trim()) {
      setError('请输入卡片背面（答案或要点）。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await reviewApi.updateCard(editing.id, { front: front.trim(), back: back.trim() });
        notifySuccess('卡片内容已更新', '已保存');
      } else {
        await reviewApi.createCard({
          documentId: documentId as string,
          front: front.trim(),
          back: back.trim(),
          ...(sourceQuote.trim() ? { sourceQuote: sourceQuote.trim() } : {}),
        });
        notifySuccess('卡片已创建，新卡片会立即进入到期队列', '已创建');
      }
      await invalidateKeys(queryClient, [QK.cards, QK.reviewStats, QK.weeklySummary, ['review-due']]);
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '保存卡片失败，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={Boolean(state)}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={<span style={{ fontWeight: 700 }}>{editing ? '编辑卡片' : '新建卡片'}</span>}
      size="lg"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <div className="kf-stack">
        {editing ? (
          <div className="kf-inset kf-tiny">
            所属资料：<strong>{editing.documentTitle}</strong>
            {editing.origin === 'ai' ? ' · AI 生成' : ' · 手动创建'}。编辑只修改正面与背面，不会改变所属资料与来源。
          </div>
        ) : (
          <Select
            label="所属资料"
            placeholder="选择这份卡片来自哪份资料"
            data={documents.map((document) => ({ value: document.id, label: document.title }))}
            value={documentId}
            onChange={setDocumentId}
            searchable
            required
            nothingFoundMessage="没有匹配的资料"
            disabled={busy || documents.length === 0}
            description={
              documents.length === 0
                ? '知识库还没有资料。请先上传资料后再创建卡片。'
                : '卡片会关联到这份资料，方便在复习时回到原文核对。'
            }
            comboboxProps={{ withinPortal: true }}
            data-testid="card-document"
          />
        )}
        <Textarea
          mt="sm"
          label="正面（问题 / 提示）"
          placeholder="例如：资产配置的核心原则是什么？"
          value={front}
          onChange={(event) => setFront(event.currentTarget.value)}
          autosize
          minRows={2}
          maxRows={6}
          required
          maxLength={1000}
          disabled={busy}
          data-testid="card-front-input"
        />
        <Textarea
          mt="sm"
          label="背面（答案 / 要点）"
          placeholder="例如：先确定风险承受能力与目标，再在股票、债券、现金等资产间分散配置。"
          value={back}
          onChange={(event) => setBack(event.currentTarget.value)}
          autosize
          minRows={3}
          maxRows={10}
          required
          maxLength={4000}
          disabled={busy}
          description="支持 Markdown（标题、列表、粗体等）；内容会安全渲染。"
          data-testid="card-back-input"
        />
        {!editing ? (
          <TextInput
            mt="sm"
            label="来源摘录（可选）"
            placeholder="粘贴支持这张卡片的原文片段，便于复习时核对"
            value={sourceQuote}
            onChange={(event) => setSourceQuote(event.currentTarget.value)}
            maxLength={1000}
            disabled={busy}
          />
        ) : null}
        {documents.length === 0 && !editing ? (
          <Alert color="blue" variant="light" icon={<IconBulb size={17} />}>
            还没有资料可供关联。先上传资料，再回来创建卡片；也可以配置 AI 后让处理流程自动生成卡片。
          </Alert>
        ) : null}
        {error ? (
          <Alert mt="sm" color="red" variant="light" icon={<IconAlertTriangle size={17} />} role="alert">
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" mt="md" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            onClick={() => void submit()}
            loading={busy}
            disabled={!editing && documents.length === 0}
            data-testid="card-submit"
          >
            {editing ? '保存修改' : '创建卡片'}
          </Button>
        </Group>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Plan form modal                                                     */
/* ------------------------------------------------------------------ */

type PlanFormState = { mode: 'create' } | { mode: 'edit'; plan: ReviewPlan };

function PlanFormModal({
  state,
  collectionOptions,
  onClose,
}: {
  state: PlanFormState | null;
  collectionOptions: { value: string; label: string }[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [dailyLimit, setDailyLimit] = useState<number>(20);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const editing = state?.mode === 'edit' ? state.plan : null;

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'edit') {
      setName(state.plan.name);
      setCollectionIds(state.plan.collectionIds ?? []);
      setDailyLimit(state.plan.dailyLimit || 20);
    } else {
      setName('');
      setCollectionIds([]);
      setDailyLimit(20);
    }
    setError(null);
    setBusy(false);
  }, [state]);

  if (!state) return null;

  const submit = async (): Promise<void> => {
    if (!name.trim()) {
      setError('请输入计划名称。');
      return;
    }
    const limit = Number.isFinite(dailyLimit) ? Math.min(100, Math.max(1, Math.round(dailyLimit))) : 20;
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await reviewApi.updatePlan(editing.id, {
          name: name.trim(),
          collectionIds,
          dailyLimit: limit,
        });
        notifySuccess('复习计划已更新', '已保存');
      } else {
        await reviewApi.createPlan({ name: name.trim(), collectionIds, dailyLimit: limit });
        notifySuccess('复习计划已创建', '已创建');
      }
      await invalidateKeys(queryClient, [QK.plans, QK.reviewStats, QK.weeklySummary, ['review-due']]);
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '保存复习计划失败，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={Boolean(state)}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={<span style={{ fontWeight: 700 }}>{editing ? '编辑复习计划' : '新建复习计划'}</span>}
      size="md"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <div className="kf-stack">
        <TextInput
          label="计划名称"
          placeholder="例如：投资与金融 · 每日复习"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          required
          maxLength={80}
          autoFocus
          data-autofocus
          disabled={busy}
          data-testid="plan-name-input"
        />
        <MultiSelect
          mt="sm"
          label="覆盖的知识分类"
          placeholder="留空表示覆盖全部分类"
          description="只在学习时选择该计划时生效；不选分类则复习全部到期卡片。"
          data={collectionOptions}
          value={collectionIds}
          onChange={setCollectionIds}
          searchable
          clearable
          hidePickedOptions
          nothingFoundMessage="没有匹配的分类"
          disabled={busy}
          comboboxProps={{ withinPortal: true }}
        />
        <NumberInput
          mt="sm"
          label="每次学习上限"
          description="单次学习最多学习的卡片数量（1–100）；留空默认 20。到期队列由服务器按上限返回。"
          min={1}
          max={100}
          step={5}
          value={dailyLimit}
          onChange={(value) => setDailyLimit(typeof value === 'number' ? value : 20)}
          disabled={busy}
        />
        {error ? (
          <Alert mt="sm" color="red" variant="light" icon={<IconAlertTriangle size={17} />} role="alert">
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" mt="md" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => void submit()} loading={busy} data-testid="plan-submit">
            {editing ? '保存修改' : '创建计划'}
          </Button>
        </Group>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/**
 * 学习与复习 — due-card study flow (reveal + Again/Hard/Good/Easy),
 * card library CRUD, category-scoped review plans, stats and weekly summary.
 * All scheduling is server-side (SM-2); ratings are real POST /review/cards/:id/review calls.
 */
export function ReviewPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = normalizeTab(searchParams.get('tab'));

  /* study state */
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(new Set());
  const [reviewedThisRound, setReviewedThisRound] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [ratingBusy, setRatingBusy] = useState<Rating | null>(null);
  const [lastResult, setLastResult] = useState<{ nextDueAt: string; intervalDays: number } | null>(null);

  /* card library state */
  const [cardSearchInput, setCardSearchInput] = useState('');
  const [cardQuery, setCardQuery] = useState('');
  const [cardDocumentId, setCardDocumentId] = useState<string | null>(null);
  const [cardCollectionId, setCardCollectionId] = useState<string | null>(null);
  const [cardPage, setCardPage] = useState(1);

  /* modals */
  const [cardForm, setCardForm] = useState<CardFormState | null>(null);
  const [planForm, setPlanForm] = useState<PlanFormState | null>(null);
  const [deleteCard, setDeleteCard] = useState<Card | null>(null);
  const [deletePlan, setDeletePlan] = useState<ReviewPlan | null>(null);

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});

  /* ---------- queries ---------- */
  const statsQuery = useQuery({ queryKey: QK.reviewStats, queryFn: reviewApi.stats });
  const plansQuery = useQuery({ queryKey: QK.plans, queryFn: reviewApi.listPlans });
  const weeklyQuery = useQuery({ queryKey: QK.weeklySummary, queryFn: reviewApi.weeklySummary });
  const collectionsQuery = useQuery({ queryKey: QK.collections, queryFn: collectionsApi.list });
  const documentsQuery = useQuery({
    queryKey: ['documents', 'review'],
    queryFn: () => documentsApi.list({ pageSize: 100, sort: 'recent' }),
    staleTime: 30_000,
  });
  const dueQuery = useQuery({
    queryKey: ['review-due', { planId: selectedPlanId }],
    queryFn: () => reviewApi.due({ ...(selectedPlanId ? { planId: selectedPlanId } : {}), limit: 20 }),
    enabled: tab === 'study',
    retry: false,
  });
  const cardsQuery = useQuery({
    queryKey: ['review-cards', { q: cardQuery, documentId: cardDocumentId, collectionId: cardCollectionId, page: cardPage }],
    queryFn: () =>
      reviewApi.listCards({
        q: cardQuery || undefined,
        documentId: cardDocumentId ?? undefined,
        collectionId: cardCollectionId ?? undefined,
        page: cardPage,
        pageSize: CARD_PAGE_SIZE,
      }),
    enabled: tab === 'cards',
    placeholderData: keepPreviousData,
  });

  const plans = plansQuery.data?.items ?? [];
  const collections = collectionsQuery.data?.items ?? [];
  const documents = documentsQuery.data?.items ?? [];
  const stats = statsQuery.data;

  const collectionFlat = flattenTree(buildTree(collections, { compare: compareCollections }));
  const collectionOptions = collectionFlat.map(({ node, depth }) => ({
    value: node.id,
    label: `${'　'.repeat(depth)}${node.name}`,
  }));
  const collectionNameById = new Map(collectionFlat.map(({ node }) => [node.id, node.name]));

  const dueData = dueQuery.data;
  const dueItems = dueData?.items ?? [];
  const queue = useMemo(
    () => dueItems.filter((card) => !reviewedIds.has(card.id)),
    [dueItems, reviewedIds],
  );
  const currentCard = queue[0] ?? null;
  const currentMode = currentCard?.origin === 'ai' ? 'ai' : 'user';

  const setTab = (next: string | null): void => {
    const value = normalizeTab(next);
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (value === 'study') params.delete('tab');
        else params.set('tab', value);
        return params;
      },
      { replace: true },
    );
  };

  /* ---------- effects ---------- */
  useEffect(() => {
    setRevealed(false);
  }, [currentCard?.id]);

  useEffect(() => {
    setReviewedIds(new Set());
    setReviewedThisRound(0);
    setRevealed(false);
    setLastResult(null);
  }, [selectedPlanId]);

  // Debounce card search.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setCardQuery(cardSearchInput.trim());
      setCardPage(1);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [cardSearchInput]);

  /* ---------- study actions ---------- */
  const invalidateReviewScope = async (): Promise<void> => {
    await invalidateKeys(queryClient, [
      QK.reviewStats,
      QK.weeklySummary,
      QK.cards,
      QK.plans,
      ['review-due'],
      QK.overview,
    ]);
  };

  const rateCard = useCallback(
    async (rating: Rating): Promise<void> => {
      if (!currentCard || ratingBusy) return;
      setRatingBusy(rating);
      try {
        const result = await reviewApi.review(currentCard.id, rating);
        setReviewedIds((prev) => new Set(prev).add(currentCard.id));
        setReviewedThisRound((value) => value + 1);
        setLastResult({ nextDueAt: result.nextDueAt, intervalDays: result.intervalDays });
        setRevealed(false);
        await invalidateKeys(queryClient, [
          QK.reviewStats,
          QK.weeklySummary,
          QK.cards,
          QK.plans,
          ['review-due'],
          QK.overview,
        ]);
      } catch (error) {
        notifyError(error, '提交评分失败，请稍后重试');
      } finally {
        setRatingBusy(null);
      }
    },
    [currentCard, ratingBusy, queryClient],
  );

  const startNextRound = (): void => {
    setReviewedIds(new Set());
    setReviewedThisRound(0);
    setRevealed(false);
    setLastResult(null);
    void dueQuery.refetch();
  };

  // Keyboard shortcuts: Space/Enter reveals; 1–4 rates while the answer is visible.
  keyHandlerRef.current = (event: KeyboardEvent): void => {
    if (tab !== 'study' || !currentCard || cardForm || planForm) return;
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase() ?? '';
    const isTyping =
      tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);
    const isButtonLike = Boolean(target?.closest('button, a, [role="combobox"], [role="menuitem"]'));
    if (isTyping) return;
    if (!revealed && !isButtonLike && (event.key === ' ' || event.key === 'Enter')) {
      event.preventDefault();
      setRevealed(true);
      return;
    }
    if (revealed && !ratingBusy) {
      const digit = Number.parseInt(event.key, 10);
      if (digit >= 1 && digit <= 4) {
        event.preventDefault();
        void rateCard(digit as Rating);
      }
    }
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => keyHandlerRef.current(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  /* ---------- card/plan delete ---------- */
  const handleDeletePlan = async (): Promise<void> => {
    if (!deletePlan) return;
    await reviewApi.deletePlan(deletePlan.id);
    if (selectedPlanId === deletePlan.id) setSelectedPlanId(null);
    await invalidateReviewScope();
    notifySuccess('复习计划已删除', '已删除');
  };

  const resetCardFilters = (): void => {
    setCardSearchInput('');
    setCardQuery('');
    setCardDocumentId(null);
    setCardCollectionId(null);
    setCardPage(1);
  };
  const cardHasFilters = Boolean(cardSearchInput.trim() || cardQuery || cardDocumentId || cardCollectionId);

  /* ---------- derived display ---------- */
  const planScopeText = (plan: ReviewPlan): string => {
    if (!plan.collectionIds || plan.collectionIds.length === 0) return '覆盖全部分类';
    const names = plan.collectionIds.map((id) => collectionNameById.get(id) ?? '未知分类');
    return names.slice(0, 4).join('、') + (names.length > 4 ? ` 等 ${names.length} 个分类` : '');
  };
  const planOptions = [
    { value: '', label: '全部到期卡片（不限计划）' },
    ...plans.map((plan) => ({ value: plan.id, label: `${plan.name} · 上限 ${plan.dailyLimit} 张` })),
  ];
  const activePlan = dueData?.plan ?? plans.find((plan) => plan.id === selectedPlanId) ?? null;
  const dueTotal = dueData?.totals.due ?? 0;
  const dueNew = dueData?.totals.new ?? 0;

  const now = Date.now();

  const renderKpis = (): ReactNode => {
    if (statsQuery.isPending) {
      return (
        <div className="kf-review-kpis" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="kf-card kf-review-kpi">
              <Skeleton height={10} width="50%" mb={8} />
              <Skeleton height={22} width="38%" />
            </div>
          ))}
        </div>
      );
    }
    if (!stats) return null;
    const kpis = [
      { label: '今日到期', value: stats.dueToday, tone: stats.dueToday > 0 ? 'amber' : 'gray', icon: IconTargetArrow },
      { label: '新卡片', value: stats.newCards, tone: 'blue', icon: IconCards },
      { label: '学习中', value: stats.learning, tone: 'amber', icon: IconBook2 },
      { label: '已掌握', value: stats.mastered, tone: 'jade', icon: IconCheck },
      { label: '今日已复习', value: stats.reviewedToday, tone: 'jade', icon: IconCircleCheck },
      { label: '连续复习', value: `${stats.streakDays} 天`, tone: stats.streakDays > 0 ? 'amber' : 'gray', icon: IconFlame },
    ];
    return (
      <div className="kf-review-kpis" role="group" aria-label="复习概况">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div key={kpi.label} className={`kf-card kf-review-kpi kf-review-kpi--${kpi.tone}`}>
              <span className="kf-review-kpi-icon" aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className="kf-review-kpi-body">
                <span className="kf-tiny kf-muted">{kpi.label}</span>
                <span className="kf-review-kpi-value kf-tnum">{kpi.value}</span>
              </span>
            </div>
          );
        })}
      </div>
    );
  };

  const renderStudy = (): ReactNode => {
    if (dueQuery.isPending) {
      return (
        <div className="kf-card kf-card--pad" aria-busy="true">
          <ListSkeleton rows={2} />
        </div>
      );
    }
    if (dueQuery.isError) {
      return (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState
            error={dueQuery.error}
            title="到期队列加载失败"
            onRetry={() => void dueQuery.refetch()}
          />
        </div>
      );
    }
    if (!currentCard) {
      return (
        <div className="kf-card kf-review-complete">
          <div className="kf-state-icon" aria-hidden="true">
            <IconCircleCheck size={28} stroke={1.6} />
          </div>
          <h2 className="kf-review-complete-title">
            {reviewedThisRound > 0 ? '本轮复习完成' : '现在没有到期的卡片'}
          </h2>
          <p className="kf-state-desc">
            {reviewedThisRound > 0
              ? `本轮已复习 ${reviewedThisRound} 张卡片${lastResult ? `，最近一张下次到期：${formatDue(lastResult.nextDueAt, now)}` : ''}。`
              : selectedPlanId
                ? '所选计划范围内没有到期的卡片。可以切换回全部到期卡片，或去卡片库创建新卡片。'
                : '今日到期卡片已全部复习完。新卡片会立即进入到期队列；也可以去卡片库添加卡片或调整复习计划。'}
          </p>
          {dueTotal > 0 ? (
            <p className="kf-tiny kf-muted">
              仍有 {dueTotal} 张卡片到期（单次队列最多返回 20 张），可以继续下一轮。
            </p>
          ) : null}
          <div className="kf-state-actions">
            <Button
              leftSection={<IconRefresh size={16} />}
              onClick={startNextRound}
              data-testid="review-next-round"
            >
              {dueTotal > 0 ? '继续下一轮' : '刷新到期队列'}
            </Button>
            <Button
              variant="light"
              leftSection={<IconPlus size={16} />}
              onClick={() => setCardForm({ mode: 'create' })}
              disabled={documents.length === 0}
            >
              新建卡片
            </Button>
            <Button
              variant="default"
              leftSection={<IconCards size={16} />}
              onClick={() => setTab('cards')}
            >
              打开卡片库
            </Button>
          </div>
          {reviewedThisRound > 0 && weeklyQuery.data ? (
            <p className="kf-review-complete-week kf-tiny kf-muted">
              本周已复习 {weeklyQuery.data.cardsReviewed} 张 · 本周新建 {weeklyQuery.data.cardsCreated} 张 · 仍待复习{' '}
              {weeklyQuery.data.dueRemaining} 张
            </p>
          ) : null}
        </div>
      );
    }

    const meta = RATING_META;
    const questionTypeLabel = QUESTION_TYPE_LABEL[currentCard.questionType] ?? currentCard.questionType;

    return (
      <div className="kf-study-layout">
        <div className="kf-card kf-study-card" data-testid="review-card">
          <div className="kf-study-top">
            <div className="kf-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span className="kf-pill kf-pill--gray">{questionTypeLabel}</span>
              <span className={`kf-pill ${currentMode === 'ai' ? 'kf-pill--violet' : 'kf-pill--jade'}`}>
                {currentMode === 'ai' ? 'AI 生成' : '手动创建'}
              </span>
              {currentCard.sourceQuote ? <span className="kf-pill kf-pill--gray">有来源摘录</span> : null}
            </div>
            <span className="kf-tiny kf-muted kf-tnum">
              本轮还剩 {queue.length} 张 · 到期总计 {dueTotal} 张
            </span>
          </div>

          <div className="kf-study-front">
            <div className="kf-study-label">问题</div>
            <div className="kf-study-front-content">{currentCard.front}</div>
          </div>

          {!revealed ? (
            <>
              <Button
                size="lg"
                fullWidth
                onClick={() => setRevealed(true)}
                leftSection={<IconSearch size={17} />}
                data-testid="review-reveal"
                className="kf-study-reveal"
              >
                显示答案
              </Button>
              <p className="kf-study-hint kf-tiny kf-muted">
                先在心里回忆答案，再显示并评分。键盘：空格 / Enter 显示答案，1–4 评分。
              </p>
            </>
          ) : (
            <>
              <div className="kf-study-back">
                <div className="kf-study-label">答案</div>
                <div className="kf-study-back-content">
                  <Markdown content={currentCard.back} />
                </div>
                {currentCard.sourceQuote ? (
                  <blockquote className="kf-study-quote">
                    <span className="kf-tiny kf-muted">来源摘录</span>
                    <span>{currentCard.sourceQuote}</span>
                  </blockquote>
                ) : null}
                <div className="kf-study-source">
                  <Link to={sourceHref(currentCard)} className="kf-inline-link kf-small">
                    <IconExternalLink size={14} aria-hidden="true" />
                    查看来源：{currentCard.documentTitle || '打开资料'}
                  </Link>
                </div>
              </div>

              <div className="kf-study-rate-label">
                <span>这次回忆得怎么样？</span>
                <span className="kf-tiny kf-muted">按 1–4 也可以快速评分</span>
              </div>
              <div className="kf-rating-grid" role="group" aria-label="评分">
                {RATING_ORDER.map((rating) => {
                  const info = meta[rating];
                  return (
                    <button
                      key={rating}
                      type="button"
                      className={`kf-rating-btn kf-rating-btn--${info.color}`}
                      onClick={() => void rateCard(rating)}
                      disabled={ratingBusy !== null}
                      aria-label={`${info.label}（${info.english}）：${info.hint}`}
                      data-testid={`rating-${rating}`}
                    >
                      <span className="kf-rating-key" aria-hidden="true">
                        {rating}
                      </span>
                      <span className="kf-rating-text">
                        <span className="kf-rating-label">{info.label}</span>
                        <span className="kf-rating-english">{info.english}</span>
                      </span>
                      <span className="kf-rating-hint">{info.hint}</span>
                      {ratingBusy === rating ? <span className="kf-rating-loading">提交中…</span> : null}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <div className="kf-study-foot">
            <span className="kf-tiny kf-muted">
              关联资料：
              <Link to={documentPath(currentCard.documentId)} className="kf-inline-link">
                {currentCard.documentTitle || '打开资料'}
              </Link>
            </span>
            <span className="kf-tiny kf-muted">
              已复习 {currentCard.repetitions} 次 · 难度系数 {currentCard.easeFactor.toFixed(2)}
              {currentCard.lastReviewedAt
                ? ` · 上次复习 ${formatRelativeTime(currentCard.lastReviewedAt)}`
                : ' · 尚未复习'}
            </span>
          </div>
        </div>

        <aside className="kf-study-side" aria-label="复习设置与说明">
          <section className="kf-card kf-card--pad">
            <h3 className="kf-detail-section-title">复习范围</h3>
            <Select
              label="复习计划"
              data={planOptions}
              value={selectedPlanId ?? ''}
              onChange={(value) => setSelectedPlanId(value || null)}
              allowDeselect={false}
              disabled={plansQuery.isPending}
              description={
                activePlan
                  ? `范围：${planScopeText(activePlan)} · 每次最多 ${activePlan.dailyLimit} 张`
                  : '不创建计划也可以直接复习全部到期卡片；计划可按分类聚焦并限制每次数量。'
              }
              comboboxProps={{ withinPortal: true }}
              data-testid="review-plan-select"
            />
            <div className="kf-study-side-actions">
              <Button
                variant="light"
                size="sm"
                leftSection={<IconRefresh size={15} />}
                onClick={startNextRound}
              >
                重新开始本轮
              </Button>
              <Button
                variant="subtle"
                size="sm"
                leftSection={<IconCards size={15} />}
                onClick={() => setTab('cards')}
              >
                卡片库
              </Button>
            </div>
          </section>
          <section className="kf-card kf-card--pad">
            <h3 className="kf-detail-section-title">评分说明</h3>
            <ul className="kf-rating-legend">
              {RATING_ORDER.map((rating) => {
                const info = meta[rating];
                return (
                  <li key={rating}>
                    <span className={`kf-pill kf-rating-pill kf-rating-pill--${info.color}`}>
                      {rating} · {info.label}
                    </span>
                    <span className="kf-tiny kf-muted">{info.hint}</span>
                  </li>
                );
              })}
            </ul>
            <p className="kf-tiny kf-muted" style={{ marginTop: 8, lineHeight: 1.65 }}>
              调度由服务器按 SM-2 间隔算法计算；评分会立即生效，下一次到期时间以下次进入队列为准。
            </p>
          </section>
        </aside>
      </div>
    );
  };

  const renderCards = (): ReactNode => {
    const cards = cardsQuery.data?.items ?? [];
    const total = cardsQuery.data?.total ?? 0;
    const pages = Math.max(1, Math.ceil(total / CARD_PAGE_SIZE));
    return (
      <>
        <div className="kf-card kf-review-toolbar">
          <TextInput
            className="kf-filter-search"
            aria-label="搜索卡片"
            placeholder="搜索卡片正面或背面内容…"
            leftSection={<IconSearch size={16} />}
            value={cardSearchInput}
            onChange={(event) => setCardSearchInput(event.currentTarget.value)}
            data-testid="card-search"
          />
          <Select
            className="kf-filter-select kf-filter-select--wide"
            aria-label="按资料筛选卡片"
            placeholder="全部资料"
            data={documents.map((document) => ({ value: document.id, label: document.title }))}
            value={cardDocumentId}
            onChange={(value) => {
              setCardDocumentId(value);
              setCardPage(1);
            }}
            clearable
            searchable
            nothingFoundMessage="没有匹配的资料"
            comboboxProps={{ withinPortal: true }}
          />
          <Select
            className="kf-filter-select"
            aria-label="按分类筛选卡片"
            placeholder="全部分类"
            data={collectionOptions}
            value={cardCollectionId}
            onChange={(value) => {
              setCardCollectionId(value);
              setCardPage(1);
            }}
            clearable
            searchable
            nothingFoundMessage="没有匹配的分类"
            comboboxProps={{ withinPortal: true }}
          />
          {cardHasFilters ? (
            <Button variant="subtle" size="sm" color="gray" onClick={resetCardFilters}>
              清除筛选
            </Button>
          ) : null}
          <span className="kf-grow" />
          <Button
            leftSection={<IconPlus size={16} />}
            onClick={() => setCardForm({ mode: 'create' })}
            data-testid="new-card"
          >
            新建卡片
          </Button>
        </div>

        {cardsQuery.isPending ? (
          <div className="kf-card kf-card--pad">
            <ListSkeleton rows={4} />
          </div>
        ) : cardsQuery.isError ? (
          <div className="kf-card" style={{ padding: 8 }}>
            <ErrorState error={cardsQuery.error} title="卡片列表加载失败" onRetry={() => void cardsQuery.refetch()} />
          </div>
        ) : cards.length === 0 ? (
          <div className="kf-card">
            <EmptyState
              icon={<IconCards size={26} stroke={1.6} />}
              title={cardHasFilters ? '没有符合条件的卡片' : '还没有复习卡片'}
              description={
                cardHasFilters
                  ? '可以调整搜索关键词、资料或分类筛选，或清除筛选条件。'
                  : '配置对话模型后，处理资料时 AI 会生成带来源的知识卡片；也可以现在手动创建卡片，新卡片会立即进入到期队列。'
              }
              action={
                cardHasFilters ? (
                  <Button variant="light" onClick={resetCardFilters}>
                    清除筛选
                  </Button>
                ) : (
                  <Group gap="sm">
                    <Button
                      leftSection={<IconPlus size={16} />}
                      onClick={() => setCardForm({ mode: 'create' })}
                      disabled={documents.length === 0}
                    >
                      新建卡片
                    </Button>
                    {documents.length === 0 ? (
                      <Button component={Link} to="/library?upload=1" variant="light">
                        先上传资料
                      </Button>
                    ) : null}
                  </Group>
                )
              }
            />
          </div>
        ) : (
          <>
            <div className="kf-card kf-card-table-like">
              <ul className="kf-card-library" aria-label="复习卡片列表">
                {cards.map((card) => (
                  <li key={card.id} className="kf-card-library-item">
                    <div className="kf-card-library-main">
                      <div className="kf-card-library-tags">
                        <span className={`kf-pill ${card.origin === 'ai' ? 'kf-pill--violet' : 'kf-pill--jade'}`}>
                          {card.origin === 'ai' ? 'AI 生成' : '手动创建'}
                        </span>
                        <span className="kf-pill kf-pill--gray">
                          {QUESTION_TYPE_LABEL[card.questionType] ?? card.questionType}
                        </span>
                        <span className={`kf-pill ${card.dueAt && new Date(card.dueAt).getTime() <= now ? 'kf-pill--amber' : 'kf-pill--gray'}`}>
                          {card.dueAt && new Date(card.dueAt).getTime() <= now ? '现在到期' : formatDue(card.dueAt, now)}
                        </span>
                        <span className="kf-tiny kf-muted kf-tnum">
                          复习 {card.repetitions} 次 · 间隔 {card.intervalDays} 天
                        </span>
                      </div>
                      <div className="kf-card-library-front">
                        <span className="kf-card-library-q">问</span>
                        <span className="kf-clamp-2">{card.front}</span>
                      </div>
                      <div className="kf-card-library-back">
                        <span className="kf-card-library-a">答</span>
                        <span className="kf-clamp-2">{card.back}</span>
                      </div>
                      <div className="kf-card-library-meta">
                        <span className="kf-tiny kf-muted">
                          关联资料：
                          <Link to={documentPath(card.documentId)} className="kf-inline-link">
                            {card.documentTitle || '打开资料'}
                          </Link>
                        </span>
                        {card.sourceQuote ? (
                          <span className="kf-tiny kf-muted kf-truncate" title={card.sourceQuote}>
                            来源：{card.sourceQuote}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="kf-card-library-actions">
                      <Button
                        size="xs"
                        variant="default"
                        leftSection={<IconPencil size={14} />}
                        onClick={() => setCardForm({ mode: 'edit', card })}
                      >
                        编辑
                      </Button>
                      <Button
                        size="xs"
                        variant="subtle"
                        color="red"
                        leftSection={<IconTrash size={14} />}
                        onClick={() => setDeleteCard(card)}
                      >
                        删除
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <div className="kf-library-foot">
              <span className="kf-tiny kf-muted">
                共 {total} 张卡片{total > 0 ? ` · 第 ${cardPage} / ${pages} 页` : ''}
              </span>
              {pages > 1 ? (
                <Pagination
                  total={pages}
                  value={cardPage}
                  onChange={(next) => {
                    setCardPage(next);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  boundaries={1}
                  siblings={1}
                  withEdges
                  size="sm"
                  aria-label="卡片分页"
                />
              ) : null}
            </div>
          </>
        )}
      </>
    );
  };

  const renderPlans = (): ReactNode => {
    if (plansQuery.isPending) {
      return (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={3} />
        </div>
      );
    }
    if (plansQuery.isError) {
      return (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState error={plansQuery.error} title="复习计划加载失败" onRetry={() => void plansQuery.refetch()} />
        </div>
      );
    }
    return (
      <>
        <div className="kf-between" style={{ marginBottom: 12 }}>
          <p className="kf-tiny kf-muted" style={{ lineHeight: 1.65, maxWidth: '70ch' }}>
            复习计划用于按知识分类聚焦复习范围，并限制每次学习的卡片数量。多个计划可以并存；不创建计划时，
            「开始复习」会自动复习全部到期卡片。学习时在「复习范围」中选择计划即可。
          </p>
          <Button leftSection={<IconPlus size={16} />} onClick={() => setPlanForm({ mode: 'create' })} data-testid="new-plan">
            新建复习计划
          </Button>
        </div>
        {plans.length === 0 ? (
          <div className="kf-card">
            <EmptyState
              icon={<IconTargetArrow size={26} stroke={1.6} />}
              title="还没有复习计划"
              description="可以直接复习全部到期卡片；创建计划后，可以按分类聚焦复习范围并限制每日数量。"
              action={
                <Button leftSection={<IconPlus size={16} />} onClick={() => setPlanForm({ mode: 'create' })}>
                  新建第一个计划
                </Button>
              }
            />
          </div>
        ) : (
          <ul className="kf-plan-list" aria-label="复习计划列表">
            {plans.map((plan) => (
              <li key={plan.id} className="kf-card kf-plan-item">
                <div className="kf-plan-main">
                  <div className="kf-plan-titleline">
                    <span className="kf-plan-name">{plan.name}</span>
                    {selectedPlanId === plan.id ? <span className="kf-pill kf-pill--jade">当前学习范围</span> : null}
                  </div>
                  <div className="kf-plan-meta">
                    <span className="kf-pill kf-pill--gray">
                      <IconBook2 size={12} aria-hidden="true" />
                      {planScopeText(plan)}
                    </span>
                    <span className="kf-pill kf-pill--gray kf-tnum">每次最多 {plan.dailyLimit} 张</span>
                    <span className="kf-tiny kf-muted">创建于 {formatDateTime(plan.createdAt).slice(0, 10)}</span>
                  </div>
                  {plan.collectionIds.length > 0 ? (
                    <div className="kf-chip-list" style={{ marginTop: 7 }}>
                      {plan.collectionIds.map((id) => (
                        <span key={id} className="kf-pill kf-pill--jade">
                          {collectionNameById.get(id) ?? '未知分类'}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="kf-plan-actions">
                  <Button
                    size="xs"
                    variant="light"
                    leftSection={<IconCards size={14} />}
                    onClick={() => {
                      setSelectedPlanId(plan.id);
                      setSearchParams(
                        (prev) => {
                          const params = new URLSearchParams(prev);
                          params.set('tab', 'study');
                          return params;
                        },
                        { replace: false },
                      );
                    }}
                  >
                    按此计划复习
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconPencil size={14} />}
                    onClick={() => setPlanForm({ mode: 'edit', plan })}
                  >
                    编辑
                  </Button>
                  <Button
                    size="xs"
                    variant="subtle"
                    color="red"
                    leftSection={<IconTrash size={14} />}
                    onClick={() => setDeletePlan(plan)}
                  >
                    删除
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  };

  const renderStats = (): ReactNode => {
    if (statsQuery.isPending) {
      return (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={3} />
        </div>
      );
    }
    if (statsQuery.isError || !stats) {
      return (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState error={statsQuery.error} title="复习统计加载失败" onRetry={() => void statsQuery.refetch()} />
        </div>
      );
    }
    if (stats.totalCards === 0) {
      return (
        <div className="kf-card">
          <EmptyState
            icon={<IconChartBar size={26} stroke={1.6} />}
            title="还没有可统计的复习记录"
            description="创建或生成卡片并开始复习后，这里会显示到期分布、掌握程度与每周小结。"
            action={
              <Group gap="sm">
                <Button leftSection={<IconPlus size={16} />} onClick={() => setCardForm({ mode: 'create' })} disabled={documents.length === 0}>
                  新建卡片
                </Button>
                <Button variant="light" onClick={() => setTab('study')}>
                  前往复习
                </Button>
              </Group>
            }
          />
        </div>
      );
    }
    return (
      <>
        <div className="kf-review-charts">
          <section className="kf-card kf-card--pad" aria-labelledby="review-due-chart-title">
            <div className="kf-card-head">
              <h2 id="review-due-chart-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconChartBar size={17} />
                </span>
                未来到期分布
              </h2>
              <span className="kf-tiny kf-muted">按到期日统计 · 含今日</span>
            </div>
            <DueBarChart data={stats.dueByDay} />
          </section>
          <section className="kf-card kf-card--pad" aria-labelledby="review-mastery-title">
            <div className="kf-card-head">
              <h2 id="review-mastery-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconTargetArrow size={17} />
                </span>
                掌握程度
              </h2>
              <span className="kf-tiny kf-muted">共 {stats.totalCards} 张卡片</span>
            </div>
            <MasteryBars stats={stats} />
            <div className="kf-review-mini-stats">
              <div>
                <span className="kf-tnum kf-strong">{stats.reviewedToday}</span>
                <span className="kf-tiny kf-muted">今日已复习</span>
              </div>
              <div>
                <span className="kf-tnum kf-strong">{stats.reviewedThisWeek}</span>
                <span className="kf-tiny kf-muted">本周已复习</span>
              </div>
              <div>
                <span className="kf-tnum kf-strong">{stats.streakDays}</span>
                <span className="kf-tiny kf-muted">连续复习（天）</span>
              </div>
            </div>
          </section>
        </div>
        {weeklyQuery.isPending ? (
          <div className="kf-card kf-card--pad">
            <ListSkeleton rows={2} />
          </div>
        ) : weeklyQuery.isError ? (
          <div className="kf-card" style={{ padding: 8 }}>
            <ErrorState compact error={weeklyQuery.error} title="周报加载失败" onRetry={() => void weeklyQuery.refetch()} />
          </div>
        ) : weeklyQuery.data ? (
          <WeeklySummaryCard summary={weeklyQuery.data} />
        ) : null}
      </>
    );
  };

  return (
    <div className="kf-page kf-review-page">
      <PageHeader
        eyebrow="学习成长 · 学习与复习"
        title="学习与复习"
        description={
          <>
            用间隔复习把读过的内容真正留下来。到期卡片按 SM-2 调度：先回忆、再显示答案，并用「重来 / 困难 / 良好 / 简单」评分。
            卡片可关联到来源资料，复习计划可按分类聚焦并限制每次数量。
          </>
        }
        actions={
          <>
            {stats ? (
              <span className={`kf-pill ${stats.dueToday > 0 ? 'kf-pill--amber' : 'kf-pill--gray'}`}>
                <IconTargetArrow size={14} aria-hidden="true" />
                {stats.dueToday > 0 ? `今日 ${stats.dueToday} 张到期` : '今日无到期'}
              </span>
            ) : null}
            <Button
              leftSection={<IconPlus size={16} />}
              variant="light"
              onClick={() => setCardForm({ mode: 'create' })}
              data-testid="new-card-header"
            >
              新建卡片
            </Button>
          </>
        }
      />

      {renderKpis()}

      <Tabs
        value={tab}
        onChange={setTab}
        variant="default"
        className="kf-review-tabs"
        classNames={{
          list: 'kf-review-tabs-list',
          tab: 'kf-review-tabs-tab',
          panel: 'kf-review-tabs-panel',
        }}
        keepMounted={false}
      >
        <Tabs.List>
          <Tabs.Tab value="study">开始复习</Tabs.Tab>
          <Tabs.Tab value="cards">卡片库</Tabs.Tab>
          <Tabs.Tab value="plans">复习计划</Tabs.Tab>
          <Tabs.Tab value="stats">进度与周报</Tabs.Tab>
        </Tabs.List>
        <div className="kf-review-tab-body">
          <Tabs.Panel value="study">{renderStudy()}</Tabs.Panel>
          <Tabs.Panel value="cards">{renderCards()}</Tabs.Panel>
          <Tabs.Panel value="plans">{renderPlans()}</Tabs.Panel>
          <Tabs.Panel value="stats">{renderStats()}</Tabs.Panel>
        </div>
      </Tabs>

      <CardFormModal
        state={cardForm}
        documents={documents.map((document) => ({ id: document.id, title: document.title }))}
        onClose={() => setCardForm(null)}
      />
      <PlanFormModal
        state={planForm}
        collectionOptions={collectionOptions}
        onClose={() => setPlanForm(null)}
      />

      <ConfirmModal
        opened={deleteCard !== null}
        onClose={() => setDeleteCard(null)}
        title="删除卡片"
        confirmLabel="删除卡片"
        color="red"
        warning="删除后，这张卡片的复习记录也会一并移除，无法恢复。"
        onConfirm={async () => {
          if (!deleteCard) return;
          await reviewApi.deleteCard(deleteCard.id);
          await invalidateReviewScope();
          if (currentCard?.id === deleteCard.id) {
            setReviewedIds((prev) => new Set(prev).add(deleteCard.id));
          }
          notifySuccess('卡片已删除', '已删除');
        }}
      >
        <p>
          将删除卡片「{deleteCard?.front ? deleteCard.front.slice(0, 60) : ''}
          {deleteCard && deleteCard.front.length > 60 ? '…' : ''}」。它不会再出现在复习队列中；所属资料与其他卡片不受影响。
        </p>
      </ConfirmModal>

      <ConfirmModal
        opened={deletePlan !== null}
        onClose={() => setDeletePlan(null)}
        title="删除复习计划"
        confirmLabel="删除计划"
        color="red"
        onConfirm={handleDeletePlan}
      >
        <p>
          将删除复习计划「{deletePlan?.name ?? ''}」。计划中的卡片不会受影响；之后仍可复习全部到期卡片，或重新创建计划。
        </p>
      </ConfirmModal>
    </div>
  );
}
