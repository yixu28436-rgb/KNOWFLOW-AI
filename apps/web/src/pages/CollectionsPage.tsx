import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  Modal,
  Select,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconFolderPlus,
  IconPencil,
  IconPlus,
  IconStack2,
  IconTrash,
} from '@tabler/icons-react';
import { collectionsApi } from '../api/endpoints';
import type { Collection } from '../api/types';
import { getErrorMessage } from '../api/client';
import { ConfirmModal } from '../components/ConfirmModal';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import { notifyInfo, notifySuccess } from '../lib/notify';
import { invalidateTaxonomyScope, QK } from '../lib/query';
import {
  buildTree,
  collectDescendantIds,
  compareCollections,
  flattenTree,
  type TreeNode,
} from '../lib/tree';

type FormState =
  | { mode: 'create'; parentId: string | null }
  | { mode: 'edit'; collection: Collection };

interface CollectionFormModalProps {
  state: FormState | null;
  collections: Collection[];
  onClose: () => void;
}

function CollectionFormModal({ state, collections, onClose }: CollectionFormModalProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState('__root__');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const editing = state?.mode === 'edit' ? state.collection : null;

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'edit') {
      setName(state.collection.name);
      setDescription(state.collection.description ?? '');
      setParentId(state.collection.parentId ?? '__root__');
    } else {
      setName('');
      setDescription('');
      setParentId(state.parentId ?? '__root__');
    }
    setFieldError(null);
    setError(null);
    setBusy(false);
  }, [state]);

  if (!state) return null;

  const excluded = editing
    ? new Set<string>([editing.id, ...collectDescendantIds(collections, editing.id)])
    : new Set<string>();
  const parentOptions = flattenTree(
    buildTree(
      collections.filter((collection) => !excluded.has(collection.id)),
      { compare: compareCollections },
    ),
  ).map(({ node, depth }) => ({ value: node.id, label: `${'　'.repeat(depth)}${node.name}` }));

  const submit = async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed) {
      setFieldError('请输入分类名称');
      return;
    }
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      const nextParent = parentId === '__root__' ? null : parentId;
      if (state.mode === 'edit') {
        await collectionsApi.update(state.collection.id, {
          name: trimmed,
          description: description.trim(),
          parentId: nextParent,
        });
        notifySuccess('分类信息已更新', trimmed);
      } else {
        await collectionsApi.create({
          name: trimmed,
          description: description.trim() || undefined,
          parentId: nextParent,
        });
        notifySuccess('分类已创建', trimmed);
      }
      await invalidateTaxonomyScope(queryClient);
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '保存分类失败，请稍后重试。'));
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
      title={<span style={{ fontWeight: 700 }}>{editing ? '编辑分类' : '新建分类'}</span>}
      size="md"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <div className="kf-stack">
        <TextInput
          label="分类名称"
          placeholder="例如：投资与金融"
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
            if (fieldError) setFieldError(null);
          }}
          required
          maxLength={80}
          autoFocus
          data-autofocus
          disabled={busy}
          error={fieldError ?? undefined}
          data-testid="collection-name-input"
        />
        <Textarea
          mt="sm"
          label="描述（可选）"
          placeholder="说明这个分类适合放哪些资料，帮助你和 AI 归类。"
          value={description}
          onChange={(event) => setDescription(event.currentTarget.value)}
          autosize
          minRows={2}
          maxLength={500}
          disabled={busy}
        />
        <Select
          mt="sm"
          label="上级分类"
          data={[{ value: '__root__', label: '无（作为一级分类）' }, ...parentOptions]}
          value={parentId}
          onChange={(value) => setParentId(value ?? '__root__')}
          searchable
          nothingFoundMessage="没有匹配的分类"
          disabled={busy}
          description="分类最多支持 5 级；不能移动到自身或自己的子分类下。"
        />
        {error ? (
          <Alert mt="sm" color="red" variant="light" role="alert">
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" mt="md" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => void submit()} loading={busy} data-testid="collection-submit">
            {editing ? '保存修改' : '创建分类'}
          </Button>
        </Group>
      </div>
    </Modal>
  );
}

