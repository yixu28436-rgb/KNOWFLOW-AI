import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Group, Menu, Select, TextInput, ActionIcon } from '@mantine/core';
import {
  IconDots,
  IconHash,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTag,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { tagsApi } from '../api/endpoints';
import type { Tag } from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import { TextPromptModal } from '../components/TextPromptModal';
import { formatRelativeTime } from '../lib/format';
import { notifySuccess } from '../lib/notify';
import { invalidateTaxonomyScope, QK } from '../lib/query';

type PromptState =
  | { mode: 'create' }
  | { mode: 'rename'; tag: Tag };

/**
 * 标签管理 — create / rename / delete tags with document counts.
 * Tags with associated documents require an explicit force confirmation;
 * deleting a tag removes relations but never the documents themselves.
 */
export function TagsPage() {
  const queryClient = useQueryClient();
  const tagsQuery = useQuery({ queryKey: QK.tags, queryFn: tagsApi.list });
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'count' | 'name' | 'recent'>('count');
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Tag | null>(null);

  const tags = tagsQuery.data?.items ?? [];
  const visibleTags = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = needle
      ? tags.filter((tag) => tag.name.toLowerCase().includes(needle))
      : [...tags];
    filtered.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh-Hans-CN');
      if (sort === 'recent') return b.createdAt.localeCompare(a.createdAt);
      return b.documentCount - a.documentCount || a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    return filtered;
  }, [tags, search, sort]);

  const totalUsage = tags.reduce((sum, tag) => sum + tag.documentCount, 0);
  const usedTags = tags.filter((tag) => tag.documentCount > 0).length;

  const handlePromptSubmit = async (name: string): Promise<void> => {
    if (!prompt) return;
    if (prompt.mode === 'create') {
      const created = await tagsApi.create({ name });
      notifySuccess(`标签「${created.name}」已创建`, '已创建');
    } else {
      await tagsApi.update(prompt.tag.id, { name });
      notifySuccess('标签已重命名', name);
    }
    await invalidateTaxonomyScope(queryClient);
  };

  return (
    <div className="kf-page kf-tags-page">
      <PageHeader
        eyebrow="知识空间 · 标签管理"
        title="标签管理"
        description={
          <>
            标签用于横向关联资料，例如「ETF」「复盘」「待读」。同一份资料可以拥有多个标签；
            可以在资料详情的「归类」页或批量归类中为资料添加标签。删除标签只会移除关联，不会删除资料。
          </>
        }
        actions={
          <Button
            leftSection={<IconPlus size={16} />}
            onClick={() => setPrompt({ mode: 'create' })}
            data-testid="new-tag-button"
          >
            新建标签
          </Button>
        }
      />

      <div className="kf-collection-summary">
        <div className="kf-collection-summary-item">
          <span className="kf-collection-summary-num kf-tnum">{tags.length}</span>
          <span className="kf-tiny kf-muted">全部标签</span>
        </div>
        <div className="kf-collection-summary-item">
          <span className="kf-collection-summary-num kf-tnum">{usedTags}</span>
          <span className="kf-tiny kf-muted">已使用</span>
        </div>
        <div className="kf-collection-summary-item">
          <span className="kf-collection-summary-num kf-tnum">{totalUsage}</span>
          <span className="kf-tiny kf-muted">关联次数</span>
        </div>
        <span className="kf-grow" />
        <span className="kf-tiny kf-muted">标签名最长 60 个字符，忽略大小写判重</span>
      </div>

      <div className="kf-tags-toolbar">
        <TextInput
          className="kf-filter-search"
          aria-label="搜索标签"
          placeholder="搜索标签名称…"
          leftSection={<IconSearch size={16} />}
          rightSection={
            search ? (
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label="清除标签搜索"
                onClick={() => setSearch('')}
              >
                <IconX size={14} />
              </ActionIcon>
            ) : undefined
          }
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          data-testid="tag-search"
        />
        <Select
          className="kf-filter-sort"
          aria-label="标签排序方式"
          data={[
            { value: 'count', label: '按使用量' },
            { value: 'name', label: '按名称' },
            { value: 'recent', label: '按创建时间' },
          ]}
          value={sort}
          onChange={(value) => setSort(value === 'name' ? 'name' : value === 'recent' ? 'recent' : 'count')}
          allowDeselect={false}
          comboboxProps={{ withinPortal: true }}
        />
      </div>

      {tagsQuery.isPending ? (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={4} />
        </div>
      ) : tagsQuery.isError ? (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState error={tagsQuery.error} title="标签加载失败" onRetry={() => void tagsQuery.refetch()} />
        </div>
      ) : tags.length === 0 ? (
        <div className="kf-card">
          <EmptyState
            icon={<IconTag size={26} stroke={1.6} />}
            title="还没有标签"
            description="标签用于跨分类的横向关联与筛选。新建标签后，可以在资料详情的「归类」页为资料添加；配置 AI 后，AI 也会推荐标签（需经你确认）。"
            action={
              <Button leftSection={<IconPlus size={16} />} onClick={() => setPrompt({ mode: 'create' })}>
                新建第一个标签
              </Button>
            }
          />
        </div>
      ) : visibleTags.length === 0 ? (
        <div className="kf-card">
          <EmptyState
            icon={<IconSearch size={26} stroke={1.6} />}
            title="没有匹配的标签"
            description={`没有名称包含「${search.trim()}」的标签。可以换个关键词，或清除搜索。`}
            action={
              <Button variant="light" onClick={() => setSearch('')}>
                清除搜索
              </Button>
            }
          />
        </div>
      ) : (
        <div className="kf-card kf-tag-card">
          <ul className="kf-tag-list" aria-label="标签列表">
            {visibleTags.map((tag) => (
              <li key={tag.id} className="kf-tag-row">
                <span className="kf-tag-icon" aria-hidden="true">
                  <IconHash size={16} stroke={1.8} />
                </span>
                <div className="kf-tag-main">
                  <div className="kf-tag-titleline">
                    <span className="kf-tag-name">{tag.name}</span>
                    <span className="kf-pill kf-pill--jade kf-tnum">{tag.documentCount} 份资料</span>
                  </div>
                  <span className="kf-tiny kf-muted">创建于 {formatRelativeTime(tag.createdAt)}</span>
                </div>
                <Link
                  to={`/library?tagId=${encodeURIComponent(tag.id)}`}
                  className="kf-inline-link kf-small kf-tag-link"
                  aria-label={`查看标签「${tag.name}」下的资料`}
                >
                  查看资料
                </Link>
                <Menu position="bottom-end" width={168} shadow="md" withinPortal>
                  <Menu.Target>
                    <ActionIcon variant="subtle" color="gray" size="md" aria-label={`标签「${tag.name}」的操作`}>
                      <IconDots size={17} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item leftSection={<IconPencil size={15} />} onClick={() => setPrompt({ mode: 'rename', tag })}>
                      重命名
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={() => setDeleteTarget(tag)}>
                      删除标签
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              </li>
            ))}
          </ul>
        </div>
      )}

      {tags.length > 0 && visibleTags.length > 0 ? (
        <div className="kf-inline-note">
          <IconTag size={14} aria-hidden="true" />
          <span>
            显示 {visibleTags.length} / {tags.length} 个标签。点击「查看资料」会跳转到按该标签筛选的资料列表。
          </span>
        </div>
      ) : null}

      <TextPromptModal
        opened={prompt !== null}
        onClose={() => setPrompt(null)}
        title={prompt?.mode === 'rename' ? '重命名标签' : '新建标签'}
        label="标签名称"
        description={
          prompt?.mode === 'rename'
            ? '重命名会同步影响所有已关联的资料；名称最大 60 个字符。'
            : '标签名最长 60 个字符；名称会被规范化，忽略首尾空格与大小写判重。'
        }
        initialValue={prompt?.mode === 'rename' ? prompt.tag.name : ''}
        placeholder="例如：ETF、复盘、待读"
        confirmLabel={prompt?.mode === 'rename' ? '保存名称' : '创建标签'}
        maxLength={60}
        requiredMessage="请输入标签名称"
        onSubmit={handlePromptSubmit}
        testId="tag-prompt"
      />

      <ConfirmModal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="删除标签"
        confirmLabel="删除标签"
        color="red"
        warning={
          deleteTarget && deleteTarget.documentCount > 0
            ? `该标签关联了 ${deleteTarget.documentCount} 份资料。删除后这些资料会失去该标签（资料本身与其他归类不受影响），此操作不可撤销。`
            : undefined
        }
        onConfirm={async () => {
          if (!deleteTarget) return;
          await tagsApi.remove(deleteTarget.id, deleteTarget.documentCount > 0);
          notifySuccess('标签已删除', deleteTarget.name);
          await invalidateTaxonomyScope(queryClient);
        }}
      >
        <p>
          将删除标签「{deleteTarget?.name ?? ''}」。
          {deleteTarget && deleteTarget.documentCount > 0
            ? `它当前关联 ${deleteTarget.documentCount} 份资料；删除会移除这些关联关系。`
            : '该标签当前没有关联任何资料。'}
          {deleteTarget && deleteTarget.documentCount > 0 ? ' 资料上的其他标签与分类不会受到影响。' : ''}
        </p>
      </ConfirmModal>
    </div>
  );
}
