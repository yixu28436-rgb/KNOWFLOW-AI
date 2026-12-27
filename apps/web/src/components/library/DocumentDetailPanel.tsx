import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  MultiSelect,
  Progress,
  Select,
  Skeleton,
  Tabs,
  Text,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconBulb,
  IconDots,
  IconDownload,
  IconFileExport,
  IconFileUpload,
  IconFolder,
  IconPencil,
  IconPlayerStop,
  IconPlus,
  IconRefresh,
  IconRestore,
  IconRotateClockwise,
  IconSparkles,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { collectionsApi, documentsApi, foldersApi, jobsApi, tagsApi } from '../../api/endpoints';
import type { Collection, DocumentDetail, Folder, JobSummary, Tag } from '../../api/types';
import { triggerDownload } from '../../lib/download';
import {
  formatBytes,
  formatDateTime,
  formatRelevance,
  formatRelativeTime,
  shortHash,
} from '../../lib/format';
import { hasActiveJobs, isActiveJobStatus, normalizeJobProgress } from '../../lib/jobs';
import { extensionMeta, JOB_TYPE_LABEL } from '../../lib/labels';
import { invalidateDocumentScope, QK } from '../../lib/query';
import { notifyError, notifySuccess } from '../../lib/notify';
import { buildTree, compareByName, compareCollections, flattenTree } from '../../lib/tree';
import { ConfirmModal } from '../ConfirmModal';
import { FileTypeIcon } from '../FileTypeIcon';
import { Markdown } from '../Markdown';
import { EmptyState, ErrorState, ListSkeleton } from '../States';
import { AiStatusBadge, JobStatusBadge, ProcessingBadge } from '../StatusBadge';
import { TextPromptModal } from '../TextPromptModal';
import { DocumentPreview } from './DocumentPreview';

export type DetailTab = 'overview' | 'preview' | 'taxonomy' | 'versions' | 'jobs';

export interface DocumentDetailPanelProps {
  documentId: string;
  activeTab: DetailTab;
  onTabChange: (tab: DetailTab) => void;
  initialChunkId?: string | null;
  initialPage?: number | null;
  /** Whether the detail was opened from the trash view. */
  trash?: boolean;
  onClose: () => void;
  /** Called after the document leaves the current list (trashed, restored, purged). */
  onGone: (id: string) => void;
  onOpenDocument: (id: string) => void;
}

type ProcessMode = 'full' | 'ai' | 'embedding';

const PROCESS_LABEL: Record<ProcessMode, string> = {
  full: '完整重新处理',
  ai: '重新分析 AI',
  embedding: '重新生成向量',
};