interface NodeProps {
  node: TreeNode<Collection>;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  onCreateChild: (parentId: string) => void;
  onEdit: (collection: Collection) => void;
  onDelete: (collection: Collection) => void;
}

function CollectionNode({ node, collapsed, onToggle, onCreateChild, onEdit, onDelete }: NodeProps) {
  const collection = node.node;
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsed.has(collection.id);
  return (
    <li>
      <div className="kf-collection-row" style={{ paddingLeft: node.depth * 22 }}>
        {hasChildren ? (
          <button
            type="button"
            className="kf-tree-chevron"
            onClick={() => onToggle(collection.id)}
            aria-label={isCollapsed ? `展开分类「${collection.name}」` : `收起分类「${collection.name}」`}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
          </button>
        ) : (
          <span className="kf-tree-chevron kf-tree-chevron--leaf" aria-hidden="true" />
        )}
        <span className="kf-collection-icon" aria-hidden="true">
          <IconStack2 size={17} stroke={1.7} />
        </span>
        <div className="kf-collection-main">
          <div className="kf-collection-titleline">
            <span className="kf-collection-name">{collection.name}</span>
            {collection.isSystem ? (
              <span className="kf-pill kf-pill--gray">预置</span>
            ) : (
              <span className="kf-pill kf-pill--jade">自定义</span>
            )}
            <span className="kf-pill kf-pill--jade kf-tnum">{collection.documentCount} 份资料</span>
          </div>
          {collection.description ? (
            <p className="kf-collection-desc kf-clamp-2">{collection.description}</p>
          ) : null}
        </div>
        <Tooltip label="查看该分类下的资料" withArrow>
          <Link
            to={`/library?collectionId=${encodeURIComponent(collection.id)}`}
            className="kf-inline-link kf-small kf-collection-link"
            aria-label={`查看「${collection.name}」下的资料`}
          >
            资料
          </Link>
        </Tooltip>
        <Menu position="bottom-end" width={188} shadow="md" withinPortal>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="md"
              aria-label={`分类「${collection.name}」的操作`}
            >
              <IconDots size={17} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconFolderPlus size={15} />} onClick={() => onCreateChild(collection.id)}>
              新建子分类
            </Menu.Item>
            <Menu.Item leftSection={<IconPencil size={15} />} onClick={() => onEdit(collection)}>
              编辑分类
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={() => onDelete(collection)}>
              删除分类
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
      {hasChildren && !isCollapsed ? (
        <ul className="kf-collection-children">
          {node.children.map((child) => (
            <CollectionNode
              key={child.node.id}
              node={child}
              collapsed={collapsed}
              onToggle={onToggle}
              onCreateChild={onCreateChild}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * 知识分类 — multi-level knowledge taxonomy (separate from folders).
 * Preset categories are marked "预置"; user-added ones "自定义". A category
 * with child categories or document relations needs explicit handling on delete.
 */
export function CollectionsPage() {
  const queryClient = useQueryClient();
  const collectionsQuery = useQuery({ queryKey: QK.collections, queryFn: collectionsApi.list });
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [formState, setFormState] = useState<FormState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Collection | null>(null);

  const collections = collectionsQuery.data?.items ?? [];
  const tree = useMemo(
    () => buildTree(collections, { compare: compareCollections }),
    [collections],
  );

  useEffect(() => {
    const valid = new Set(collections.map((collection) => collection.id));
    setCollapsed((prev) => {
      const next = new Set<string>();
      let changed = false;
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [collections]);

  const toggle = (id: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const requestDelete = (collection: Collection): void => {
    const hasChildren = collections.some((item) => item.parentId === collection.id);
    if (hasChildren) {
      notifyInfo('该分类下还有子分类，请先删除或移动子分类后再试。', '无法删除分类');
      return;
    }
    setDeleteTarget(collection);
  };

  const customCount = collections.filter((collection) => !collection.isSystem).length;
  const rootCount = tree.length;

  return (
    <div className="kf-page kf-collections">
      <PageHeader
        eyebrow="知识空间 · 知识分类"
        title="知识分类"
        description={
          <>
            知识分类用于跨文件夹的主题归类，一份资料可以属于多个分类。分类与「全部资料」中的文件夹相互独立：
            文件夹决定存放位置，分类决定知识主题。AI 建议的分类必须经你确认后才会成为正式归类。
          </>
        }
        actions={
          <Button
            leftSection={<IconPlus size={16} />}
            onClick={() => setFormState({ mode: 'create', parentId: null })}
            data-testid="new-collection"
          >
            新建一级分类
          </Button>
        }
      />

      <div className="kf-collection-summary">
        <div className="kf-collection-summary-item">
          <span className="kf-collection-summary-num kf-tnum">{collections.length}</span>
          <span className="kf-tiny kf-muted">全部分类</span>
        </div>
        <div className="kf-collection-summary-item">
          <span className="kf-collection-summary-num kf-tnum">{rootCount}</span>
          <span className="kf-tiny kf-muted">一级分类</span>
        </div>
        <div className="kf-collection-summary-item">
          <span className="kf-collection-summary-num kf-tnum">{customCount}</span>
          <span className="kf-tiny kf-muted">自定义分类</span>
        </div>
        <span className="kf-grow" />
        <span className="kf-tiny kf-muted">最多支持 5 级；支持一份资料多个分类</span>
      </div>

      {collectionsQuery.isPending ? (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={5} />
        </div>
      ) : collectionsQuery.isError ? (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState
            error={collectionsQuery.error}
            title="分类加载失败"
            onRetry={() => void collectionsQuery.refetch()}
          />
        </div>
      ) : collections.length === 0 ? (
        <div className="kf-card">
          <EmptyState
            icon={<IconStack2 size={26} stroke={1.6} />}
            title="还没有知识分类"
            description="创建分类来组织资料主题。预设分类通常会在初始化时写入；如果这里为空，可以直接新建，或检查后端种子数据是否已执行。"
            action={
              <Button
                leftSection={<IconPlus size={16} />}
                onClick={() => setFormState({ mode: 'create', parentId: null })}
              >
                新建一级分类
              </Button>
            }
          />
        </div>
      ) : (
        <div className="kf-card kf-collection-card">
          <ul className="kf-collection-tree" aria-label="知识分类树">
            {tree.map((node) => (
              <CollectionNode
                key={node.node.id}
                node={node}
                collapsed={collapsed}
                onToggle={toggle}
                onCreateChild={(parentId) => setFormState({ mode: 'create', parentId })}
                onEdit={(collection) => setFormState({ mode: 'edit', collection })}
                onDelete={requestDelete}
              />
            ))}
          </ul>
        </div>
      )}

      <CollectionFormModal
        state={formState}
        collections={collections}
        onClose={() => setFormState(null)}
      />

      <ConfirmModal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="删除分类"
        confirmLabel="删除分类"
        color="red"
        warning={
          deleteTarget && deleteTarget.documentCount > 0
            ? `该分类关联了 ${deleteTarget.documentCount} 份资料。删除会移除这些归类关系（资料本身不会被删除），此操作不可撤销。`
            : undefined
        }
        onConfirm={async () => {
          if (!deleteTarget) return;
          await collectionsApi.remove(deleteTarget.id, deleteTarget.documentCount > 0);
          notifySuccess('分类已删除', deleteTarget.name);
          await invalidateTaxonomyScope(queryClient);
        }}
      >
        <p>
          将删除分类「{deleteTarget?.name ?? ''}」。
          {deleteTarget && deleteTarget.documentCount > 0
            ? `它关联的 ${deleteTarget.documentCount} 份资料会失去这个归类，但资料本身、文件夹与其他归类不受影响。`
            : '该分类当前没有关联资料。'}
          资料上由 AI 提出的未确认建议也会一并清理。
        </p>
      </ConfirmModal>
    </div>
  );
}
