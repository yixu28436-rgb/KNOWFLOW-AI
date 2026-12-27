import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ActionIcon,
  Alert,
  Button,
  Drawer,
  Group,
  Menu,
  MultiSelect,
  SegmentedControl,
  Skeleton,
  Textarea,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconBulb,
  IconCopy,
  IconDots,
  IconExternalLink,
  IconMessageCircle,
  IconMessages,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSend,
  IconSettings,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
} from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import {
  conversationsApi,
  documentsApi,
  modelsApi,
  settingsApi,
  statsApi,
} from '../api/endpoints';
import { getErrorMessage, isApiError } from '../api/client';
import type {
  AnswerPoint,
  Citation,
  Conversation,
  ConversationDetail,
  Message,
  MessageMetadata,
} from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';
import { Markdown } from '../components/Markdown';
import { PageHeader } from '../components/PageHeader';
import { ErrorState } from '../components/States';
import { TextPromptModal } from '../components/TextPromptModal';
import { formatDateTime, formatLocator, formatRelativeTime } from '../lib/format';
import { notifyError, notifySuccess } from '../lib/notify';
import { QK } from '../lib/query';
import { documentPreviewPath } from '../lib/routes';

type ChatMode = 'qa' | 'compare';
type BlockedReason = 'loading' | 'no_model' | 'no_consent' | null;

const MODE_LABEL: Record<ChatMode, string> = { qa: '知识问答', compare: '多文档对比' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Metadata facts/inferences may arrive as strings or {text, sources[]} objects. */
function normalizePoints(value: unknown): AnswerPoint[] {
  if (!Array.isArray(value)) return [];
  const points: AnswerPoint[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      points.push({ text: item });
    } else if (isRecord(item) && typeof item.text === 'string' && item.text.trim()) {
      const sources = Array.isArray(item.sources)
        ? item.sources.filter((source): source is string => typeof source === 'string')
        : undefined;
      points.push({ text: item.text, sources });
    }
  }
  return points;
}