function DetailSkeleton() {
  return (
    <div className="kf-detail" data-testid="doc-detail">
      <div className="kf-detail-head">
        <div className="kf-detail-top">
          <Skeleton height={48} width={48} radius="md" />
          <div className="kf-grow">
            <Skeleton height={18} width="72%" mb={8} />
            <Skeleton height={12} width="46%" />
          </div>
        </div>
        <Skeleton height={30} width="64%" mt="md" />
      </div>
      <div className="kf-detail-body">
        <ListSkeleton rows={3} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Overview tab                                                        */
/* ------------------------------------------------------------------ */

function aiEmptyCopy(status: DocumentDetail['aiStatus']): { title: string; desc: string } {
  switch (status) {
    case 'processing':
    case 'pending':
      return {
        title: 'AI 分析进行中',
        desc: '正在提取摘要、核心观点、术语与关键数据，完成后会自动刷新。你可以先查看预览或归类。',
      };
    case 'failed':
      return {
        title: 'AI 分析失败',
        desc: '本次 AI 知识提取没有成功。可以在「任务」中查看错误信息并重试，解析结果与原件不受影响。',
      };
    case 'skipped':
      return {
        title: '已跳过 AI 分析',
        desc: '未满足 AI 分析条件（未配置对话模型，或外部 AI 尚未授权）。配置并授权后，可点击「重新分析 AI」。',
      };
    case 'not_configured':
      return {
        title: '尚未运行 AI 分析',
        desc: '当前没有配置对话模型，因此没有自动摘要、核心观点、关键词与关键数据。配置模型后点击「重新分析 AI」即可生成；已有的解析结果与原件不受影响。',
      };
    default:
      return {
        title: 'AI 未返回可用内容',
        desc: '处理流程已结束，但没有可展示的摘要或知识点。可以尝试重新分析，或检查任务记录中的错误信息。',
      };
  }
}

interface OverviewTabProps {
  detail: DocumentDetail;
  onOpenDocument: (id: string) => void;
  onProcess: (mode: ProcessMode) => Promise<void>;
  processBusy: ProcessMode | null;
}

function OverviewTab({ detail, onOpenDocument, onProcess, processBusy }: OverviewTabProps) {
  const hasAiContent =
    Boolean(detail.summary) ||
    detail.keyPoints.length > 0 ||
    detail.keywords.length > 0 ||
    detail.terms.length > 0 ||
    detail.keyData.length > 0;
  const copy = aiEmptyCopy(detail.aiStatus);

  return (
    <div className="kf-detail-sections">
      <section className="kf-detail-section" aria-labelledby="detail-meta-title">
        <h3 id="detail-meta-title" className="kf-detail-section-title">
          基本信息
        </h3>
        <dl className="kf-meta-grid">
          <div>
            <dt>类型</dt>
            <dd>
              {extensionMeta(detail.extension).label} · {detail.mimeType}
            </dd>
          </div>
          <div>
            <dt>大小</dt>
            <dd>{formatBytes(detail.sizeBytes)}</dd>
          </div>
          <div>
            <dt>页数</dt>
            <dd>{detail.pageCount ?? '—'}</dd>
          </div>
          <div>
            <dt>文本片段</dt>
            <dd>{detail.chunkCount} 段</dd>
          </div>
          <div>
            <dt>导入时间</dt>
            <dd>{formatDateTime(detail.importedAt)}</dd>
          </div>
          <div>
            <dt>更新时间</dt>
            <dd>{formatDateTime(detail.updatedAt)}</dd>
          </div>
          <div>
            <dt>所在文件夹</dt>
            <dd>{detail.folderName ?? '未放入文件夹'}</dd>
          </div>
          <div>
            <dt>语言</dt>
            <dd>{detail.language ?? '—'}</dd>
          </div>
          <div>
            <dt>来源</dt>
            <dd>{detail.source || '—'}</dd>
          </div>
          <div>
            <dt>SHA-256</dt>
            <dd className="kf-mono" title={detail.sha256}>
              {shortHash(detail.sha256, 16)}
            </dd>
          </div>
        </dl>
        {detail.processingError ? (
          <Alert
            mt="sm"
            color="red"
            variant="light"
            icon={<IconAlertTriangle size={17} />}
            title="处理异常"
            role="alert"
          >
            <span className="kf-wrap-anywhere">{detail.processingError}</span>
          </Alert>
        ) : null}
      </section>

      {detail.collections.length > 0 || detail.tags.length > 0 ? (
        <section className="kf-detail-section" aria-label="当前归类">
          <div className="kf-chip-list">
            {detail.collections.map((collection) => (
              <span key={`c-${collection.id}`} className="kf-pill kf-pill--jade">
                {collection.name}
                {collection.origin === 'ai' && !collection.confirmed ? ' · AI 建议' : ''}
              </span>
            ))}
            {detail.tags.map((tag) => (
              <span key={`t-${tag.id}`} className="kf-pill kf-pill--gray">
                #{tag.name}
                {tag.origin === 'ai' && !tag.confirmed ? ' · AI 建议' : ''}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      {hasAiContent ? (
        <>
          {detail.summary ? (
            <section className="kf-detail-section" aria-labelledby="detail-summary-title">
              <h3 id="detail-summary-title" className="kf-detail-section-title">
                内容摘要
              </h3>
              <Markdown content={detail.summary} />
            </section>
          ) : null}

          {detail.keyPoints.length > 0 ? (
            <section className="kf-detail-section" aria-labelledby="detail-keypoints-title">
              <h3 id="detail-keypoints-title" className="kf-detail-section-title">
                核心观点
              </h3>
              <ol className="kf-keypoints">
                {detail.keyPoints.map((point, index) => (
                  <li key={`${index}-${point.slice(0, 16)}`}>
                    <span className="kf-keypoint-num" aria-hidden="true">
                      {index + 1}
                    </span>
                    <span>{point}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {detail.keywords.length > 0 ? (
            <section className="kf-detail-section" aria-labelledby="detail-keywords-title">
              <h3 id="detail-keywords-title" className="kf-detail-section-title">
                关键词
              </h3>
              <div className="kf-chip-list">
                {detail.keywords.map((keyword) => (
                  <span key={keyword} className="kf-pill kf-pill--jade">
                    {keyword}
                  </span>
                ))}
              </div>
            </section>
          ) : null}

          {detail.terms.length > 0 ? (
            <section className="kf-detail-section" aria-labelledby="detail-terms-title">
              <h3 id="detail-terms-title" className="kf-detail-section-title">
                专业术语
              </h3>
              <dl className="kf-terms">
                {detail.terms.map((term, index) => (
                  <div key={`${index}-${term.term}`}>
                    <dt>{term.term}</dt>
                    <dd>{term.explanation || '—'}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}

          {detail.keyData.length > 0 ? (
            <section className="kf-detail-section" aria-labelledby="detail-keydata-title">
              <h3 id="detail-keydata-title" className="kf-detail-section-title">
                重要数据
              </h3>
              <div className="kf-keydata-grid">
                {detail.keyData.map((item, index) => (
                  <div key={`${index}-${item.label}`} className="kf-keydata">
                    <div className="kf-keydata-label">{item.label}</div>
                    <div className="kf-keydata-value">{item.value}</div>
                    {item.evidence ? <div className="kf-keydata-evidence">{item.evidence}</div> : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {detail.analysisModel || detail.analyzedAt ? (
            <p className="kf-tiny kf-muted">
              分析模型：{detail.analysisModel ?? '—'}
              {detail.analyzedAt ? ` · 分析时间：${formatDateTime(detail.analyzedAt)}` : ''}
            </p>
          ) : null}
        </>
      ) : (
        <section className="kf-detail-section" aria-labelledby="detail-ai-empty-title">
          <h3 id="detail-ai-empty-title" className="kf-detail-section-title">
            AI 知识提取
          </h3>
          <EmptyState
            compact
            icon={<IconSparkles size={24} stroke={1.6} />}
            title={copy.title}
            description={copy.desc}
            action={
              <Group gap="sm">
                {detail.aiStatus === 'not_configured' || detail.aiStatus === 'skipped' ? (
                  <Button component={Link} to="/settings?tab=ai" size="sm" leftSection={<IconSparkles size={15} />}>
                    前往 AI 模型设置
                  </Button>
                ) : null}
                {detail.aiStatus === 'processing' || detail.aiStatus === 'pending' ? (
                  <span className="kf-loading-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="light"
                    leftSection={<IconRefresh size={15} />}
                    loading={processBusy === 'ai'}
                    onClick={() => void onProcess('ai')}
                  >
                    重新分析 AI
                  </Button>
                )}
              </Group>
            }
          />
        </section>
      )}

      <section className="kf-detail-section" aria-labelledby="detail-related-title">
        <div className="kf-between">
          <h3 id="detail-related-title" className="kf-detail-section-title">
            相关资料
          </h3>
          <span className="kf-tiny kf-muted">{detail.related.length} 条</span>
        </div>
        {detail.related.length === 0 ? (
          <p className="kf-tiny kf-muted" style={{ lineHeight: 1.7 }}>
            暂无相关资料。配置 Embedding 模型并完成处理后，会依据语义相似度与共享实体推荐相关资料；AI 提取的实体关系也会出现在知识图谱中。
          </p>
        ) : (
          <ul className="kf-related-list">
            {detail.related.map((item) => (
              <li key={item.documentId}>
                <button type="button" className="kf-related-item" onClick={() => onOpenDocument(item.documentId)}>
                  <span className="kf-related-title kf-truncate">{item.title}</span>
                  <span className="kf-related-reason">{item.reason || '内容相关'}</span>
                  <span className="kf-related-score kf-tnum" title="相关度">
                    {formatRelevance(item.score)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Taxonomy tab                                                        */
/* ------------------------------------------------------------------ */

function TaxonomyTab({
  detail,
  collections,
  tags,
}: {
  detail: DocumentDetail;
  collections: Collection[];
  tags: Tag[];
}) {
  const queryClient = useQueryClient();
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newTagOpen, setNewTagOpen] = useState(false);

  useEffect(() => {
    if (dirty) return;
    setSelectedCollections(detail.collections.map((collection) => collection.id));
    setSelectedTags(detail.tags.map((tag) => tag.id));
  }, [detail, dirty]);

  const aiCollections = detail.collections.filter((collection) => collection.origin === 'ai' && !collection.confirmed);
  const aiTags = detail.tags.filter((tag) => tag.origin === 'ai' && !tag.confirmed);
  const aiCollectionIds = new Set(aiCollections.map((collection) => collection.id));
  const aiTagIds = new Set(aiTags.map((tag) => tag.id));

  // Plain names (no hierarchy indentation) so selected pills show the exact collection name.
  const collectionOptions = flattenTree(buildTree(collections, { compare: compareCollections })).map(
    ({ node }) => ({
      value: node.id,
      label: `${node.name}${aiCollectionIds.has(node.id) ? '（AI 建议）' : ''}`,
    }),
  );
  const tagOptions = tags.map((tag) => ({
    value: tag.id,
    label: `${tag.name}${aiTagIds.has(tag.id) ? '（AI 建议）' : ''}`,
  }));

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    try {
      await documentsApi.update(detail.id, {
        collectionIds: selectedCollections,
        tagIds: selectedTags,
      });
      await invalidateDocumentScope(queryClient, detail.id);
      setDirty(false);
      notifySuccess('分类与标签已保存并确认为你的选择', '归类已更新');
    } catch (error) {
      notifyError(error, '保存归类失败');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = (): void => {
    setSelectedCollections(detail.collections.map((collection) => collection.id));
    setSelectedTags(detail.tags.map((tag) => tag.id));
    setDirty(false);
  };

  const handleCreateTag = async (name: string): Promise<void> => {
    const created = await tagsApi.create({ name });
    await queryClient.invalidateQueries({ queryKey: QK.tags });
    setSelectedTags((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
    setDirty(true);
    notifySuccess(`标签「${created.name}」已创建并选中，请保存归类。`, '标签已创建');
  };

  return (
    <div className="kf-taxonomy">
      {aiCollections.length > 0 || aiTags.length > 0 ? (
        <Alert color="orange" variant="light" icon={<IconBulb size={18} />} title="有 AI 建议待确认">
          AI 建议已为你预选（{aiCollections.length} 个分类、{aiTags.length} 个标签）。保存后这些选择会标记为你的确认；取消勾选则不会保留。
          AI 不会覆盖你已确认的归类。
        </Alert>
      ) : null}

      <section className="kf-detail-section">
        <div className="kf-between">
          <h3 className="kf-detail-section-title">知识分类</h3>
          <Link to="/collections" className="kf-inline-link kf-small">
            管理分类
          </Link>
        </div>
        <MultiSelect
          label="选择分类"
          description="可多选；分类由知识树维护，一份资料可以属于多个分类。"
          placeholder="选择分类（可搜索）"
          data={collectionOptions}
          value={selectedCollections}
          onChange={(value) => {
            setSelectedCollections(value);
            setDirty(true);
          }}
          searchable
          clearable
          hidePickedOptions
          nothingFoundMessage="没有匹配的分类"
          disabled={saving}
          comboboxProps={{ withinPortal: true }}
        />
      </section>

      <section className="kf-detail-section">
        <h3 className="kf-detail-section-title">标签</h3>
        <MultiSelect
          label="选择标签"
          description="标签用于跨分类的横向关联；新建标签后需要保存归类才会关联到这份资料。"
          placeholder="选择标签（可搜索）"
          data={tagOptions}
          value={selectedTags}
          onChange={(value) => {
            setSelectedTags(value);
            setDirty(true);
          }}
          searchable
          clearable
          hidePickedOptions
          nothingFoundMessage="没有匹配的标签，可新建"
          disabled={saving}
          comboboxProps={{ withinPortal: true }}
        />
        <Group mt="sm">
          <Button
            size="xs"
            variant="light"
            leftSection={<IconPlus size={14} />}
            onClick={() => setNewTagOpen(true)}
            disabled={saving}
          >
            新建标签并选中
          </Button>
          <span className="kf-tiny kf-muted">也可以前往标签管理统一维护</span>
        </Group>
      </section>

      <div className="kf-taxonomy-save">
        <span className="kf-tiny kf-muted" role="status">
          {dirty ? '有未保存的修改' : '当前归类已保存'}
        </span>
        <Group gap="sm">
          <Button variant="default" size="sm" disabled={!dirty || saving} onClick={handleReset}>
            重置
          </Button>
          <Button
            size="sm"
            loading={saving}
            disabled={!dirty}
            onClick={() => void handleSave()}
            data-testid="save-taxonomy"
          >
            保存归类
          </Button>
        </Group>
      </div>

      <TextPromptModal
        opened={newTagOpen}
        onClose={() => setNewTagOpen(false)}
        title="新建标签"
        label="标签名称"
        description="最多 60 个字符；同名标签（忽略大小写）会由服务器判重。"
        placeholder="例如：ETF、复盘、待读"
        confirmLabel="创建并选中"
        maxLength={60}
        onSubmit={handleCreateTag}
        testId="new-tag"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Versions tab                                                        */
/* ------------------------------------------------------------------ */

function VersionsTab({
  detail,
  uploading,
  onUpload,
}: {
  detail: DocumentDetail;
  uploading: boolean;
  onUpload: (file: File) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);

  return (
    <div className="kf-versions">
      <div className="kf-between">
        <div>
          <h3 className="kf-detail-section-title">版本历史</h3>
          <p className="kf-tiny kf-muted" style={{ marginTop: 4, lineHeight: 1.65 }}>
            上传新版本会保留旧版本；解析、AI 分析与文本摘录将基于新版本重新生成。重命名与移动不会影响版本。
          </p>
        </div>
        <input
          ref={inputRef}
          type="file"
          className="kf-sr-only"
          accept=".pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown,.csv,.png,.jpg,.jpeg"
          aria-label="选择新版本文件"
          data-testid="version-input"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) setPendingFile(file);
          }}
        />
        <Button
          size="sm"
          loading={uploading}
          leftSection={<IconFileUpload size={15} />}
          onClick={() => {
            if (pendingFile) {
              const file = pendingFile;
              setPendingFile(null);
              onUpload(file);
            } else {
              inputRef.current?.click();
            }
          }}
          data-testid="upload-version"
        >
          上传新版本
        </Button>
      </div>

      {pendingFile ? (
        <div className="kf-version-pending" role="status">
          已选择新版本文件：<strong>{pendingFile.name}</strong>（{formatBytes(pendingFile.size)}）。点击「上传新版本」开始上传；旧版本会保留。
        </div>
      ) : null}

      {detail.versions.length === 0 ? (
        <EmptyState
          compact
          title="暂无版本记录"
          description="上传新版本后，历史版本会保留在这里；当前原件始终可下载。"
        />
      ) : (
        <ul className="kf-version-list">
          {detail.versions.map((version) => (
            <li key={version.id} className="kf-version-item">
              <span className={`kf-version-no ${version.isCurrent ? 'is-current' : ''}`}>v{version.versionNo}</span>
              <div className="kf-grow">
                <div className="kf-version-name kf-truncate" title={version.originalFilename}>
                  {version.originalFilename}
                </div>
                <div className="kf-tiny kf-muted">
                  {formatBytes(version.sizeBytes)} · {formatDateTime(version.createdAt)} · SHA-256{' '}
                  <span className="kf-mono">{shortHash(version.sha256, 10)}</span>
                </div>
              </div>
              {version.isCurrent ? (
                <Badge color="jade" variant="light" size="sm" tt="none">
                  当前版本
                </Badge>
              ) : (
                <span className="kf-pill kf-pill--gray">历史版本</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Jobs tab                                                            */
/* ------------------------------------------------------------------ */

function JobCard({
  job,
  busy,
  onRetry,
  onCancel,
}: {
  job: JobSummary;
  busy: boolean;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const percent = normalizeJobProgress(job.progress);
  const active = isActiveJobStatus(job.status);
  return (
    <li className="kf-job-card">
      <div className="kf-between">
        <div className="kf-row" style={{ flexWrap: 'wrap' }}>
          <JobStatusBadge status={job.status} />
          <span className="kf-job-type">{JOB_TYPE_LABEL[job.type] ?? job.type}</span>
          {job.documentTitle ? <span className="kf-tiny kf-muted kf-truncate">{job.documentTitle}</span> : null}
        </div>
        <Group gap={4}>
          {job.status === 'queued' ? (
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              loading={busy}
              leftSection={<IconPlayerStop size={14} />}
              onClick={onCancel}
            >
              取消
            </Button>
          ) : null}
          {job.status === 'failed' || job.status === 'canceled' ? (
            <Button
              size="xs"
              variant="light"
              loading={busy}
              leftSection={<IconRotateClockwise size={14} />}
              onClick={onRetry}
            >
              重试
            </Button>
          ) : null}
        </Group>
      </div>
      {active ? (
        <Progress
          value={percent}
          color={job.status === 'running' ? 'jade' : 'gray'}
          size="sm"
          radius="xl"
          mt="xs"
          aria-label={`任务进度 ${percent}%`}
        />
      ) : null}
      <div className="kf-job-meta kf-tiny kf-muted">
        <span>创建于 {formatDateTime(job.createdAt)}</span>
        {job.attempts > 0 ? <span>尝试 {job.attempts} 次</span> : null}
        {job.finishedAt ? <span>结束于 {formatDateTime(job.finishedAt)}</span> : null}
        {active ? <span>{percent}%</span> : null}
      </div>
      {job.error ? (
        <div className="kf-job-error" role="alert">
          <IconAlertTriangle size={14} aria-hidden="true" />
          <span className="kf-wrap-anywhere">{job.error}</span>
        </div>
      ) : null}
    </li>
  );
}

function JobsTab({ documentId }: { documentId: string }) {
  const queryClient = useQueryClient();
  const [busyJob, setBusyJob] = useState<string | null>(null);
  const jobsQuery = useQuery({
    queryKey: ['jobs', { documentId }],
    queryFn: () => jobsApi.list({ documentId, limit: 50 }),
    refetchInterval: (query) => (hasActiveJobs(query.state.data?.items ?? []) ? 3000 : false),
  });

  const retry = async (id: string): Promise<void> => {
    setBusyJob(id);
    try {
      await jobsApi.retry(id);
      notifySuccess('任务已重新加入队列');
      await queryClient.invalidateQueries({ queryKey: QK.jobs });
      await queryClient.invalidateQueries({ queryKey: QK.document(documentId) });
    } catch (error) {
      notifyError(error, '重试任务失败');
    } finally {
      setBusyJob(null);
    }
  };

  const cancel = async (id: string): Promise<void> => {
    setBusyJob(id);
    try {
      await jobsApi.cancel(id);
      notifySuccess('任务已取消');
      await queryClient.invalidateQueries({ queryKey: QK.jobs });
    } catch (error) {
      notifyError(error, '取消任务失败');
    } finally {
      setBusyJob(null);
    }
  };

  const items = jobsQuery.data?.items ?? [];

  return (
    <div className="kf-jobs">
      <div className="kf-between">
        <h3 className="kf-detail-section-title">处理任务</h3>
        <span className="kf-tiny kf-muted">任务由 API 内置队列执行，关闭页面不会中断。</span>
      </div>
      {jobsQuery.isPending ? (
        <ListSkeleton rows={2} />
      ) : jobsQuery.isError ? (
        <ErrorState compact error={jobsQuery.error} onRetry={() => void jobsQuery.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          compact
          title="暂无任务记录"
          description="上传资料、重新处理或上传新版本后，任务会显示在这里。"
        />
      ) : (
        <ul className="kf-job-list">
          {items.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              busy={busyJob === job.id}
              onRetry={() => void retry(job.id)}
              onCancel={() => void cancel(job.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Detail panel                                                        */
/* ------------------------------------------------------------------ */

/**
 * Right-hand document detail panel (inline column on wide desktops, Drawer on
 * smaller screens). Metadata, AI analysis, preview, taxonomy editing, versions,
 * jobs and actions all talk to the real API.
 */
export function DocumentDetailPanel({
  documentId,
  activeTab,
  onTabChange,
  initialChunkId,
  initialPage,
  trash = false,
  onClose,
  onGone,
  onOpenDocument,
}: DocumentDetailPanelProps) {
  const queryClient = useQueryClient();
  const [renameOpen, setRenameOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveFolderId, setMoveFolderId] = useState<string | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [confirm, setConfirm] = useState<'trash' | 'permanent' | null>(null);
  const [processBusy, setProcessBusy] = useState<ProcessMode | null>(null);
  const [versionBusy, setVersionBusy] = useState(false);

  const detailQuery = useQuery({
    queryKey: QK.document(documentId),
    queryFn: () => documentsApi.get(documentId),
    refetchInterval: (query) => {
      const current = query.state.data;
      if (!current) return false;
      const processing = current.processingStatus === 'queued' || current.processingStatus === 'processing';
      const ai = current.aiStatus === 'pending' || current.aiStatus === 'processing';
      return processing || ai ? 3000 : false;
    },
  });
  const foldersQuery = useQuery({ queryKey: QK.folders, queryFn: foldersApi.list });
  const collectionsQuery = useQuery({ queryKey: QK.collections, queryFn: collectionsApi.list });
  const tagsQuery = useQuery({ queryKey: QK.tags, queryFn: tagsApi.list });

  const detail = detailQuery.data;
  const folders = foldersQuery.data?.items ?? [];
  const collections = collectionsQuery.data?.items ?? [];
  const tags = tagsQuery.data?.items ?? [];

  const refresh = async (): Promise<void> => {
    await invalidateDocumentScope(queryClient, documentId);
  };

  const handleRename = async (value: string): Promise<void> => {
    await documentsApi.update(documentId, { title: value });
    notifySuccess('标题已更新');
    await refresh();
  };

  const handleMove = async (): Promise<void> => {
    if (!detail) return;
    setMoveBusy(true);
    try {
      await documentsApi.update(documentId, { folderId: moveFolderId });
      notifySuccess(moveFolderId ? '资料已移动到所选文件夹' : '资料已移出文件夹');
      setMoveOpen(false);
      await refresh();
    } catch (error) {
      notifyError(error, '移动资料失败');
    } finally {
      setMoveBusy(false);
    }
  };

  const handleProcess = async (mode: ProcessMode): Promise<void> => {
    if (processBusy) return;
    setProcessBusy(mode);
    try {
      await documentsApi.process(documentId, mode);
      notifySuccess(`已加入处理队列：${PROCESS_LABEL[mode]}。进度可在「任务」中查看。`, '已开始处理');
      await refresh();
    } catch (error) {
      notifyError(error, `${PROCESS_LABEL[mode]}失败`);
    } finally {
      setProcessBusy(null);
    }
  };

  const handleVersionUpload = async (file: File): Promise<void> => {
    if (versionBusy) return;
    setVersionBusy(true);
    try {
      await documentsApi.uploadVersion(documentId, file);
      notifySuccess('新版本已上传，旧版本已保留，正在重新解析与建立索引。', '版本已更新');
      onTabChange('versions');
      await refresh();
    } catch (error) {
      notifyError(error, '上传新版本失败');
    } finally {
      setVersionBusy(false);
    }
  };

  const handleExport = (format: 'md' | 'json'): void => {
    triggerDownload(documentsApi.exportUrl(documentId, format));
  };

  const handleTrash = async (): Promise<void> => {
    await documentsApi.trash(documentId);
    notifySuccess('资料已移入回收站，可随时恢复', '已删除');
    await refresh();
    onGone(documentId);
  };

  const handlePermanent = async (): Promise<void> => {
    await documentsApi.permanentDelete(documentId);
    notifySuccess('资料及其派生数据已彻底删除', '已彻底删除');
    await refresh();
    onGone(documentId);
  };

  const handleRestore = async (): Promise<void> => {
    try {
      await documentsApi.restore(documentId);
      notifySuccess('资料已恢复到资料库', '已恢复');
      await refresh();
      onGone(documentId);
    } catch (error) {
      notifyError(error, '恢复资料失败');
    }
  };

  if (detailQuery.isPending) return <DetailSkeleton />;

  if (detailQuery.isError || !detail) {
    return (
      <div className="kf-detail" data-testid="doc-detail">
        <div className="kf-detail-head">
          <div className="kf-detail-top">
            <div className="kf-grow" />
            <Tooltip label="关闭详情">
              <ActionIcon variant="subtle" color="gray" aria-label="关闭资料详情" onClick={onClose}>
                <IconX size={18} />
              </ActionIcon>
            </Tooltip>
          </div>
        </div>
        <ErrorState
          error={detailQuery.error}
          title="资料详情加载失败"
          onRetry={() => void detailQuery.refetch()}
        />
      </div>
    );
  }

  const folderOptions = flattenTree(buildTree(folders, { compare: compareByName })).map(({ node, depth }) => ({
    value: node.id,
    label: `${'　'.repeat(depth)}${node.name}`,
  }));
  const downloadUrl = documentsApi.fileUrl(documentId, { download: true });

  return (
    <div className="kf-detail" data-testid="doc-detail">
      <div className="kf-detail-head">
        <div className="kf-detail-top">
          <FileTypeIcon extension={detail.extension} size="lg" />
          <div className="kf-detail-title-wrap">
            <h2 className="kf-detail-title">{detail.title}</h2>
            <div className="kf-detail-filename kf-truncate" title={detail.originalFilename}>
              {detail.originalFilename}
            </div>
          </div>
          <div className="kf-detail-top-actions">
            <Tooltip label="下载原件">
              <ActionIcon
                variant="default"
                aria-label="下载原件"
                onClick={() => triggerDownload(downloadUrl)}
              >
                <IconDownload size={17} />
              </ActionIcon>
            </Tooltip>
            <Menu position="bottom-end" width={252} shadow="md" withinPortal>
              <Menu.Target>
                <ActionIcon variant="default" aria-label="更多资料操作" data-testid="doc-more-menu">
                  <IconDots size={18} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconPencil size={15} />} onClick={() => setRenameOpen(true)}>
                  重命名
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconFolder size={15} />}
                  onClick={() => {
                    setMoveFolderId(detail.folderId);
                    setMoveOpen(true);
                  }}
                >
                  移动到文件夹
                </Menu.Item>
                <Menu.Divider />
                <Menu.Label>导出</Menu.Label>
                <Menu.Item leftSection={<IconFileExport size={15} />} onClick={() => handleExport('md')}>
                  导出 Markdown
                </Menu.Item>
                <Menu.Item leftSection={<IconFileExport size={15} />} onClick={() => handleExport('json')}>
                  导出 JSON
                </Menu.Item>
                <Menu.Divider />
                <Menu.Label>重新处理</Menu.Label>
                <Menu.Item
                  leftSection={<IconRefresh size={15} />}
                  disabled={processBusy !== null}
                  onClick={() => void handleProcess('full')}
                >
                  完整重新处理
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconSparkles size={15} />}
                  disabled={processBusy !== null}
                  onClick={() => void handleProcess('ai')}
                >
                  重新分析 AI
                </Menu.Item>
                <Menu.Item
                  leftSection={<IconRefresh size={15} />}
                  disabled={processBusy !== null}
                  onClick={() => void handleProcess('embedding')}
                >
                  重新生成向量
                </Menu.Item>
                <Menu.Divider />
                {trash ? (
                  <>
                    <Menu.Item leftSection={<IconRestore size={15} />} onClick={() => void handleRestore()}>
                      恢复到资料库
                    </Menu.Item>
                    <Menu.Item
                      color="red"
                      leftSection={<IconTrash size={15} />}
                      onClick={() => setConfirm('permanent')}
                    >
                      彻底删除…
                    </Menu.Item>
                  </>
                ) : (
                  <Menu.Item
                    color="red"
                    leftSection={<IconTrash size={15} />}
                    onClick={() => setConfirm('trash')}
                  >
                    移入回收站…
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
            <Tooltip label="关闭详情">
              <ActionIcon variant="subtle" color="gray" aria-label="关闭资料详情" onClick={onClose}>
                <IconX size={18} />
              </ActionIcon>
            </Tooltip>
          </div>
        </div>

        <div className="kf-detail-badges">
          <ProcessingBadge status={detail.processingStatus} />
          <AiStatusBadge status={detail.aiStatus} />
          {detail.folderName && !trash && detail.folderId ? (
            <Link to={`/library?folderId=${encodeURIComponent(detail.folderId)}`} className="kf-pill kf-pill--gray">
              <IconFolder size={12} aria-hidden="true" />
              {detail.folderName}
            </Link>
          ) : null}
          {trash ? <span className="kf-pill kf-pill--amber">回收站</span> : null}
          <span className="kf-tiny kf-muted" style={{ marginLeft: 'auto' }}>
            更新于 {formatRelativeTime(detail.updatedAt)}
          </span>
        </div>
      </div>

      <Tabs
        value={activeTab}
        onChange={(value) => {
          if (value) onTabChange(value as DetailTab);
        }}
        variant="default"
        className="kf-detail-tabs"
        classNames={{
          list: 'kf-detail-tabs-list',
          tab: 'kf-detail-tabs-tab',
          panel: 'kf-detail-tabs-panel',
        }}
        keepMounted={false}
      >
        <Tabs.List>
          <Tabs.Tab value="overview">概览</Tabs.Tab>
          <Tabs.Tab value="preview">预览</Tabs.Tab>
          <Tabs.Tab value="taxonomy">归类</Tabs.Tab>
          <Tabs.Tab value="versions">版本{detail.versions.length > 0 ? ` (${detail.versions.length})` : ''}</Tabs.Tab>
          <Tabs.Tab value="jobs">任务</Tabs.Tab>
        </Tabs.List>
        <div className="kf-detail-body">
          <Tabs.Panel value="overview">
            <OverviewTab
              detail={detail}
              onOpenDocument={onOpenDocument}
              onProcess={handleProcess}
              processBusy={processBusy}
            />
          </Tabs.Panel>
          <Tabs.Panel value="preview">
            <DocumentPreview
              documentId={documentId}
              title={detail.title}
              extension={detail.extension}
              initialChunkId={initialChunkId}
              initialPage={initialPage}
            />
          </Tabs.Panel>
          <Tabs.Panel value="taxonomy">
            <TaxonomyTab detail={detail} collections={collections} tags={tags} />
          </Tabs.Panel>
          <Tabs.Panel value="versions">
            <VersionsTab detail={detail} uploading={versionBusy} onUpload={(file) => void handleVersionUpload(file)} />
          </Tabs.Panel>
          <Tabs.Panel value="jobs">
            <JobsTab documentId={documentId} />
          </Tabs.Panel>
        </div>
      </Tabs>

      <TextPromptModal
        opened={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="重命名资料"
        label="资料标题"
        description="只修改显示标题；原始文件名与文件内容保持不变。"
        initialValue={detail.title}
        confirmLabel="保存标题"
        maxLength={200}
        onSubmit={handleRename}
        testId="rename-doc"
      />

      <Modal
        opened={moveOpen}
        onClose={() => {
          if (!moveBusy) setMoveOpen(false);
        }}
        title={<span style={{ fontWeight: 700 }}>移动到文件夹</span>}
        size="md"
        closeOnClickOutside={!moveBusy}
        closeOnEscape={!moveBusy}
        withCloseButton={!moveBusy}
      >
        <div className="kf-stack">
          <Select
            label="目标文件夹"
            placeholder="选择目标文件夹"
            data={[{ value: '__root__', label: '不放入文件夹（根目录）' }, ...folderOptions]}
            value={moveFolderId ?? '__root__'}
            onChange={(value) => setMoveFolderId(value && value !== '__root__' ? value : null)}
            searchable
            nothingFoundMessage="没有匹配的文件夹"
            disabled={moveBusy}
            description={`当前文件夹：${detail.folderName ?? '未放入文件夹'}`}
          />
          <Group justify="flex-end" gap="sm" mt="md">
            <Button variant="default" onClick={() => setMoveOpen(false)} disabled={moveBusy}>
              取消
            </Button>
            <Button onClick={() => void handleMove()} loading={moveBusy} data-testid="move-doc-submit">
              移动
            </Button>
          </Group>
        </div>
      </Modal>

      <ConfirmModal
        opened={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm === 'permanent' ? '彻底删除资料' : '移入回收站'}
        confirmLabel={confirm === 'permanent' ? '彻底删除' : '移入回收站'}
        color={confirm === 'permanent' ? 'red' : 'orange'}
        requireText={confirm === 'permanent' ? detail.title : undefined}
        requireLabel={confirm === 'permanent' ? `请输入资料标题「${detail.title}」以确认` : undefined}
        requirePlaceholder={detail.title}
        warning={
          confirm === 'permanent'
            ? '彻底删除会移除数据库记录、向量、复习卡片与关联，原件在无引用后清理，无法恢复。'
            : undefined
        }
        onConfirm={async () => {
          if (confirm === 'trash') await handleTrash();
          else if (confirm === 'permanent') await handlePermanent();
        }}
      >
        {confirm === 'trash' ? (
          <Text size="sm">
            将把「{detail.title}」移入回收站。资料会从搜索、问答与图谱中排除；之后可以在回收站中恢复。
          </Text>
        ) : (
          <Text size="sm">
            即将彻底删除「{detail.title}」。这是不可撤销的操作；如果只是暂时不需要，请改用「移入回收站」。
          </Text>
        )}
      </ConfirmModal>
    </div>
  );
}
