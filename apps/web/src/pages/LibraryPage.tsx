import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMediaQuery } from '@mantine/hooks';
import {
  ActionIcon,
  Button,
  Checkbox,
  Drawer,
  Group,
  Menu,
  Modal,
  Pagination,
  SegmentedControl,
  Select,
  Table,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconChevronRight,
  IconCloudUpload,
  IconDots,
  IconDownload,
  IconEye,
  IconFile,
  IconFolder,
  IconFolders,
  IconLayoutList,
  IconPlus,
  IconRefresh,
  IconRestore,
  IconSearch,
  IconTable,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { documentsApi, foldersApi, collectionsApi, settingsApi, statsApi, tagsApi } from '../api/endpoints';
import type { DocumentSummary, Folder, UploadResponse } from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import { TextPromptModal } from '../components/TextPromptModal';
import { FileTypeIcon } from '../components/FileTypeIcon';
import { AiStatusBadge, ProcessingBadge } from '../components/StatusBadge';
import { PageHeader } from '../components/PageHeader';
import { FolderTree } from '../components/library/FolderTree';
import { UploadModal } from '../components/library/UploadModal';
import { DocumentDetailPanel, type DetailTab } from '../components/library/DocumentDetailPanel';
import { triggerDownload } from '../lib/download';
import { formatBytes, formatRelativeTime } from '../lib/format';
import { extensionMeta } from '../lib/labels';
import { DOCUMENT_STATUS_OPTIONS, DOCUMENT_TYPE_OPTIONS, SORT_OPTIONS } from '../lib/labels';
import { notifyError, notifyInfo, notifySuccess } from '../lib/notify';
import {
  invalidateDocumentScope,
  invalidateKeys,
  QK,
} from '../lib/query';
import {
  buildTree,
  collectDescendantIds,
  compareByName,
  compareCollections,
  findPath,
  flattenTree,
} from '../lib/tree';

const PAGE_SIZE = 20;

/* ------------------------------------------------------------------ */
/* Small presentational helpers                                        */
/* ------------------------------------------------------------------ */

function TaxonomyChips({ doc, max = 3 }: { doc: DocumentSummary; max?: number }) {
  const items = [
    ...doc.collections.map((collection) => ({
      key: `c-${collection.id}`,
      label: collection.name,
      tone: 'jade',
    })),
    ...doc.tags.map((tag) => ({ key: `t-${tag.id}`, label: `#${tag.name}`, tone: 'gray' })),
  ];
  if (items.length === 0) return null;
  const visible = items.slice(0, max);
  return (
    <span className="kf-chip-list kf-doc-taxonomy">
      {visible.map((item) => (
        <span key={item.key} className={`kf-pill kf-pill--${item.tone}`}>
          {item.label}
        </span>
      ))}
      {items.length > max ? <span className="kf-pill kf-pill--gray">+{items.length - max}</span> : null}
    </span>
  );
}

interface RowMenuProps {
  doc: DocumentSummary;
  trash: boolean;
  busy: boolean;
  onPreview: () => void;
  onDownload: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onPermanent: () => void;
  onReprocess: () => void;
}

function RowActionsMenu({
  doc,
  trash,
  busy,
  onPreview,
  onDownload,
  onTrash,
  onRestore,
  onPermanent,
  onReprocess,
}: RowMenuProps) {
  return (
    <Menu position="bottom-end" width={190} shadow="md" withinPortal>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="md"
          aria-label={`资料「${doc.title}」的操作`}
          onClick={(event) => event.stopPropagation()}
        >
          <IconDots size={17} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<IconEye size={15} />} onClick={onPreview}>
          预览
        </Menu.Item>
        <Menu.Item leftSection={<IconDownload size={15} />} onClick={onDownload}>
          下载原件
        </Menu.Item>
        {trash ? (
          <>
            <Menu.Item leftSection={<IconRestore size={15} />} onClick={onRestore}>
              恢复到资料库
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={onPermanent}>
              彻底删除…
            </Menu.Item>
          </>
        ) : (
          <>
            <Menu.Item
              leftSection={<IconRefresh size={15} />}
              onClick={onReprocess}
              disabled={busy}
            >
              {busy ? '正在加入队列…' : '重新处理'}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={onTrash}>
              移入回收站…
            </Menu.Item>
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/* ------------------------------------------------------------------ */
/* Library page                                                        */
/* ------------------------------------------------------------------ */

/**
 * 全部资料 — folder tree + filters + list/table + detail panel/drawer.
 * All list state lives in the URL (`q`, `folderId`, `collectionId`, `tagId`,
 * `type`, `status`, `sort`, `trash`, `page`, `view`, `doc`, `tab`, `chunk`,
 * `previewPage`), so search/citation deep links and browser back/forward work.
 */
export function LibraryPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const routeParams = useParams<{ documentId?: string }>();
  const isDeep = Boolean(routeParams.documentId);
  const [searchParams, setSearchParams] = useSearchParams();

  /* ---------- URL-derived state ---------- */
  const q = searchParams.get('q') ?? '';
  const folderId = searchParams.get('folderId');
  const collectionId = searchParams.get('collectionId');
  const tagId = searchParams.get('tagId');
  const type = searchParams.get('type');
  const status = searchParams.get('status');
  const sortRaw = searchParams.get('sort');
  const sort: 'recent' | 'title' | 'size' = sortRaw === 'title' || sortRaw === 'size' ? sortRaw : 'recent';
  const trash = searchParams.get('trash') === '1';
  const parsedPage = Number.parseInt(searchParams.get('page') ?? '1', 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const view: 'list' | 'table' = searchParams.get('view') === 'table' ? 'table' : 'list';
  const docId = isDeep ? (routeParams.documentId ?? null) : searchParams.get('doc');
  const tabParam = searchParams.get('tab');
  const chunkParam = searchParams.get('chunk');
  const parsedPreviewPage = Number.parseInt(searchParams.get('previewPage') ?? '', 10);
  const previewPage =
    Number.isFinite(parsedPreviewPage) && parsedPreviewPage > 0 ? parsedPreviewPage : null;
  const activeTab: DetailTab =
    tabParam === 'preview' || tabParam === 'taxonomy' || tabParam === 'versions' || tabParam === 'jobs'
      ? tabParam
      : tabParam === 'overview'
        ? 'overview'
        : chunkParam || previewPage
          ? 'preview'
          : 'overview';
  const uploadRequested = searchParams.get('upload') === '1';

  /* ---------- responsive layout switches ---------- */
  const wideFolders = Boolean(useMediaQuery('(min-width: 75em)'));
  const wideDetail = Boolean(useMediaQuery('(min-width: 88em)'));
  const mobile = Boolean(useMediaQuery('(max-width: 40em)'));

  /* ---------- local UI state ---------- */
  const [searchText, setSearchText] = useState(q);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [folderDrawerOpen, setFolderDrawerOpen] = useState(false);
  const [folderPrompt, setFolderPrompt] = useState<
    { mode: 'create'; parentId: string | null } | { mode: 'rename'; folder: Folder } | null
  >(null);
  const [moveFolder, setMoveFolder] = useState<Folder | null>(null);
  const [moveFolderParent, setMoveFolderParent] = useState<string>('__root__');
  const [moveFolderBusy, setMoveFolderBusy] = useState(false);
  const [folderDelete, setFolderDelete] = useState<Folder | null>(null);
  const [trashConfirmIds, setTrashConfirmIds] = useState<string[] | null>(null);
  const [permanentConfirm, setPermanentConfirm] = useState<{
    ids: string[];
    label: string;
    requireText: string;
  } | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [processingIds, setProcessingIds] = useState<Set<string>>(new Set());
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [batchMoveTarget, setBatchMoveTarget] = useState<string>('__root__');
  const [batchMoveBusy, setBatchMoveBusy] = useState(false);
  const dragDepth = useRef(0);

  /* ---------- URL helpers ---------- */
  const updateParams = useCallback(
    (patch: Record<string, string | null>, options: { replace?: boolean } = {}) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: options.replace ?? true },
      );
    },
    [setSearchParams],
  );

  const setFilter = useCallback(
    (patch: Record<string, string | null>) => {
      const cleared = { page: null, doc: null, tab: null, chunk: null, previewPage: null };
      if (isDeep) {
        // On a /documents/:id deep link, changing filters returns to the library list.
        const params = new URLSearchParams(searchParams);
        for (const [key, value] of Object.entries({ ...patch, ...cleared })) {
          if (value === null || value === '') params.delete(key);
          else params.set(key, value);
        }
        const qs = params.toString();
        navigate(`/library${qs ? `?${qs}` : ''}`, { replace: true });
        return;
      }
      updateParams({ ...patch, ...cleared }, { replace: true });
    },
    [isDeep, navigate, searchParams, updateParams],
  );

  const clearFilters = useCallback(() => {
    setSearchText('');
    setFilter({ q: null, type: null, collectionId: null, tagId: null, status: null });
  }, [setFilter]);

  const openDoc = useCallback(
    (
      id: string,
      options: { tab?: DetailTab; chunk?: string | null; previewPage?: number | null; replace?: boolean } = {},
    ) => {
      const tab = options.tab && options.tab !== 'overview' ? options.tab : null;
      const chunk = options.chunk ?? null;
      const preview = options.previewPage ? String(options.previewPage) : null;
      const replace = options.replace ?? false;
      if (isDeep) {
        // Keep the /documents/:id deep-link URL; only the detail tabs/chunk live in the query string.
        const params = new URLSearchParams();
        if (tab) params.set('tab', tab);
        if (chunk) params.set('chunk', chunk);
        if (preview) params.set('previewPage', preview);
        const qs = params.toString();
        navigate(`/documents/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`, { replace });
        return;
      }
      updateParams({ doc: id, tab, chunk, previewPage: preview }, { replace });
    },
    [isDeep, navigate, updateParams],
  );

  const closeDoc = useCallback(() => {
    if (isDeep) {
      navigate('/library', { replace: true });
      return;
    }
    updateParams({ doc: null, tab: null, chunk: null, previewPage: null }, { replace: true });
  }, [isDeep, navigate, updateParams]);

  const handleTabChange = useCallback(
    (tab: DetailTab) => {
      updateParams(
        { tab: tab === 'overview' ? null : tab, chunk: null, previewPage: null },
        { replace: true },
      );
    },
    [updateParams],
  );

  const handleOpenRelated = useCallback(
    (id: string) => {
      if (isDeep) {
        navigate(`/documents/${encodeURIComponent(id)}`, { replace: true });
        return;
      }
      updateParams({ doc: id, tab: null, chunk: null, previewPage: null }, { replace: true });
    },
    [isDeep, navigate, updateParams],
  );

  /* ---------- queries ---------- */
  const documentsQuery = useQuery({
    queryKey: ['documents', { q, folderId, collectionId, tagId, type, status, sort, trash, page, view, pageSize: PAGE_SIZE }],
    queryFn: () =>
      documentsApi.list({
        q: q || undefined,
        folderId: folderId ?? undefined,
        collectionId: collectionId ?? undefined,
        tagId: tagId ?? undefined,
        type: type ?? undefined,
        status: status ?? undefined,
        sort,
        trash: trash ? 1 : 0,
        page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const current = query.state.data;
      return current?.items.some(
        (document) => document.processingStatus === 'queued' || document.processingStatus === 'processing',
      )
        ? 3000
        : false;
    },
  });
  const foldersQuery = useQuery({ queryKey: QK.folders, queryFn: foldersApi.list });
  const collectionsQuery = useQuery({ queryKey: QK.collections, queryFn: collectionsApi.list });
  const tagsQuery = useQuery({ queryKey: QK.tags, queryFn: tagsApi.list });
  const settingsQuery = useQuery({ queryKey: QK.settings, queryFn: settingsApi.get, staleTime: 60_000 });
  const overviewQuery = useQuery({ queryKey: QK.overview, queryFn: statsApi.overview, staleTime: 60_000 });

  const folders = foldersQuery.data?.items ?? [];
  const collections = collectionsQuery.data?.items ?? [];
  const tags = tagsQuery.data?.items ?? [];
  const documents = documentsQuery.data?.items ?? [];
  const total = documentsQuery.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const activeFolder = folderId ? (folders.find((folder) => folder.id === folderId) ?? null) : null;
  const folderPath = folderId ? findPath(folders, folderId) : [];

  const collectionFlat = flattenTree(buildTree(collections, { compare: compareCollections }));
  const collectionOptions = collectionFlat.map(({ node, depth }) => ({
    value: node.id,
    label: `${'　'.repeat(depth)}${node.name}`,
  }));
  const tagOptions = tags.map((tag) => ({ value: tag.id, label: tag.name }));
  const folderOptions = flattenTree(buildTree(folders, { compare: compareByName })).map(({ node, depth }) => ({
    value: node.id,
    label: `${'　'.repeat(depth)}${node.name}`,
  }));
  const activeCollectionName = collectionId
    ? (collectionFlat.find((item) => item.node.id === collectionId)?.node.name ?? '已选分类')
    : null;
  const activeTagName = tagId ? (tags.find((tag) => tag.id === tagId)?.name ?? '已选标签') : null;
  const activeTypeLabel = type
    ? (DOCUMENT_TYPE_OPTIONS.find((option) => option.value === type)?.label ?? type)
    : null;
  const activeStatusLabel = status
    ? (DOCUMENT_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status)
    : null;

  /* ---------- effects ---------- */
  // Sync the search box when q changes from outside (e.g. header/home links).
  useEffect(() => {
    setSearchText(q);
  }, [q]);

  // Debounced search: push q into the URL after typing pauses.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (searchText.trim() !== q) {
        setFilter({ q: searchText.trim() || null });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchText, q, setFilter]);

  // Clear bulk selection when the result set context changes.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [q, folderId, collectionId, tagId, type, status, trash, page, sort]);

  // Clamp out-of-range pages after deletions.
  useEffect(() => {
    if (!documentsQuery.data) return;
    if (total > 0 && page > pages) {
      updateParams({ page: pages > 1 ? String(pages) : null }, { replace: true });
    }
  }, [documentsQuery.data, total, pages, page, updateParams]);

  // `/library?upload=1` (header/home links) opens the upload dialog, then cleans the URL.
  useEffect(() => {
    if (!uploadRequested) return;
    setUploadFiles([]);
    setUploadOpen(true);
    updateParams({ upload: null }, { replace: true });
  }, [uploadRequested, updateParams]);

  /* ---------- actions ---------- */
  const invalidateLibrary = async (): Promise<void> => {
    await invalidateKeys(queryClient, [QK.documents, QK.folders, QK.collections, QK.tags, QK.overview, QK.knowledge]);
  };

  const openUpload = (files: File[] = []): void => {
    setUploadFiles(files);
    setUploadOpen(true);
  };

  const handleUploaded = (response: UploadResponse): void => {
    void invalidateDocumentScope(queryClient);
    const parts: string[] = [];
    if (response.uploaded.length > 0) parts.push(`${response.uploaded.length} 份已上传`);
    if (response.duplicates.length > 0) parts.push(`${response.duplicates.length} 份重复`);
    if (response.failed.length > 0) parts.push(`${response.failed.length} 份失败`);
    if (response.uploaded.length > 0) {
      notifySuccess(`${parts.join('，')}。资料正在后台解析与索引。`, '上传完成');
    } else if (parts.length > 0) {
      notifyInfo(parts.join('，'), '上传结果');
    }
  };

  const runBatch = async (
    ids: string[],
    action: (id: string) => Promise<unknown>,
    successText: string,
    title: string,
  ): Promise<void> => {
    const results = await Promise.allSettled(ids.map((id) => action(id)));
    const ok = results.filter((result) => result.status === 'fulfilled').length;
    const failed = results.length - ok;
    await invalidateDocumentScope(queryClient);
    if (ok > 0) {
      notifySuccess(ids.length === 1 ? successText : `${ok} 份资料${successText}`, title);
    }
    if (failed > 0) {
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      const reason = rejected?.reason ?? new Error('操作失败');
      if (ok === 0) throw reason;
      notifyError(reason, `${failed} 份资料操作失败`, '部分资料可能已被移动或删除，请刷新列表后重试。');
    }
  };

  const runTrash = async (ids: string[]): Promise<void> => {
    await runBatch(ids, (id) => documentsApi.trash(id), '已移入回收站', '已移入回收站');
    setSelectedIds(new Set());
    if (docId && ids.includes(docId)) closeDoc();
  };

  const runRestore = async (ids: string[]): Promise<void> => {
    try {
      await runBatch(ids, (id) => documentsApi.restore(id), '已恢复到资料库', '已恢复');
      setSelectedIds(new Set());
      if (docId && ids.includes(docId)) closeDoc();
    } catch (error) {
      notifyError(error, '恢复资料失败');
    }
  };

  const runPermanent = async (ids: string[]): Promise<void> => {
    await runBatch(ids, (id) => documentsApi.permanentDelete(id), '已彻底删除', '已彻底删除');
    setSelectedIds(new Set());
    if (docId && ids.includes(docId)) closeDoc();
  };

  const handleRowProcess = async (id: string): Promise<void> => {
    setProcessingIds((prev) => new Set(prev).add(id));
    try {
      await documentsApi.process(id, 'full');
      notifySuccess('资料已重新加入处理队列，可在详情「任务」中查看进度。', '已开始处理');
      await invalidateDocumentScope(queryClient, id);
    } catch (error) {
      notifyError(error, '重新处理失败');
    } finally {
      setProcessingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleFolderPromptSubmit = async (name: string): Promise<void> => {
    if (!folderPrompt) return;
    if (folderPrompt.mode === 'create') {
      await foldersApi.create({ name, parentId: folderPrompt.parentId });
      notifySuccess(folderPrompt.parentId ? '子文件夹已创建' : '文件夹已创建', name);
    } else {
      await foldersApi.update(folderPrompt.folder.id, { name });
      notifySuccess('文件夹已重命名', name);
    }
    await invalidateLibrary();
  };

  const handleMoveFolder = async (): Promise<void> => {
    if (!moveFolder) return;
    setMoveFolderBusy(true);
    try {
      await foldersApi.update(moveFolder.id, {
        parentId: moveFolderParent === '__root__' ? null : moveFolderParent,
      });
      notifySuccess('文件夹已移动', moveFolder.name);
      setMoveFolder(null);
      await invalidateLibrary();
    } catch (error) {
      notifyError(error, '移动文件夹失败');
    } finally {
      setMoveFolderBusy(false);
    }
  };

  const deleteFolder = async (folder: Folder): Promise<void> => {
    await foldersApi.remove(folder.id);
    if (folderId === folder.id) {
      updateParams({ folderId: null, page: null }, { replace: true });
    }
    notifySuccess('文件夹已删除', folder.name);
    await invalidateLibrary();
  };

  const requestDeleteFolder = (folder: Folder): void => {
    const hasChildren = folders.some((item) => item.parentId === folder.id);
    if (hasChildren) {
      notifyInfo('该文件夹下还有子文件夹，请先移走或删除子文件夹后再试。', '无法删除文件夹');
      return;
    }
    setFolderDelete(folder);
  };

  const selectFolder = (id: string | null): void => {
    setFolderDrawerOpen(false);
    if (isDeep) {
      const params = new URLSearchParams();
      if (id) params.set('folderId', id);
      const qs = params.toString();
      navigate(`/library${qs ? `?${qs}` : ''}`, { replace: true });
      return;
    }
    updateParams(
      {
        folderId: id,
        trash: null,
        page: null,
        doc: null,
        tab: null,
        chunk: null,
        previewPage: null,
      },
      { replace: true },
    );
  };

  const selectTrash = (): void => {
    setFolderDrawerOpen(false);
    if (isDeep) {
      navigate('/library?trash=1', { replace: true });
      return;
    }
    updateParams(
      {
        trash: '1',
        folderId: null,
        page: null,
        doc: null,
        tab: null,
        chunk: null,
        previewPage: null,
      },
      { replace: true },
    );
  };

  const handleBatchMove = async (): Promise<void> => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const folderValue = batchMoveTarget === '__root__' ? null : batchMoveTarget;
    setBatchMoveBusy(true);
    const results = await Promise.allSettled(
      ids.map((id) => documentsApi.update(id, { folderId: folderValue })),
    );
    setBatchMoveBusy(false);
    const ok = results.filter((result) => result.status === 'fulfilled').length;
    const failed = results.length - ok;
    await invalidateDocumentScope(queryClient);
    if (ok > 0) {
      notifySuccess(`${ok} 份资料已移动`, '移动完成');
      setBatchMoveOpen(false);
      setSelectedIds(new Set());
    }
    if (failed > 0) {
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      const reason = rejected?.reason ?? new Error('部分资料移动失败');
      if (ok === 0) notifyError(reason, '移动失败');
      else notifyError(reason, `${failed} 份资料移动失败`, '请刷新列表后重试。');
    }
  };

  /* ---------- selection ---------- */
  const allSelected = documents.length > 0 && documents.every((document) => selectedIds.has(document.id));
  const someSelected = documents.some((document) => selectedIds.has(document.id));
  const toggleSelect = (id: string, checked: boolean): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const toggleAll = (checked: boolean): void => {
    setSelectedIds(checked ? new Set(documents.map((document) => document.id)) : new Set());
  };

  /* ---------- row click / drag & drop ---------- */
  const handleRowClick = (event: ReactMouseEvent<HTMLElement>, id: string): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, label, [role="menuitem"], [role="menu"]')) return;
    openDoc(id);
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (trash || !event.dataTransfer.types.includes('Files')) return;
    dragDepth.current += 1;
    setDragActive(true);
  };
  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (trash || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes('Files')) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };
  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (trash) return;
    if (!event.dataTransfer.files || event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    openUpload(Array.from(event.dataTransfer.files));
  };

  /* ---------- derived labels ---------- */
  const hasFilters = Boolean(q || type || collectionId || tagId || status);
  const title = trash ? '回收站' : activeFolder ? activeFolder.name : '全部资料';
  const eyebrow = trash ? '知识空间 · 回收站' : activeFolder ? '知识空间 · 文件夹' : '知识空间';
  const countLabel = documentsQuery.data ? `共 ${total} 份资料` : '正在加载…';
  const description: ReactNode = trash ? (
    <>
      回收站中的资料不会出现在搜索、问答与图谱中。可以恢复，或彻底删除；彻底删除需要再次确认。 · {countLabel}
    </>
  ) : activeFolder ? (
    <span className="kf-library-desc">
      <span className="kf-crumbs" aria-label="文件夹路径">
        <button type="button" className="kf-crumb" onClick={() => selectFolder(null)}>
          全部资料
        </button>
        {folderPath.map((folder) => (
          <Fragment key={folder.id}>
            <IconChevronRight size={12} aria-hidden="true" />
            <button
              type="button"
              className="kf-crumb"
              aria-current={folder.id === folderId ? 'location' : undefined}
              onClick={() => selectFolder(folder.id)}
            >
              {folder.name}
            </button>
          </Fragment>
        ))}
      </span>
      <span> · {countLabel}</span>
    </span>
  ) : (
    <>管理全部资料：按文件夹、分类、标签与状态筛选；点击资料查看详情、预览、归类、版本与任务。 · {countLabel}</>
  );

  const filterChips: { key: string; label: string; onRemove: () => void }[] = [];
  if (q) {
    filterChips.push({
      key: 'q',
      label: `关键词：${q}`,
      onRemove: () => {
        setSearchText('');
        setFilter({ q: null });
      },
    });
  }
  if (activeTypeLabel) {
    filterChips.push({ key: 'type', label: `类型：${activeTypeLabel}`, onRemove: () => setFilter({ type: null }) });
  }
  if (activeCollectionName) {
    filterChips.push({
      key: 'collectionId',
      label: `分类：${activeCollectionName}`,
      onRemove: () => setFilter({ collectionId: null }),
    });
  }
  if (activeTagName) {
    filterChips.push({ key: 'tagId', label: `标签：${activeTagName}`, onRemove: () => setFilter({ tagId: null }) });
  }
  if (activeStatusLabel) {
    filterChips.push({
      key: 'status',
      label: `状态：${activeStatusLabel}`,
      onRemove: () => setFilter({ status: null }),
    });
  }

  /* ---------- detail panel ---------- */
  const detailNode = docId ? (
    <DocumentDetailPanel
      key={docId}
      documentId={docId}
      activeTab={activeTab}
      onTabChange={handleTabChange}
      initialChunkId={chunkParam}
      initialPage={previewPage}
      trash={trash}
      onClose={closeDoc}
      onGone={() => closeDoc()}
      onOpenDocument={handleOpenRelated}
    />
  ) : null;

  const folderPanel = (
    <FolderTree
      folders={folders}
      activeFolderId={folderId}
      activeTrash={trash}
      totalCount={overviewQuery.data?.documents.total}
      trashCount={overviewQuery.data?.documents.trash}
      onSelectFolder={selectFolder}
      onSelectTrash={selectTrash}
      onCreateRoot={() => setFolderPrompt({ mode: 'create', parentId: null })}
      onCreateChild={(parentId) => setFolderPrompt({ mode: 'create', parentId })}
      onRename={(folder) => setFolderPrompt({ mode: 'rename', folder })}
      onMove={(folder) => {
        setMoveFolderParent(folder.parentId ?? '__root__');
        setMoveFolder(folder);
      }}
      onDelete={requestDeleteFolder}
    />
  );

  /* ---------- folder tree in drawer ---------- */
  const folderDrawer = (
    <Drawer
      opened={folderDrawerOpen}
      onClose={() => setFolderDrawerOpen(false)}
      position="left"
      size={308}
      title="文件夹"
      padding="md"
      overlayProps={{ backgroundOpacity: 0.5, blur: 2 }}
    >
      <FolderTree
        folders={folders}
        activeFolderId={folderId}
        activeTrash={trash}
        totalCount={overviewQuery.data?.documents.total}
        trashCount={overviewQuery.data?.documents.trash}
        onSelectFolder={selectFolder}
        onSelectTrash={selectTrash}
        onCreateRoot={() => {
          setFolderDrawerOpen(false);
          setFolderPrompt({ mode: 'create', parentId: null });
        }}
        onCreateChild={(parentId) => {
          setFolderDrawerOpen(false);
          setFolderPrompt({ mode: 'create', parentId });
        }}
        onRename={(folder) => {
          setFolderDrawerOpen(false);
          setFolderPrompt({ mode: 'rename', folder });
        }}
        onMove={(folder) => {
          setFolderDrawerOpen(false);
          setMoveFolderParent(folder.parentId ?? '__root__');
          setMoveFolder(folder);
        }}
        onDelete={(folder) => {
          setFolderDrawerOpen(false);
          requestDeleteFolder(folder);
        }}
        hideHeader
      />
    </Drawer>
  );

  const moveFolderOptions = moveFolder
    ? (() => {
        const excluded = new Set<string>([moveFolder.id, ...collectDescendantIds(folders, moveFolder.id)]);
        return flattenTree(buildTree(folders.filter((folder) => !excluded.has(folder.id)), { compare: compareByName })).map(
          ({ node, depth }) => ({
            value: node.id,
            label: `${'　'.repeat(depth)}${node.name}`,
          }),
        );
      })()
    : [];

  const listContent = (() => {
    if (documentsQuery.isPending) {
      return (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={5} />
        </div>
      );
    }
    if (documentsQuery.isError) {
      return (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState
            error={documentsQuery.error}
            title="资料列表加载失败"
            onRetry={() => void documentsQuery.refetch()}
          />
        </div>
      );
    }
    if (documents.length === 0) {
      if (trash) {
        return (
          <div className="kf-card">
            <EmptyState
              icon={<IconTrash size={26} stroke={1.6} />}
              title="回收站是空的"
              description="移入回收站的资料会出现在这里，可以恢复，或经二次确认后彻底删除。"
              action={
                <Button variant="light" onClick={() => selectFolder(null)}>
                  返回全部资料
                </Button>
              }
            />
          </div>
        );
      }
      if (hasFilters) {
        return (
          <div className="kf-card">
            <EmptyState
              icon={<IconSearch size={26} stroke={1.6} />}
              title="没有符合条件的资料"
              description="试试更换关键词、放宽类型/分类/标签/状态筛选，或清除全部筛选条件。"
              action={
                <Button variant="light" onClick={clearFilters}>
                  清除筛选条件
                </Button>
              }
            />
          </div>
        );
      }
      if (activeFolder) {
        return (
          <div className="kf-card">
            <EmptyState
              icon={<IconFolder size={26} stroke={1.6} />}
              title={`文件夹「${activeFolder.name}」还是空的`}
              description="把资料上传到这个文件夹，或在资料详情中把已有资料移动过来。也可以在此新建子文件夹继续组织。"
              action={
                <Group gap="sm">
                  <Button leftSection={<IconCloudUpload size={16} />} onClick={() => openUpload([])}>
                    上传资料
                  </Button>
                  <Button
                    variant="light"
                    leftSection={<IconPlus size={16} />}
                    onClick={() => setFolderPrompt({ mode: 'create', parentId: activeFolder.id })}
                  >
                    新建子文件夹
                  </Button>
                </Group>
              }
            />
          </div>
        );
      }
      return (
        <div className="kf-card">
          <EmptyState
            icon={<IconFile size={26} stroke={1.6} />}
            title="还没有资料"
            description="上传 PDF、Word、Excel、PPT、TXT、Markdown、CSV 或图片，KnowFlow 会解析文本、建立索引，并在配置 AI 后生成摘要、知识卡片与关系。也可以先新建文件夹来组织资料。"
            action={
              <Group gap="sm">
                <Button leftSection={<IconCloudUpload size={16} />} onClick={() => openUpload([])}>
                  上传资料
                </Button>
                <Button
                  variant="light"
                  leftSection={<IconPlus size={16} />}
                  onClick={() => setFolderPrompt({ mode: 'create', parentId: null })}
                >
                  新建文件夹
                </Button>
              </Group>
            }
          />
        </div>
      );
    }

    if (view === 'table') {
      return (
        <div className="kf-card kf-table-card">
          <Table.ScrollContainer minWidth={920}>
            <Table verticalSpacing="sm" horizontalSpacing="sm" highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th style={{ width: 40 }}>
                    <Checkbox
                      aria-label="选择本页全部资料"
                      checked={allSelected}
                      indeterminate={someSelected && !allSelected}
                      onChange={(event) => toggleAll(event.currentTarget.checked)}
                    />
                  </Table.Th>
                  <Table.Th>资料</Table.Th>
                  <Table.Th>状态</Table.Th>
                  <Table.Th>归类</Table.Th>
                  <Table.Th>大小</Table.Th>
                  <Table.Th>更新时间</Table.Th>
                  <Table.Th style={{ width: 52 }}>
                    <span className="kf-sr-only">操作</span>
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {documents.map((document) => {
                  const selected = selectedIds.has(document.id);
                  return (
                    <Table.Tr
                      key={document.id}
                      className="kf-doc-tr"
                      data-testid="doc-row"
                      data-doc-id={document.id}
                      data-selected={selected ? 'true' : undefined}
                      onClick={(event) => handleRowClick(event, document.id)}
                    >
                      <Table.Td>
                        <Checkbox
                          aria-label={`选择资料「${document.title}」`}
                          checked={selected}
                          onChange={(event) => toggleSelect(document.id, event.currentTarget.checked)}
                        />
                      </Table.Td>
                      <Table.Td>
                        <div className="kf-table-doc">
                          <FileTypeIcon extension={document.extension} size="sm" />
                          <div className="kf-grow">
                            <button
                              type="button"
                              className="kf-doc-title-btn kf-truncate"
                              onClick={(event) => {
                                event.stopPropagation();
                                openDoc(document.id);
                              }}
                              title={document.title}
                            >
                              {document.title}
                            </button>
                            <div className="kf-tiny kf-muted kf-truncate" title={document.originalFilename}>
                              {document.originalFilename}
                              {document.folderName ? ` · ${document.folderName}` : ''}
                            </div>
                          </div>
                        </div>
                      </Table.Td>
                      <Table.Td>
                        <div className="kf-row" style={{ gap: 5, flexWrap: 'wrap' }}>
                          <ProcessingBadge status={document.processingStatus} tooltip={false} />
                          <AiStatusBadge status={document.aiStatus} tooltip={false} />
                        </div>
                      </Table.Td>
                      <Table.Td>
                        {document.collections.length > 0 || document.tags.length > 0 ? (
                          <TaxonomyChips doc={document} max={2} />
                        ) : (
                          <span className="kf-tiny kf-muted">未归类</span>
                        )}
                      </Table.Td>
                      <Table.Td className="kf-tnum kf-nowrap">{formatBytes(document.sizeBytes)}</Table.Td>
                      <Table.Td className="kf-nowrap">
                        <span title={formatRelativeTime(document.updatedAt)}>
                          {formatRelativeTime(document.updatedAt)}
                        </span>
                      </Table.Td>
                      <Table.Td>
                        <RowActionsMenu
                          doc={document}
                          trash={trash}
                          busy={processingIds.has(document.id)}
                          onPreview={() => openDoc(document.id, { tab: 'preview', replace: true })}
                          onDownload={() => triggerDownload(documentsApi.fileUrl(document.id, { download: true }))}
                          onTrash={() => setTrashConfirmIds([document.id])}
                          onRestore={() => void runRestore([document.id])}
                          onPermanent={() =>
                            setPermanentConfirm({
                              ids: [document.id],
                              label: document.title,
                              requireText: document.title,
                            })
                          }
                          onReprocess={() => void handleRowProcess(document.id)}
                        />
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </div>
      );
    }

    return (
      <div className="kf-doc-cards">
        {documents.map((document) => {
          const selected = selectedIds.has(document.id);
          return (
            <div
              key={document.id}
              className={`kf-doc-card ${selected ? 'is-selected' : ''}`}
              data-testid="doc-row"
              data-doc-id={document.id}
              data-selected={selected ? 'true' : undefined}
              onClick={(event) => handleRowClick(event, document.id)}
            >
              <Checkbox
                className="kf-doc-check"
                aria-label={`选择资料「${document.title}」`}
                checked={selected}
                onChange={(event) => toggleSelect(document.id, event.currentTarget.checked)}
              />
              <FileTypeIcon extension={document.extension} size="md" />
              <div className="kf-doc-card-main">
                <div className="kf-doc-card-titlerow">
                  <button
                    type="button"
                    className="kf-doc-title-btn"
                    onClick={(event) => {
                      event.stopPropagation();
                      openDoc(document.id);
                    }}
                    title={document.title}
                  >
                    {document.title}
                  </button>
                  {trash ? <span className="kf-pill kf-pill--amber">回收站</span> : null}
                  {document.processingStatus === 'failed' ? (
                    <span className="kf-pill kf-pill--danger">
                      <IconAlertTriangle size={12} aria-hidden="true" />
                      处理失败
                    </span>
                  ) : null}
                </div>
                <div className="kf-doc-card-meta">
                  <span>{extensionMeta(document.extension).label}</span>
                  <span>{formatBytes(document.sizeBytes)}</span>
                  {typeof document.pageCount === 'number' && document.pageCount > 0 ? (
                    <span>{document.pageCount} 页</span>
                  ) : null}
                  <span>{document.chunkCount} 段</span>
                  <span>更新于 {formatRelativeTime(document.updatedAt)}</span>
                  {document.folderName && !trash ? (
                    <span className="kf-doc-card-folder">
                      <IconFolder size={12} aria-hidden="true" />
                      {document.folderName}
                    </span>
                  ) : null}
                </div>
                {document.summary ? (
                  <p className="kf-doc-card-summary kf-clamp-2">{document.summary}</p>
                ) : null}
                <div className="kf-doc-card-badges">
                  <ProcessingBadge status={document.processingStatus} tooltip={false} />
                  <AiStatusBadge status={document.aiStatus} tooltip={false} />
                  <TaxonomyChips doc={document} max={3} />
                </div>
              </div>
              <div className="kf-doc-card-side">
                <RowActionsMenu
                  doc={document}
                  trash={trash}
                  busy={processingIds.has(document.id)}
                  onPreview={() => openDoc(document.id, { tab: 'preview', replace: true })}
                  onDownload={() => triggerDownload(documentsApi.fileUrl(document.id, { download: true }))}
                  onTrash={() => setTrashConfirmIds([document.id])}
                  onRestore={() => void runRestore([document.id])}
                  onPermanent={() =>
                    setPermanentConfirm({
                      ids: [document.id],
                      label: document.title,
                      requireText: document.title,
                    })
                  }
                  onReprocess={() => void handleRowProcess(document.id)}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  })();

  const selectedCount = selectedIds.size;
  const canTrash = !trash;
  const trashTargetDoc =
    trashConfirmIds && trashConfirmIds.length === 1
      ? documents.find((document) => document.id === trashConfirmIds[0])
      : null;

  return (
    <div
      className="kf-page kf-page--wide kf-library"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <PageHeader
        eyebrow={eyebrow}
        title={title}
        description={description}
        actions={
          <>
            <SegmentedControl
              size="xs"
              value={view}
              onChange={(value) => updateParams({ view: value === 'table' ? 'table' : null }, { replace: true })}
              aria-label="列表显示方式"
              data={[
                {
                  value: 'list',
                  label: (
                    <span className="kf-view-toggle-label">
                      <IconLayoutList size={15} aria-hidden="true" />
                      <span className="kf-sr-only">卡片列表</span>
                    </span>
                  ),
                },
                {
                  value: 'table',
                  label: (
                    <span className="kf-view-toggle-label">
                      <IconTable size={15} aria-hidden="true" />
                      <span className="kf-sr-only">表格视图</span>
                    </span>
                  ),
                },
              ]}
            />
            {!trash ? (
              <Button
                leftSection={<IconCloudUpload size={17} />}
                onClick={() => openUpload([])}
                data-testid="open-upload"
              >
                上传资料
              </Button>
            ) : null}
          </>
        }
      />

      <div
        className="kf-library-body"
        data-folders={wideFolders ? 'true' : 'false'}
        data-detail={docId && wideDetail ? 'true' : 'false'}
      >
        {wideFolders ? (
          <aside className="kf-library-folders" aria-label="文件夹与回收站">
            {folderPanel}
          </aside>
        ) : null}

        <section className="kf-library-main" aria-label="资料列表">
          <div className="kf-library-toolbar">
            {!wideFolders ? (
              <Button
                variant="default"
                leftSection={<IconFolders size={16} />}
                onClick={() => setFolderDrawerOpen(true)}
                data-testid="open-folder-drawer"
              >
                文件夹
              </Button>
            ) : null}
            <TextInput
              className="kf-filter-search"
              aria-label="搜索资料"
              placeholder="搜索标题、文件名或摘要…"
              leftSection={<IconSearch size={16} />}
              rightSection={
                searchText ? (
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="sm"
                    aria-label="清除搜索关键词"
                    onClick={() => {
                      setSearchText('');
                      setFilter({ q: null });
                    }}
                  >
                    <IconX size={14} />
                  </ActionIcon>
                ) : undefined
              }
              value={searchText}
              onChange={(event) => setSearchText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  setFilter({ q: searchText.trim() || null });
                }
              }}
              id="kf-library-search-input"
              data-testid="library-search"
            />
            <Select
              className="kf-filter-select"
              aria-label="按类型筛选"
              placeholder="全部类型"
              data={DOCUMENT_TYPE_OPTIONS}
              value={type}
              onChange={(value) => setFilter({ type: value ?? null })}
              clearable
              searchable
              nothingFoundMessage="没有匹配的类型"
              comboboxProps={{ withinPortal: true }}
            />
            <Select
              className="kf-filter-select"
              aria-label="按分类筛选"
              placeholder="全部分类"
              data={collectionOptions}
              value={collectionId}
              onChange={(value) => setFilter({ collectionId: value ?? null })}
              clearable
              searchable
              nothingFoundMessage="没有匹配的分类"
              comboboxProps={{ withinPortal: true }}
            />
            <Select
              className="kf-filter-select kf-filter-select--sm"
              aria-label="按标签筛选"
              placeholder="全部标签"
              data={tagOptions}
              value={tagId}
              onChange={(value) => setFilter({ tagId: value ?? null })}
              clearable
              searchable
              nothingFoundMessage="没有匹配的标签"
              comboboxProps={{ withinPortal: true }}
            />
            <Select
              className="kf-filter-select kf-filter-select--sm"
              aria-label="按处理状态筛选"
              placeholder="全部状态"
              data={DOCUMENT_STATUS_OPTIONS}
              value={status}
              onChange={(value) => setFilter({ status: value ?? null })}
              clearable
              comboboxProps={{ withinPortal: true }}
            />
            <Select
              className="kf-filter-sort"
              aria-label="排序方式"
              data={SORT_OPTIONS}
              value={sort}
              onChange={(value) => {
                const nextSort = value === 'title' || value === 'size' ? value : 'recent';
                setFilter({ sort: nextSort === 'recent' ? null : nextSort });
              }}
              allowDeselect={false}
              comboboxProps={{ withinPortal: true }}
            />
            {hasFilters ? (
              <Button variant="subtle" size="sm" color="gray" onClick={clearFilters}>
                清除筛选
              </Button>
            ) : null}
          </div>

          {filterChips.length > 0 ? (
            <div className="kf-filter-chips" aria-label="当前筛选条件">
              {filterChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className="kf-filter-chip"
                  onClick={chip.onRemove}
                  aria-label={`移除筛选：${chip.label}`}
                >
                  <span className="kf-truncate">{chip.label}</span>
                  <IconX size={12} aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : null}

          <div className="kf-list-meta">
            {documents.length > 0 ? (
              <Checkbox
                aria-label="选择本页全部资料"
                checked={allSelected}
                indeterminate={someSelected && !allSelected}
                onChange={(event) => toggleAll(event.currentTarget.checked)}
              />
            ) : null}
            <span className="kf-tiny kf-muted">
              {documentsQuery.isFetching && !documentsQuery.isPending ? '正在刷新… · ' : ''}
              {documentsQuery.data
                ? total > 0
                  ? `共 ${total} 份资料 · 第 ${page} / ${pages} 页`
                  : '共 0 份资料'
                : '正在加载…'}
            </span>
            <span className="kf-grow" />
            {documentsQuery.data?.items.some(
              (document) => document.processingStatus === 'queued' || document.processingStatus === 'processing',
            ) ? (
              <span className="kf-tiny kf-text-jade">有资料正在处理，列表会自动刷新</span>
            ) : null}
          </div>

          {selectedCount > 0 ? (
            <div className="kf-bulk-bar" role="region" aria-label="批量操作">
              <span className="kf-bulk-count">已选 {selectedCount} 项</span>
              {canTrash ? (
                <>
                  <Button
                    size="sm"
                    variant="light"
                    color="orange"
                    leftSection={<IconTrash size={15} />}
                    onClick={() => setTrashConfirmIds([...selectedIds])}
                  >
                    移入回收站
                  </Button>
                  <Button
                    size="sm"
                    variant="light"
                    leftSection={<IconFolder size={15} />}
                    onClick={() => {
                      setBatchMoveTarget('__root__');
                      setBatchMoveOpen(true);
                    }}
                  >
                    移动到文件夹
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="light"
                    leftSection={<IconRestore size={15} />}
                    onClick={() => void runRestore([...selectedIds])}
                  >
                    恢复
                  </Button>
                  <Button
                    size="sm"
                    variant="light"
                    color="red"
                    leftSection={<IconTrash size={15} />}
                    onClick={() => {
                      const ids = [...selectedIds];
                      const only = ids.length === 1 ? documents.find((document) => document.id === ids[0]) : null;
                      setPermanentConfirm({
                        ids,
                        label: only ? only.title : `${ids.length} 份资料`,
                        requireText: only ? only.title : '彻底删除',
                      });
                    }}
                  >
                    彻底删除
                  </Button>
                </>
              )}
              <Button size="sm" variant="subtle" color="gray" onClick={() => setSelectedIds(new Set())}>
                取消选择
              </Button>
            </div>
          ) : null}

          {listContent}

          {documents.length > 0 ? (
            <div className="kf-library-foot">
              <span className="kf-tiny kf-muted">
                第 {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} 条，共 {total} 条
              </span>
              {pages > 1 ? (
                <Pagination
                  total={pages}
                  value={page}
                  onChange={(nextPage) => {
                    updateParams({ page: nextPage <= 1 ? null : String(nextPage) }, { replace: true });
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  boundaries={1}
                  siblings={1}
                  withEdges
                  size="sm"
                  aria-label="资料分页"
                />
              ) : null}
            </div>
          ) : null}
        </section>

        {wideDetail && detailNode ? (
          <aside className="kf-library-detail" aria-label="资料详情">
            {detailNode}
          </aside>
        ) : null}
      </div>

      {!wideFolders ? folderDrawer : null}

      {!wideDetail ? (
        <Drawer
          opened={Boolean(docId)}
          onClose={closeDoc}
          position="right"
          size={mobile ? '100%' : 600}
          padding={0}
          withCloseButton={false}
          title="资料详情"
          classNames={{ header: 'kf-sr-only', body: 'kf-detail-drawer-body' }}
          overlayProps={{ backgroundOpacity: 0.5, blur: 2 }}
        >
          {detailNode}
        </Drawer>
      ) : null}

      <UploadModal
        opened={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setUploadFiles([]);
        }}
        folders={folders}
        defaultFolderId={folderId}
        maxUploadMb={settingsQuery.data?.maxUploadMb ?? 100}
        maxBatchFiles={settingsQuery.data?.maxBatchFiles ?? 20}
        initialFiles={uploadFiles}
        onUploaded={handleUploaded}
      />

      {dragActive && !trash ? (
        <div className="kf-drop-overlay" aria-hidden="true">
          <div className="kf-drop-overlay-card">
            <IconCloudUpload size={38} stroke={1.5} />
            <strong>松开鼠标，上传资料</strong>
            <span>支持批量文件；上传前可在弹窗中确认文件与目标文件夹</span>
          </div>
        </div>
      ) : null}

      <TextPromptModal
        opened={folderPrompt !== null}
        onClose={() => setFolderPrompt(null)}
        title={
          folderPrompt?.mode === 'rename'
            ? '重命名文件夹'
            : folderPrompt?.parentId
              ? '新建子文件夹'
              : '新建文件夹'
        }
        label="文件夹名称"
        description={
          folderPrompt?.mode === 'rename'
            ? '重命名只影响文件夹显示名称，不会移动或修改其中的资料。'
            : '文件夹用于组织资料；之后可以通过「移动到文件夹」整理已有资料。'
        }
        initialValue={folderPrompt?.mode === 'rename' ? folderPrompt.folder.name : ''}
        placeholder="例如：工作资料、待读论文"
        confirmLabel={folderPrompt?.mode === 'rename' ? '保存名称' : '创建文件夹'}
        maxLength={120}
        requiredMessage="请输入文件夹名称"
        onSubmit={handleFolderPromptSubmit}
        testId="folder-prompt"
      />

      <ConfirmModal
        opened={trashConfirmIds !== null}
        onClose={() => setTrashConfirmIds(null)}
        title="移入回收站"
        confirmLabel={trashConfirmIds && trashConfirmIds.length > 1 ? `移入回收站（${trashConfirmIds.length}）` : '移入回收站'}
        color="orange"
        onConfirm={async () => {
          if (!trashConfirmIds) return;
          await runTrash(trashConfirmIds);
        }}
      >
        {trashConfirmIds && trashConfirmIds.length === 1 ? (
          <p>
            将把「{trashTargetDoc?.title ?? '所选资料'}」移入回收站。资料会从搜索、问答与图谱中排除，之后可以在回收站中恢复。
          </p>
        ) : (
          <p>
            将把选中的 {trashConfirmIds?.length ?? 0} 份资料移入回收站。资料会从搜索、问答与图谱中排除，之后可以在回收站中恢复。
          </p>
        )}
      </ConfirmModal>

      <ConfirmModal
        opened={permanentConfirm !== null}
        onClose={() => setPermanentConfirm(null)}
        title="彻底删除资料"
        confirmLabel="彻底删除"
        color="red"
        requireText={permanentConfirm?.requireText}
        requireLabel={
          permanentConfirm
            ? permanentConfirm.ids.length === 1
              ? `请输入资料标题「${permanentConfirm.requireText}」以确认`
              : '请输入「彻底删除」以确认批量彻底删除'
            : undefined
        }
        requirePlaceholder={permanentConfirm?.requireText}
        warning="彻底删除会移除数据库记录、向量、复习卡片与关联，原件在无引用后清理，无法恢复。"
        onConfirm={async () => {
          if (!permanentConfirm) return;
          await runPermanent(permanentConfirm.ids);
        }}
      >
        <p>
          即将彻底删除「{permanentConfirm?.label ?? ''}」。这是不可撤销的操作
          {permanentConfirm && permanentConfirm.ids.length > 1
            ? `，共 ${permanentConfirm.ids.length} 份资料`
            : ''}
          ；如果只是暂时不需要，请改用「移入回收站」。
        </p>
      </ConfirmModal>

      <ConfirmModal
        opened={folderDelete !== null}
        onClose={() => setFolderDelete(null)}
        title="删除文件夹"
        confirmLabel="删除文件夹"
        color="red"
        warning={
          folderDelete && folderDelete.documentCount > 0
            ? `该文件夹内有 ${folderDelete.documentCount} 份资料。服务器要求先移走资料后才能删除；如果资料仍关联该文件夹，删除会被拒绝。`
            : undefined
        }
        onConfirm={async () => {
          if (!folderDelete) return;
          await deleteFolder(folderDelete);
        }}
      >
        <p>
          将删除文件夹「{folderDelete?.name ?? ''}」。删除文件夹不会删除其中的资料；如果文件夹内仍有资料或子文件夹，
          服务器会拒绝此次删除。
        </p>
      </ConfirmModal>

      <Modal
        opened={batchMoveOpen}
        onClose={() => {
          if (!batchMoveBusy) setBatchMoveOpen(false);
        }}
        title={<span style={{ fontWeight: 700 }}>移动 {selectedCount} 份资料</span>}
        size="md"
        closeOnClickOutside={!batchMoveBusy}
        closeOnEscape={!batchMoveBusy}
        withCloseButton={!batchMoveBusy}
      >
        <div className="kf-stack">
          <Select
            label="目标文件夹"
            data={[{ value: '__root__', label: '不放入文件夹（根目录）' }, ...folderOptions]}
            value={batchMoveTarget}
            onChange={(value) => setBatchMoveTarget(value ?? '__root__')}
            searchable
            nothingFoundMessage="没有匹配的文件夹"
            disabled={batchMoveBusy}
          />
          <Group justify="flex-end" gap="sm" mt="md">
            <Button variant="default" onClick={() => setBatchMoveOpen(false)} disabled={batchMoveBusy}>
              取消
            </Button>
            <Button onClick={() => void handleBatchMove()} loading={batchMoveBusy} data-testid="batch-move-submit">
              移动资料
            </Button>
          </Group>
        </div>
      </Modal>

      <Modal
        opened={moveFolder !== null}
        onClose={() => {
          if (!moveFolderBusy) setMoveFolder(null);
        }}
        title={<span style={{ fontWeight: 700 }}>移动文件夹</span>}
        size="md"
        closeOnClickOutside={!moveFolderBusy}
        closeOnEscape={!moveFolderBusy}
        withCloseButton={!moveFolderBusy}
      >
        <div className="kf-stack">
          <Select
            label="新的上级文件夹"
            data={[{ value: '__root__', label: '顶级文件夹（根目录）' }, ...moveFolderOptions]}
            value={moveFolderParent}
            onChange={(value) => setMoveFolderParent(value ?? '__root__')}
            searchable
            nothingFoundMessage="没有匹配的文件夹"
            disabled={moveFolderBusy}
            description="不能移动到自身或自己的子文件夹中，否则会形成循环。"
          />
          <Group justify="flex-end" gap="sm" mt="md">
            <Button variant="default" onClick={() => setMoveFolder(null)} disabled={moveFolderBusy}>
              取消
            </Button>
            <Button onClick={() => void handleMoveFolder()} loading={moveFolderBusy}>
              移动文件夹
            </Button>
          </Group>
        </div>
      </Modal>
    </div>
  );
}