function tokenCount(metadata: MessageMetadata | null): number | null {
  if (!metadata || !isRecord(metadata.usage)) return null;
  const usage = metadata.usage;
  for (const key of ['total_tokens', 'totalTokens', 'total']) {
    const value = usage[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function makeTitle(question: string): string {
  const oneLine = question.replace(/\s+/g, ' ').trim();
  return oneLine.length > 40 ? `${oneLine.slice(0, 40)}…` : oneLine || '新对话';
}

/* ------------------------------------------------------------------ */
/* Message rendering                                                   */
/* ------------------------------------------------------------------ */

interface AssistantBodyProps {
  message: Message;
  onOpenCitation: (citation: Citation) => void;
  onCopy: (message: Message) => void;
}

function AssistantBody({ message, onOpenCitation, onCopy }: AssistantBodyProps) {
  const meta: MessageMetadata = message.metadata ?? {};
  const facts = normalizePoints(meta.facts);
  const inferences = normalizePoints(meta.inferences);
  const insufficient = meta.insufficient === true;
  const hasStructured = facts.length > 0 || inferences.length > 0;
  const citations = message.citations ?? [];
  const citationByMarker = new Map(citations.map((citation) => [citation.marker, citation]));
  // A source marker may be referenced by both a fact and an inference. Render the
  // interactive source button only once per distinct marker in this answer so the
  // inline citation is unambiguous (later references stay as plain text markers).
  const seenSources = new Set<string>();

  const renderSources = (sources?: string[]) => {
    if (!sources || sources.length === 0) return null;
    return (
      <span className="kf-answer-sources">
        {sources.map((source, index) => {
          const citation = citationByMarker.get(source);
          if (!citation || seenSources.has(source)) {
            return (
              <span key={`${source}-${index}`} className="kf-answer-source kf-answer-source--plain">
                [{source}]
              </span>
            );
          }
          seenSources.add(source);
          return (
            <button
              key={`${source}-${index}`}
              type="button"
              className="kf-answer-source"
              onClick={() => onOpenCitation(citation)}
              aria-label={`查看来源 ${source}：${citation.documentTitle}`}
              title={`查看来源：${citation.documentTitle}`}
            >
              [{source}]
            </button>
          );
        })}
      </span>
    );
  };

  const modelLabel = typeof meta.model === 'string' ? meta.model : null;
  const tokens = tokenCount(meta);
  const note = typeof meta.note === 'string' && meta.note.trim() ? meta.note : null;

  return (
    <div className="kf-msg-body">
      {insufficient ? (
        <Alert
          color="orange"
          variant="light"
          icon={<IconAlertTriangle size={17} />}
          title="资料不足"
          className="kf-answer-insufficient"
        >
          <Markdown
            content={message.content || '没有在资料中找到足够相关的内容来回答这个问题。'}
          />
          {note ? <p className="kf-tiny kf-muted kf-answer-note">{note}</p> : null}
        </Alert>
      ) : hasStructured ? (
        <>
          {facts.length > 0 ? (
            <section className="kf-answer-block" aria-label="原文事实">
              <div className="kf-answer-block-head">
                <span className="kf-answer-label kf-answer-label--fact">
                  <IconShieldCheck size={14} aria-hidden="true" />
                  原文事实
                </span>
                <span className="kf-tiny kf-muted">有资料出处支撑</span>
              </div>
              <ul className="kf-answer-points">
                {facts.map((point, index) => (
                  <li key={`${index}-${point.text.slice(0, 12)}`}>
                    <span>{point.text}</span>
                    {renderSources(point.sources)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {inferences.length > 0 ? (
            <section className="kf-answer-block kf-answer-block--inference" aria-label="模型推断">
              <div className="kf-answer-block-head">
                <span className="kf-answer-label kf-answer-label--inference">
                  <IconBulb size={14} aria-hidden="true" />
                  模型推断
                </span>
                <span className="kf-tiny kf-muted">基于事实的延伸，请自行核实</span>
              </div>
              <ul className="kf-answer-points">
                {inferences.map((point, index) => (
                  <li key={`${index}-${point.text.slice(0, 12)}`}>
                    <span>{point.text}</span>
                    {renderSources(point.sources)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {note ? <p className="kf-tiny kf-muted kf-answer-note">{note}</p> : null}
        </>
      ) : (
        <Markdown content={message.content} emptyFallback={<span className="kf-muted">（没有可显示的内容）</span>} />
      )}

      {citations.length > 0 ? (
        <div className="kf-answer-citations" aria-label="引用来源">
          <div className="kf-answer-citations-title">
            <IconMessageCircle size={14} aria-hidden="true" />
            引用来源（{citations.length}）
          </div>
          <ul className="kf-citation-list">
            {citations.map((citation) => (
              <li key={citation.id}>
                <button
                  type="button"
                  className="kf-citation"
                  onClick={() => onOpenCitation(citation)}
                  aria-label={`打开来源 ${citation.marker}：${citation.documentTitle}`}
                >
                  <span className="kf-citation-marker">{citation.marker}</span>
                  <span className="kf-citation-main">
                    <span className="kf-citation-title kf-truncate">{citation.documentTitle}</span>
                    {citation.quote ? (
                      <span className="kf-citation-quote kf-clamp-2">“{citation.quote}”</span>
                    ) : null}
                    <span className="kf-citation-locator">
                      {formatLocator(citation.locator) || '原文片段'}
                    </span>
                  </span>
                  <IconExternalLink size={14} className="kf-citation-open" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="kf-answer-foot">
        <span className="kf-tiny kf-muted">
          {modelLabel ? `模型：${modelLabel}` : ''}
          {modelLabel && tokens !== null ? ' · ' : ''}
          {tokens !== null ? `约 ${tokens} tokens` : ''}
        </span>
        <Tooltip label="复制回答">
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label="复制回答"
            onClick={() => onCopy(message)}
          >
            <IconCopy size={15} />
          </ActionIcon>
        </Tooltip>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Conversation list                                                   */
/* ------------------------------------------------------------------ */

interface ConversationListProps {
  conversations: Conversation[];
  activeId: string | null;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: (conversation: Conversation) => void;
  onDelete: (conversation: Conversation) => void;
}

function ConversationList({
  conversations,
  activeId,
  loading,
  error,
  onRetry,
  onSelect,
  onNew,
  onRename,
  onDelete,
}: ConversationListProps) {
  return (
    <div className="kf-conv-panel-inner" data-testid="conversation-list">
      <div className="kf-conv-head">
        <span className="kf-conv-head-title">
          <IconMessages size={16} aria-hidden="true" />
          对话
        </span>
        <Tooltip label="新建对话">
          <ActionIcon
            variant="light"
            color="jade"
            size="md"
            aria-label="新建对话"
            onClick={onNew}
            data-testid="new-conversation"
          >
            <IconPlus size={17} />
          </ActionIcon>
        </Tooltip>
      </div>
      <div className="kf-conv-scroll">
        {loading ? (
          <div aria-hidden="true" style={{ padding: '4px 8px' }}>
            {[0, 1, 2, 3].map((index) => (
              <div key={index} style={{ marginBottom: 12 }}>
                <Skeleton height={13} width={`${64 + ((index * 9) % 22)}%`} mb={6} />
                <Skeleton height={9} width="42%" />
              </div>
            ))}
          </div>
        ) : error ? (
          <ErrorState compact error={error} title="对话列表加载失败" onRetry={onRetry} />
        ) : conversations.length === 0 ? (
          <div className="kf-conv-empty">
            <p>还没有对话。</p>
            <p>点击右上角「＋」，然后输入你的第一个问题。</p>
          </div>
        ) : (
          <ul className="kf-conv-list">
            {conversations.map((conversation) => {
              const active = conversation.id === activeId;
              const title = conversation.title || '未命名对话';
              return (
                <li key={conversation.id} className={`kf-conv-item ${active ? 'is-active' : ''}`}>
                  <button
                    type="button"
                    className="kf-conv-select"
                    onClick={() => onSelect(conversation.id)}
                    aria-current={active ? 'true' : undefined}
                  >
                    <span className="kf-conv-title kf-truncate" title={title}>
                      {title}
                    </span>
                    <span className="kf-conv-meta">
                      {MODE_LABEL[conversation.mode] ?? conversation.mode}
                      {typeof conversation.messageCount === 'number'
                        ? ` · ${conversation.messageCount} 条`
                        : ''}
                      {` · ${formatRelativeTime(conversation.updatedAt)}`}
                    </span>
                  </button>
                  <Menu position="bottom-end" width={148} shadow="md" withinPortal>
                    <Menu.Target>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        size="sm"
                        aria-label={`对话「${title}」的操作`}
                        className="kf-conv-action"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <IconDots size={15} />
                      </ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => onRename(conversation)}>
                        重命名
                      </Menu.Item>
                      <Menu.Divider />
                      <Menu.Item
                        color="red"
                        leftSection={<IconTrash size={14} />}
                        onClick={() => onDelete(conversation)}
                      >
                        删除对话
                      </Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/**
 * AI 知识助手 — conversation list, real POST /messages, citations that open
 * source previews, facts vs inferences, insufficient-source display, and a
 * multi-document compare mode. No model / no consent states link to settings.
 */
export function AssistantPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const convId = searchParams.get('c');
  const wide = Boolean(useMediaQuery('(min-width: 75em)'));

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendErrorCode, setSendErrorCode] = useState<string | null>(null);
  const [pending, setPending] = useState<{ convId: string | null; question: string } | null>(null);
  const [desiredMode, setDesiredMode] = useState<ChatMode>('qa');
  const [compareDraft, setCompareDraft] = useState<Record<string, string[]>>({});
  const [convDrawerOpen, setConvDrawerOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  /* ---------- queries ---------- */
  const overviewQuery = useQuery({ queryKey: QK.overview, queryFn: statsApi.overview, staleTime: 60_000 });
  const modelsQuery = useQuery({ queryKey: QK.models, queryFn: modelsApi.list, staleTime: 60_000 });
  const settingsQuery = useQuery({ queryKey: QK.settings, queryFn: settingsApi.get, staleTime: 60_000 });
  const conversationsQuery = useQuery({ queryKey: QK.conversations, queryFn: conversationsApi.list });
  const conversationQuery = useQuery({
    queryKey: QK.conversation(convId ?? 'none'),
    queryFn: () => conversationsApi.get(convId as string),
    enabled: Boolean(convId),
    retry: false,
  });
  const documentsQuery = useQuery({
    queryKey: ['documents', 'assistant-compare'],
    queryFn: () => documentsApi.list({ pageSize: 100, sort: 'recent' }),
    staleTime: 30_000,
  });

  const conversations = conversationsQuery.data?.items ?? [];
  const documents = documentsQuery.data?.items ?? [];
  const convSummary = convId ? conversations.find((conversation) => conversation.id === convId) : undefined;
  const activeConversation: Conversation | ConversationDetail | null = convId
    ? (conversationQuery.data ?? convSummary ?? null)
    : null;
  const messages = conversationQuery.data?.messages ?? [];
  const activeMode: ChatMode = convId ? (activeConversation?.mode ?? 'qa') : desiredMode;

  const enabledModels = (modelsQuery.data?.items ?? []).filter((model) => model.enabled);
  const defaultChat =
    enabledModels.find((model) => model.role === 'chat' && model.isDefault) ??
    enabledModels.find((model) => model.role === 'chat');
  const statusPending = overviewQuery.isPending && modelsQuery.isPending;
  const chatConfigured = overviewQuery.data?.ai.chatConfigured ?? Boolean(defaultChat);
  const embeddingConfigured =
    overviewQuery.data?.ai.embeddingConfigured ??
    (modelsQuery.data?.items.some((model) => model.enabled && model.role === 'embedding') ?? false);
  const consent = settingsQuery.data?.externalAiConsent ?? overviewQuery.data?.ai.externalAiConsent ?? false;
  const needsConsent = Boolean(defaultChat?.isExternal) && !consent;
  const blocked: BlockedReason = statusPending
    ? 'loading'
    : !chatConfigured
      ? 'no_model'
      : needsConsent
        ? 'no_consent'
        : null;

  const draftKey = convId ?? '__new__';
  const compareDocs = compareDraft[draftKey] ?? [];
  const setCompareDocs = (ids: string[]): void => {
    setCompareDraft((prev) => ({ ...prev, [draftKey]: ids }));
  };
  const compareOk = activeMode !== 'compare' || compareDocs.length >= 2;
  const chatLoading = Boolean(convId) && conversationQuery.isPending;
  const chatError = Boolean(convId) && conversationQuery.isError;
  const canType = blocked === null && !chatLoading && !chatError;
  const canSend =
    canType && compareOk && Boolean(input.trim()) && !sending;

  const documentOptions = documents.map((document) => ({
    value: document.id,
    label: document.title,
  }));

  /* ---------- effects ---------- */
  const sendErrorConvRef = useRef<string | null>(null);
  useEffect(() => {
    // Keep a send error visible for the conversation it belongs to, and clear a
    // stale one when the user switches to a different conversation. This must
    // NOT wipe the error of a just-created conversation when the URL `c` param
    // catches up after a failed first message (create → send → 502).
    if (sendErrorConvRef.current === convId) return;
    sendErrorConvRef.current = null;
    setSendError(null);
    setSendErrorCode(null);
  }, [convId]);

  useEffect(() => {
    const element = bodyRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages.length, pending?.question, sending, convId]);

  /* ---------- navigation ---------- */
  const selectConversation = (id: string): void => {
    setConvDrawerOpen(false);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('c', id);
        return next;
      },
      { replace: false },
    );
  };

  const startNew = (replace = false): void => {
    setSendError(null);
    setSendErrorCode(null);
    setDesiredMode('qa');
    setCompareDraft((prev) => ({ ...prev, __new__: [] }));
    setConvDrawerOpen(false);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('c');
        return next;
      },
      { replace },
    );
  };

  /* ---------- citations / copy ---------- */
  const openCitation = (citation: Citation): void => {
    navigate(
      documentPreviewPath(citation.documentId, {
        tab: 'preview',
        chunkId: citation.chunkId,
        page: citation.locator?.page ?? null,
      }),
    );
  };

  const handleCopy = async (message: Message): Promise<void> => {
    try {
      await navigator.clipboard.writeText(message.content || '');
      notifySuccess('回答已复制到剪贴板', '已复制');
    } catch {
      notifyError(new Error('浏览器未允许访问剪贴板，请手动选择文本复制。'), '复制失败');
    }
  };

  /* ---------- send ---------- */
  const send = async (): Promise<void> => {
    const question = input.trim();
    if (!question || sending) return;
    if (blocked === 'no_model') {
      setSendError('尚未配置对话模型，请先在系统设置中添加并启用一个对话模型。');
      setSendErrorCode('NO_CHAT_MODEL');
      return;
    }
    if (blocked === 'no_consent') {
      setSendError('当前对话模型是外部服务，需要先在设置中开启外部 AI 授权。');
      setSendErrorCode('EXTERNAL_AI_CONSENT_REQUIRED');
      return;
    }
    if (blocked || chatLoading || chatError) return;

    const mode: ChatMode = activeMode;
    const docs = compareDraft[convId ?? '__new__'] ?? [];
    if (mode === 'compare' && docs.length < 2) {
      setSendError('多文档对比至少需要选择 2 份资料，然后再发送问题。');
      setSendErrorCode(null);
      return;
    }

    setSending(true);
    setSendError(null);
    setSendErrorCode(null);
    setInput('');
    setPending({ convId, question });
    let targetId = convId;

    try {
      if (!targetId) {
        const created = await conversationsApi.create({ mode, title: makeTitle(question) });
        targetId = created.id;
        queryClient.setQueryData<ConversationDetail>(QK.conversation(created.id), {
          ...created,
          messages: [],
        });
        if (mode === 'compare' && docs.length > 0) {
          setCompareDraft((prev) => ({ ...prev, [created.id]: docs }));
        }
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.set('c', created.id);
            return next;
          },
          { replace: true },
        );
        setPending({ convId: created.id, question });
      }

      const response = await conversationsApi.sendMessage(targetId, {
        question,
        ...(mode === 'compare' ? { documentIds: docs, mode: 'compare' as const } : {}),
      });

      queryClient.setQueryData<ConversationDetail>(QK.conversation(targetId), (prev) => {
        const base: ConversationDetail =
          prev ??
          ({
            id: targetId as string,
            title: makeTitle(question),
            mode,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            messages: [],
          } satisfies ConversationDetail);
        const existing = base.messages ?? [];
        const incoming = [response.userMessage, response.assistantMessage].filter(
          (message) => !existing.some((item) => item.id === message.id),
        );
        return {
          ...base,
          messages: [...existing, ...incoming],
          messageCount: existing.length + incoming.length,
          updatedAt: new Date().toISOString(),
        };
      });
      setPending(null);
      void queryClient.invalidateQueries({ queryKey: QK.conversations });
      void queryClient.invalidateQueries({ queryKey: QK.conversation(targetId) });
      void queryClient.invalidateQueries({ queryKey: QK.overview });
    } catch (error) {
      setPending(null);
      if (isApiError(error) && error.code === 'EXTERNAL_AI_CONSENT_REQUIRED') {
        setSendErrorCode('EXTERNAL_AI_CONSENT_REQUIRED');
      } else if (isApiError(error) && error.code === 'NO_CHAT_MODEL') {
        setSendErrorCode('NO_CHAT_MODEL');
        void queryClient.invalidateQueries({ queryKey: QK.models });
        void queryClient.invalidateQueries({ queryKey: QK.overview });
      }
      // Remember which conversation this error belongs to so the convId effect
      // does not clear it when a new conversation's id lands in the URL.
      sendErrorConvRef.current = targetId;
      setSendError(getErrorMessage(error, '发送失败，请稍后重试。'));
      setInput((prev) => (prev.trim() ? prev : question));
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) void send();
    }
  };

  /* ---------- conversation actions ---------- */
  const handleRename = async (title: string): Promise<void> => {
    if (!renameTarget) return;
    const updated = await conversationsApi.update(renameTarget.id, { title });
    queryClient.setQueryData<ConversationDetail>(QK.conversation(updated.id), (prev) =>
      prev ? { ...prev, title: updated.title } : prev,
    );
    await queryClient.invalidateQueries({ queryKey: QK.conversations });
    notifySuccess('对话已重命名', '已保存');
  };

  const handleDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    const deletingId = deleteTarget.id;
    await conversationsApi.remove(deletingId);
    queryClient.removeQueries({ queryKey: QK.conversation(deletingId) });
    await queryClient.invalidateQueries({ queryKey: QK.conversations });
    if (convId === deletingId) startNew(true);
    notifySuccess('对话及其消息已删除', '已删除');
  };

  const validateCompareSelection = (): void => {
    setSendError(null);
    setSendErrorCode(null);
  };

  const pendingVisible = pending !== null && pending.convId === (convId ?? null);
  const showWelcome = !convId || (messages.length === 0 && !pendingVisible && !chatLoading && !chatError);

  const statusPills = (
    <span className="kf-assistant-status">
      <span className={`kf-pill ${chatConfigured ? 'kf-pill--jade' : 'kf-pill--amber'}`}>
        <IconMessageCircle size={13} aria-hidden="true" />
        {chatConfigured ? `对话模型：${defaultChat?.label ?? '已配置'}` : '对话模型未配置'}
      </span>
      <span className={`kf-pill ${embeddingConfigured ? 'kf-pill--jade' : 'kf-pill--gray'}`}>
        <IconSearch size={13} aria-hidden="true" />
        {embeddingConfigured ? '语义检索已启用' : '未配置 Embedding'}
      </span>
      <span className={`kf-pill ${consent ? 'kf-pill--jade' : 'kf-pill--gray'}`}>
        <IconShieldCheck size={13} aria-hidden="true" />
        外部 AI {consent ? '已授权' : '未授权'}
      </span>
      <Button
        component={Link}
        to="/settings?tab=ai"
        variant="default"
        size="xs"
        leftSection={<IconSettings size={14} />}
      >
        模型设置
      </Button>
    </span>
  );

  const conversationList = (
    <ConversationList
      conversations={conversations}
      activeId={convId}
      loading={conversationsQuery.isPending}
      error={conversationsQuery.error}
      onRetry={() => void conversationsQuery.refetch()}
      onSelect={selectConversation}
      onNew={() => startNew(false)}
      onRename={(conversation) => setRenameTarget(conversation)}
      onDelete={(conversation) => setDeleteTarget(conversation)}
    />
  );

  return (
    <div className="kf-page kf-assistant-page">
      <PageHeader
        eyebrow="智能洞察 · AI 知识助手"
        title="AI 知识助手"
        description={
          <>
            基于你的资料检索并回答：每个结论都附带可点击的来源引用，原文事实与模型推断开呈现，资料不足时会直接说明。
            也可以选择多份资料进行对比；只会把检索到的文本片段发送给已配置的模型，不会发送原件。
          </>
        }
        actions={statusPills}
      />

      <div className="kf-card kf-assistant-card">
        {wide ? <aside className="kf-conv-panel" aria-label="对话列表">{conversationList}</aside> : null}

        <section className="kf-chat" aria-label="对话内容">
          <header className="kf-chat-head">
            {!wide ? (
              <Button
                variant="default"
                size="sm"
                leftSection={<IconMessages size={15} />}
                onClick={() => setConvDrawerOpen(true)}
                aria-label="打开对话列表"
              >
                会话
              </Button>
            ) : null}
            <div className="kf-chat-title-wrap">
              <h2 className="kf-chat-title kf-truncate">
                {convId ? (activeConversation?.title || '未命名对话') : '新对话'}
              </h2>
              <span className={`kf-pill ${activeMode === 'compare' ? 'kf-pill--violet' : 'kf-pill--jade'}`}>
                {MODE_LABEL[activeMode]}
              </span>
            </div>
            <span className="kf-grow" />
            {convId ? (
              <span className="kf-tiny kf-muted kf-chat-updated">
                更新于 {activeConversation?.updatedAt ? formatRelativeTime(activeConversation.updatedAt) : '—'}
              </span>
            ) : null}
            {!wide ? (
              <Button
                variant="light"
                size="sm"
                leftSection={<IconPlus size={15} />}
                onClick={() => startNew(false)}
                aria-label="新建对话"
              >
                新对话
              </Button>
            ) : null}
          </header>

          {blocked === 'no_model' ? (
            <Alert
              className="kf-chat-banner"
              color="blue"
              variant="light"
              icon={<IconSparkles size={18} />}
              title="尚未配置对话模型"
            >
              <div className="kf-between kf-chat-banner-row">
                <span>AI 助手需要可用的对话模型。你仍可浏览历史对话与引用；配置模型后即可提问。</span>
                <Button
                  component={Link}
                  to="/settings?tab=ai"
                  size="sm"
                  variant="light"
                  color="blue"
                  leftSection={<IconSettings size={14} />}
                >
                  配置对话模型
                </Button>
              </div>
            </Alert>
          ) : null}
          {blocked === 'no_consent' ? (
            <Alert
              className="kf-chat-banner"
              color="orange"
              variant="light"
              icon={<IconShieldCheck size={18} />}
              title="外部 AI 调用尚未授权"
            >
              <div className="kf-between kf-chat-banner-row">
                <span>
                  当前对话模型是外部服务。开启外部 AI 授权后才会调用模型，并且只发送检索到的文本片段，不发送原件。
                </span>
                <Button
                  component={Link}
                  to="/settings?tab=ai"
                  size="sm"
                  variant="light"
                  color="orange"
                  leftSection={<IconShieldCheck size={14} />}
                >
                  查看授权设置
                </Button>
              </div>
            </Alert>
          ) : null}
          {blocked === null && !embeddingConfigured ? (
            <Alert
              className="kf-chat-banner"
              color="blue"
              variant="light"
              icon={<IconSearch size={18} />}
              title="未配置 Embedding 模型"
            >
              <div className="kf-between kf-chat-banner-row">
                <span>AI 助手将使用关键词检索获取资料片段，仍会附带来源引用；配置 Embedding 后可提升语义召回。</span>
                <Button
                  component={Link}
                  to="/settings?tab=ai"
                  size="sm"
                  variant="subtle"
                  color="blue"
                  leftSection={<IconSettings size={14} />}
                >
                  配置 Embedding
                </Button>
              </div>
            </Alert>
          ) : null}

          <div className="kf-chat-body" ref={bodyRef}>
            {chatError ? (
              <ErrorState
                error={conversationQuery.error}
                title="对话加载失败"
                onRetry={() => void conversationQuery.refetch()}
              />
            ) : chatLoading ? (
              <div className="kf-msg-list" aria-busy="true">
                {[0, 1, 2].map((index) => (
                  <div key={index} className={`kf-msg ${index % 2 === 0 ? 'kf-msg--user' : 'kf-msg--assistant'}`}>
                    <div className="kf-msg-main" style={{ width: '100%' }}>
                      <Skeleton height={index % 2 === 0 ? 44 : 96} width={index % 2 === 0 ? '58%' : '86%'} radius="lg" />
                    </div>
                  </div>
                ))}
              </div>
            ) : showWelcome ? (
              <div className="kf-chat-welcome">
                <span className="kf-chat-welcome-icon" aria-hidden="true">
                  <IconSparkles size={28} stroke={1.6} />
                </span>
                <h2 className="kf-chat-welcome-title">
                  {activeMode === 'compare' ? '挑选资料，做一次有依据的对比。' : '今天想从资料里了解什么？'}
                </h2>
                <p className="kf-chat-welcome-desc">
                  {activeMode === 'compare'
                    ? '选择至少两份资料后提问，我会比较它们的观点、共识与分歧，并为每条结论标注来源。'
                    : '我会先在你的资料中检索相关片段，再基于这些片段回答；每条结论都附带来源引用，事实与推断分开呈现。'}
                </p>
                <ul className="kf-chat-features">
                  <li>
                    <IconMessageCircle size={16} aria-hidden="true" />
                    <span>
                      <strong>引用可回溯</strong>
                      点击来源即可跳转到原文页码或片段
                    </span>
                  </li>
                  <li>
                    <IconShieldCheck size={16} aria-hidden="true" />
                    <span>
                      <strong>事实与推断分开</strong>
                      原文事实标注出处，模型推断单独提示
                    </span>
                  </li>
                  <li>
                    <IconSparkles size={16} aria-hidden="true" />
                    <span>
                      <strong>资料不足会说清</strong>
                      检索不到相关片段时不会编造来源
                    </span>
                  </li>
                </ul>
                {documents.length === 0 ? (
                  <p className="kf-chat-welcome-note">
                    知识库还没有资料，先{' '}
                    <Link to="/library?upload=1" className="kf-inline-link">
                      上传资料
                    </Link>{' '}
                    再来提问会更有效。
                  </p>
                ) : null}
                {convId && messages.length === 0 ? (
                  <p className="kf-chat-welcome-note">这个对话还没有消息，在下方输入问题开始吧。</p>
                ) : null}
              </div>
            ) : (
              <ol className="kf-msg-list" aria-label="对话消息">
                {messages.map((message) =>
                  message.role === 'user' ? (
                    <li key={message.id} className="kf-msg kf-msg--user" data-testid="chat-message">
                      <div className="kf-msg-main">
                        <div className="kf-msg-user-bubble">{message.content}</div>
                        <span className="kf-msg-time" title={formatDateTime(message.createdAt)}>
                          {formatRelativeTime(message.createdAt)}
                        </span>
                      </div>
                    </li>
                  ) : (
                    <li key={message.id} className="kf-msg kf-msg--assistant" data-testid="chat-message">
                      <span className="kf-msg-avatar" aria-hidden="true">
                        <IconSparkles size={17} />
                      </span>
                      <div className="kf-msg-main">
                        <div className="kf-msg-head">
                          <span className="kf-msg-author">KnowFlow 助手</span>
                          <span className="kf-msg-time" title={formatDateTime(message.createdAt)}>
                            {formatRelativeTime(message.createdAt)}
                          </span>
                        </div>
                        <div className="kf-msg-card">
                          <AssistantBody
                            message={message}
                            onOpenCitation={openCitation}
                            onCopy={(target) => void handleCopy(target)}
                          />
                        </div>
                      </div>
                    </li>
                  ),
                )}
                {pendingVisible && pending ? (
                  <>
                    <li className="kf-msg kf-msg--user" aria-live="polite">
                      <div className="kf-msg-main">
                        <div className="kf-msg-user-bubble kf-msg-user-bubble--pending">{pending.question}</div>
                      </div>
                    </li>
                    <li className="kf-msg kf-msg--assistant" aria-live="polite">
                      <span className="kf-msg-avatar" aria-hidden="true">
                        <IconSparkles size={17} />
                      </span>
                      <div className="kf-msg-main">
                        <div className="kf-msg-head">
                          <span className="kf-msg-author">KnowFlow 助手</span>
                        </div>
                        <div className="kf-msg-card kf-msg-typing">
                          <span className="kf-loading-dots" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </span>
                          <span>正在检索资料并生成回答，请稍候…</span>
                        </div>
                      </div>
                    </li>
                  </>
                ) : null}
              </ol>
            )}
          </div>

          <div className="kf-chat-composer">
            {sendError ? (
              <Alert
                color={sendErrorCode === 'EXTERNAL_AI_CONSENT_REQUIRED' ? 'orange' : 'red'}
                variant="light"
                icon={<IconAlertTriangle size={17} />}
                title="无法完成请求"
                role="alert"
                mb="sm"
              >
                <div className="kf-between kf-chat-error-row">
                  <span className="kf-wrap-anywhere">{sendError}</span>
                  {sendErrorCode === 'NO_CHAT_MODEL' || sendErrorCode === 'EXTERNAL_AI_CONSENT_REQUIRED' ? (
                    <Button
                      component={Link}
                      to="/settings?tab=ai"
                      size="xs"
                      variant="light"
                      color={sendErrorCode === 'EXTERNAL_AI_CONSENT_REQUIRED' ? 'orange' : 'red'}
                      leftSection={<IconSettings size={13} />}
                    >
                      前往设置
                    </Button>
                  ) : null}
                </div>
              </Alert>
            ) : null}

            {!convId ? (
              <div className="kf-new-mode-row">
                <span className="kf-tiny kf-muted">对话模式</span>
                <SegmentedControl
                  size="xs"
                  value={desiredMode}
                  onChange={(value) => {
                    setDesiredMode(value === 'compare' ? 'compare' : 'qa');
                    setSendError(null);
                    setSendErrorCode(null);
                  }}
                  data={[
                    { value: 'qa', label: '知识问答' },
                    { value: 'compare', label: '多文档对比' },
                  ]}
                  aria-label="新对话模式"
                  disabled={sending}
                />
                <span className="kf-tiny kf-muted kf-new-mode-hint">
                  {desiredMode === 'qa'
                    ? '在全部资料中检索并回答，附带引用'
                    : '选择至少 2 份资料，对比观点与差异'}
                </span>
              </div>
            ) : null}

            {activeMode === 'compare' ? (
              <div className="kf-compare-picker">
                <MultiSelect
                  label="对比资料（至少选择 2 份）"
                  placeholder={convId ? '选择要对比的资料…' : '选择要对比的资料后开始提问…'}
                  data={documentOptions}
                  value={compareDocs}
                  onChange={(value) => {
                    setCompareDocs(value);
                    validateCompareSelection();
                  }}
                  searchable
                  clearable
                  hidePickedOptions
                  nothingFoundMessage={
                    documents.length === 0 ? '知识库还没有资料，请先上传资料' : '没有匹配的资料'
                  }
                  disabled={sending || Boolean(blocked) || documentsQuery.isPending || chatError}
                  comboboxProps={{ withinPortal: true }}
                  description={
                    documentsQuery.isPending
                      ? '正在加载资料列表…'
                      : documentsQuery.isError
                        ? '资料列表加载失败，无法选择对比资料。'
                        : documents.length === 0
                          ? '还没有可对比的资料，请先上传并等待处理完成。'
                          : compareDocs.length < 2
                            ? `已选 ${compareDocs.length} 份，再选择 ${2 - compareDocs.length} 份即可开始对比。`
                            : `已选 ${compareDocs.length} 份资料。`
                  }
                  data-testid="compare-docs"
                />
                <div className="kf-compare-actions">
                  {documentsQuery.isError ? (
                    <Button
                      size="xs"
                      variant="subtle"
                      color="gray"
                      onClick={() => void documentsQuery.refetch()}
                    >
                      重新加载资料列表
                    </Button>
                  ) : null}
                  <Link to="/settings?tab=ai" className="kf-inline-link kf-tiny">
                    <IconSearch size={13} aria-hidden="true" />
                    未配置 Embedding 时将用关键词检索
                  </Link>
                </div>
              </div>
            ) : null}

            <div className="kf-chat-input-row">
              <Textarea
                className="kf-chat-input"
                aria-label="输入问题"
                placeholder={
                  blocked === 'loading'
                    ? '正在检查模型配置…'
                    : blocked === 'no_model'
                      ? '请先配置对话模型后再提问'
                      : blocked === 'no_consent'
                        ? '请先开启外部 AI 授权后再提问'
                        : chatError
                          ? '对话加载失败，请先重试或新建对话'
                          : activeMode === 'compare'
                            ? compareOk
                              ? '输入要比较的问题（Enter 发送，Shift + Enter 换行）'
                              : '先选择至少 2 份资料，再输入问题…'
                            : '输入问题，Enter 发送，Shift + Enter 换行…'
                }
                value={input}
                onChange={(event) => {
                  setInput(event.currentTarget.value);
                  if (sendError) {
                    setSendError(null);
                    setSendErrorCode(null);
                  }
                }}
                onKeyDown={handleComposerKeyDown}
                autosize
                minRows={1}
                maxRows={6}
                disabled={!canType}
                data-testid="chat-input"
              />
              <Button
                className="kf-chat-send"
                onClick={() => void send()}
                loading={sending}
                disabled={!canSend}
                leftSection={<IconSend size={16} />}
                data-testid="chat-send"
                aria-label="发送问题"
              >
                发送
              </Button>
            </div>
            <div className="kf-chat-hint">
              <span>Enter 发送 · Shift + Enter 换行</span>
              <span>
                {activeMode === 'compare' && !compareOk
                  ? '多文档对比需要至少 2 份资料'
                  : '回答由已配置的模型生成，请结合引用核对；不发送原件。'}
              </span>
            </div>
          </div>
        </section>
      </div>

      {!wide ? (
        <Drawer
          opened={convDrawerOpen}
          onClose={() => setConvDrawerOpen(false)}
          position="left"
          size={300}
          title="对话"
          padding={0}
          classNames={{ body: 'kf-conv-drawer-body' }}
          overlayProps={{ backgroundOpacity: 0.5, blur: 2 }}
        >
          {conversationList}
        </Drawer>
      ) : null}

      <TextPromptModal
        opened={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title="重命名对话"
        label="对话标题"
        description="标题仅用于在对话列表中识别，不影响消息内容与引用。"
        initialValue={renameTarget?.title ?? ''}
        placeholder="为该对话起一个便于识别的标题"
        confirmLabel="保存标题"
        maxLength={120}
        requiredMessage="请输入对话标题"
        onSubmit={handleRename}
        testId="rename-conversation"
      />

      <ConfirmModal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="删除对话"
        confirmLabel="删除对话"
        color="red"
        onConfirm={handleDelete}
      >
        <p>
          将删除对话「{deleteTarget?.title || '未命名对话'}」及其全部消息与引用记录；资料本身不会受到影响。此操作不可撤销。
        </p>
      </ConfirmModal>
    </div>
  );
}
