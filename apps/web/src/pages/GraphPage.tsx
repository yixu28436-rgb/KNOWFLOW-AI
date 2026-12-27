import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import {
  ActionIcon,
  Alert,
  Autocomplete,
  Button,
  Drawer,
  Group,
  Menu,
  Modal,
  Select,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconArrowRight,
  IconBulb,
  IconCheck,
  IconCloudUpload,
  IconDots,
  IconExternalLink,
  IconFileSearch,
  IconGitMerge,
  IconLink,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconTopologyStar3,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { collectionsApi, documentsApi, graphApi } from '../api/endpoints';
import { getErrorMessage } from '../api/client';
import type { Entity, Relation } from '../api/types';
import { ConfirmModal } from '../components/ConfirmModal';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import { TextPromptModal } from '../components/TextPromptModal';
import {
  GraphCanvas,
  GRAPH_EDGE_TYPE_LABEL,
  GRAPH_NODE_COLORS,
  GRAPH_NODE_TYPE_LABEL,
} from '../components/graph/GraphCanvas';
import { formatDateTime } from '../lib/format';
import { ENTITY_TYPE_OPTIONS } from '../lib/labels';
import { notifyError, notifySuccess } from '../lib/notify';
import { invalidateKeys, QK } from '../lib/query';
import { documentPath, documentPreviewPath } from '../lib/routes';
import { buildTree, compareCollections, flattenTree } from '../lib/tree';

type GraphView = 'graph' | 'entities';
type GraphTarget = { kind: 'node'; nodeId: string } | { kind: 'entity'; entityId: string };
type EntityFormState = { mode: 'create' } | { mode: 'edit'; entity: Entity };

function stripNamespace(id: string): string {
  const index = id.indexOf(':');
  return index >= 0 ? id.slice(index + 1) : id;
}

function invalidateGraphScope(queryClient: ReturnType<typeof useQueryClient>): Promise<void> {
  return invalidateKeys(queryClient, [QK.graph, QK.graphEntities, QK.graphRelations()]);
}

/* ------------------------------------------------------------------ */
/* Entity create / edit modal                                          */
/* ------------------------------------------------------------------ */

function EntityFormModal({
  state,
  onClose,
  onSaved,
}: {
  state: EntityFormState | null;
  onClose: () => void;
  onSaved: (entity: Entity, mode: 'create' | 'edit') => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [entityType, setEntityType] = useState('');
  const [description, setDescription] = useState('');
  const [aliases, setAliases] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'edit') {
      setName(state.entity.name);
      setEntityType(state.entity.entityType);
      setDescription(state.entity.description ?? '');
      setAliases((state.entity.aliases ?? []).join('，'));
    } else {
      setName('');
      setEntityType('');
      setDescription('');
      setAliases('');
    }
    setFieldError(null);
    setError(null);
    setBusy(false);
  }, [state]);

  if (!state) return null;
  const editing = state.mode === 'edit' ? state.entity : null;

  const submit = async (): Promise<void> => {
    const trimmedName = name.trim();
    const trimmedType = entityType.trim();
    if (!trimmedName) {
      setFieldError('请输入实体名称');
      return;
    }
    if (!trimmedType) {
      setFieldError('请输入实体类型，例如「概念」「人物」「组织」');
      return;
    }
    const aliasList = Array.from(
      new Set(
        aliases
          .split(/[,，、\n]/)
          .map((alias) => alias.trim())
          .filter(Boolean),
      ),
    );
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      const payload = {
        name: trimmedName,
        entityType: trimmedType,
        description: description.trim(),
        aliases: aliasList,
      };
      const saved = editing
        ? await graphApi.updateEntity(editing.id, payload)
        : await graphApi.createEntity(payload);
      await invalidateGraphScope(queryClient);
      notifySuccess(editing ? '实体信息已更新' : '实体已创建', saved.name);
      onSaved(saved, editing ? 'edit' : 'create');
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '保存实体失败，请稍后重试。'));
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
      title={<span style={{ fontWeight: 700 }}>{editing ? '编辑实体' : '新建实体'}</span>}
      size="md"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <div className="kf-stack">
        <TextInput
          label="实体名称"
          placeholder="例如：资产配置、KnowFlow、美联储"
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
            if (fieldError) setFieldError(null);
          }}
          required
          maxLength={120}
          autoFocus
          data-autofocus
          disabled={busy}
          error={fieldError ?? undefined}
          data-testid="entity-name-input"
        />
        <Autocomplete
          mt="sm"
          label="实体类型"
          placeholder="选择或输入，例如：概念、人物、组织"
          description="常用类型可快速选择；也可以输入自定义类型。"
          data={ENTITY_TYPE_OPTIONS}
          value={entityType}
          onChange={setEntityType}
          required
          maxLength={40}
          disabled={busy}
          data-testid="entity-type-input"
        />
        <Textarea
          mt="sm"
          label="描述（可选）"
          placeholder="用一两句话说明这个实体是什么，以及与你的知识之间的关系。"
          value={description}
          onChange={(event) => setDescription(event.currentTarget.value)}
          autosize
          minRows={2}
          maxLength={1000}
          disabled={busy}
        />
        <TextInput
          mt="sm"
          label="别名（可选）"
          placeholder="多个别名用逗号分隔，例如：资产配置，资产组合"
          value={aliases}
          onChange={(event) => setAliases(event.currentTarget.value)}
          disabled={busy}
          maxLength={400}
          description="别名用于合并同一实体的不同写法；AI 抽取到的名称也会按名称归并。"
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
          <Button onClick={() => void submit()} loading={busy} data-testid="entity-submit">
            {editing ? '保存修改' : '创建实体'}
          </Button>
        </Group>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Merge entity modal                                                  */
/* ------------------------------------------------------------------ */

function MergeEntityModal({
  source,
  entities,
  onClose,
  onMerged,
}: {
  source: Entity | null;
  entities: Entity[];
  onClose: () => void;
  onMerged: (targetId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [targetId, setTargetId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (source) {
      setTargetId(null);
      setError(null);
      setBusy(false);
    }
  }, [source]);

  if (!source) return null;
  const options = entities
    .filter((entity) => entity.id !== source.id)
    .map((entity) => ({ value: entity.id, label: `${entity.name}（${entity.entityType}）` }));
  const target = entities.find((entity) => entity.id === targetId) ?? null;

  const submit = async (): Promise<void> => {
    if (!targetId) {
      setError('请选择要合并到的目标实体。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await graphApi.mergeEntity(source.id, targetId);
      await invalidateGraphScope(queryClient);
      notifySuccess(`「${source.name}」已合并到「${target?.name ?? '目标实体'}」`, '合并完成');
      onMerged(result.mergedIntoId ?? targetId);
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '合并实体失败，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={Boolean(source)}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={<span style={{ fontWeight: 700 }}>合并实体</span>}
      size="md"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <div className="kf-stack">
        <Alert color="orange" variant="light" icon={<IconGitMerge size={17} />} title="合并后无法撤销">
          将把「{source.name}」的提及、关系与别名转移到目标实体，并删除来源实体。请确认两者指向同一个概念。
        </Alert>
        <Select
          mt="sm"
          label="目标实体（保留）"
          placeholder="选择要保留的实体"
          data={options}
          value={targetId}
          onChange={setTargetId}
          searchable
          nothingFoundMessage="没有其他实体可合并"
          disabled={busy}
          data-testid="merge-target"
        />
        {target ? (
          <p className="kf-tiny kf-muted" style={{ lineHeight: 1.65 }}>
            目标：{target.name}（{target.entityType}）。合并后，与来源实体相关的关系与资料提及会显示在目标实体下。
          </p>
        ) : null}
        {error ? (
          <Alert color="red" variant="light" role="alert">
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" mt="md" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button color="red" onClick={() => void submit()} loading={busy} disabled={!targetId}>
            合并到目标实体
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
 * 知识图谱 — d3-force SVG graph from GET /api/graph with filters, search,
 * zoom/pan, node details, evidence, manual entity/relation CRUD and merges.
 * No demo graph: an empty knowledge base shows guidance instead of fake nodes.
 */
export function GraphPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const wideDetail = Boolean(useMediaQuery('(min-width: 80em)'));
  const isMobile = Boolean(useMediaQuery('(max-width: 40em)'));

  const [view, setView] = useState<GraphView>('graph');
  const [qInput, setQInput] = useState('');
  const [debouncedQ] = useDebouncedValue(qInput.trim(), 350);
  const [collectionFilter, setCollectionFilter] = useState<string | null>(null);
  const [documentFilter, setDocumentFilter] = useState<string | null>(null);
  const [limit, setLimit] = useState(120);
  const [layoutNonce, setLayoutNonce] = useState(0);
  const [entitySearch, setEntitySearch] = useState('');

  const [target, setTarget] = useState<GraphTarget | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [entityModal, setEntityModal] = useState<EntityFormState | null>(null);
  const [mergeSource, setMergeSource] = useState<Entity | null>(null);
  const [deleteEntity, setDeleteEntity] = useState<Entity | null>(null);
  const [editRelation, setEditRelation] = useState<Relation | null>(null);
  const [deleteRelation, setDeleteRelation] = useState<Relation | null>(null);
  const [relationTargetId, setRelationTargetId] = useState<string | null>(null);
  const [relationType, setRelationType] = useState('');
  const [relationBusy, setRelationBusy] = useState(false);
  const [relationError, setRelationError] = useState<string | null>(null);
  const [relationActionBusy, setRelationActionBusy] = useState<string | null>(null);

  /* ---------- queries ---------- */
  const graphQuery = useQuery({
    queryKey: [
      'graph',
      {
        q: debouncedQ,
        collectionId: collectionFilter,
        documentId: documentFilter,
        limit,
      },
    ],
    queryFn: () =>
      graphApi.get({
        q: debouncedQ || undefined,
        collectionId: collectionFilter ?? undefined,
        documentId: documentFilter ?? undefined,
        limit,
      }),
    placeholderData: keepPreviousData,
  });
  const entitiesQuery = useQuery({
    queryKey: [...QK.graphEntities],
    queryFn: () => graphApi.listEntities({ limit: 200 }),
  });
  const collectionsQuery = useQuery({ queryKey: QK.collections, queryFn: collectionsApi.list });
  const documentsQuery = useQuery({
    queryKey: ['documents', 'graph-filter'],
    queryFn: () => documentsApi.list({ pageSize: 100, sort: 'recent' }),
    staleTime: 30_000,
  });

  const nodes = graphQuery.data?.nodes ?? [];
  const edges = graphQuery.data?.edges ?? [];
  const entities = entitiesQuery.data?.items ?? [];

  const node = target?.kind === 'node' ? (nodes.find((item) => item.id === target.nodeId) ?? null) : null;
  const entityId: string | null =
    target?.kind === 'entity'
      ? target.entityId
      : node?.type === 'entity'
        ? (node.entityId ?? stripNamespace(node.id))
        : null;
  const entityFromList = entityId ? (entities.find((item) => item.id === entityId) ?? null) : null;
  const lookupQuery = useQuery({
    queryKey: ['graph-entities', 'lookup', entityId],
    queryFn: () =>
      graphApi.listEntities(
        node?.label ? { q: node.label, limit: 50 } : { limit: 200 },
      ),
    enabled: Boolean(entityId && !entityFromList && !entitiesQuery.isPending),
  });
  const entity: Entity | null =
    entityFromList ?? lookupQuery.data?.items.find((item) => item.id === entityId) ?? null;
  const entityLoading =
    entitiesQuery.isPending || Boolean(entityId && !entityFromList && lookupQuery.isPending);
  const relationsQuery = useQuery({
    queryKey: QK.graphRelations(entityId ?? undefined),
    queryFn: () => graphApi.listRelations({ entityId: entityId as string, limit: 100 }),
    enabled: Boolean(entityId),
  });
  const relations = relationsQuery.data?.items ?? [];

  /* ---------- derived options ---------- */
  const collectionOptions = flattenTree(
    buildTree(collectionsQuery.data?.items ?? [], { compare: compareCollections }),
  ).map(({ node: collection, depth }) => ({
    value: collection.id,
    label: `${'　'.repeat(depth)}${collection.name}`,
  }));
  const documentOptions = (documentsQuery.data?.items ?? []).map((document) => ({
    value: document.id,
    label: document.title,
  }));
  const entityOptions = useMemo(
    () =>
      entities
        .filter((item) => item.id !== entityId)
        .map((item) => ({ value: item.id, label: `${item.name}（${item.entityType}）` })),
    [entities, entityId],
  );
  const filteredEntities = useMemo(() => {
    const needle = entitySearch.trim().toLowerCase();
    return [...entities]
      .filter((item) => {
        if (!needle) return true;
        return (
          item.name.toLowerCase().includes(needle) ||
          item.entityType.toLowerCase().includes(needle) ||
          (item.aliases ?? []).some((alias) => alias.toLowerCase().includes(needle)) ||
          (item.description ?? '').toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }, [entities, entitySearch]);
  const nodeTypeCounts = useMemo(() => {
    const counts: Record<string, number> = { document: 0, entity: 0, collection: 0, tag: 0 };
    for (const item of nodes) counts[item.type] = (counts[item.type] ?? 0) + 1;
    return counts;
  }, [nodes]);
  const hasGraphFilters = Boolean(qInput.trim() || collectionFilter || documentFilter);

  /* ---------- effects ---------- */
  useEffect(() => {
    if (target?.kind === 'node' && graphQuery.data && !graphQuery.data.nodes.some((item) => item.id === target.nodeId)) {
      setTarget(null);
      setDetailOpen(false);
    }
  }, [graphQuery.data, target]);

  useEffect(() => {
    setRelationTargetId(null);
    setRelationType('');
    setRelationError(null);
  }, [entityId]);

  /* ---------- selection ---------- */
  const selectNode = (id: string): void => {
    setTarget({ kind: 'node', nodeId: id });
    if (!wideDetail) setDetailOpen(true);
  };

  const selectEntity = (id: string): void => {
    setTarget({ kind: 'entity', entityId: id });
    if (!wideDetail) setDetailOpen(true);
  };

  const closeDetail = (): void => {
    setTarget(null);
    setDetailOpen(false);
  };

  const changeView = (next: GraphView): void => {
    if (next === view) return;
    setView(next);
    closeDetail();
  };

  const clearGraphFilters = (): void => {
    setQInput('');
    setCollectionFilter(null);
    setDocumentFilter(null);
  };

  const refreshAll = (): void => {
    void graphQuery.refetch();
    void entitiesQuery.refetch();
  };

  /* ---------- relation actions ---------- */
  const handleAddRelation = async (): Promise<void> => {
    if (!entityId) return;
    if (!relationTargetId) {
      setRelationError('请选择要关联的实体。');
      return;
    }
    const trimmedType = relationType.trim();
    if (!trimmedType) {
      setRelationError('请输入关系类型，例如「属于」「影响」「依赖于」。');
      return;
    }
    setRelationBusy(true);
    setRelationError(null);
    try {
      await graphApi.createRelation({
        sourceEntityId: entityId,
        targetEntityId: relationTargetId,
        relationType: trimmedType,
        origin: 'user',
      });
      await invalidateGraphScope(queryClient);
      notifySuccess(`已添加关系「${trimmedType}」，来源与目标均保留可追溯记录。`, '关系已添加');
      setRelationTargetId(null);
      setRelationType('');
    } catch (caught) {
      setRelationError(getErrorMessage(caught, '添加关系失败，请稍后重试。'));
    } finally {
      setRelationBusy(false);
    }
  };

  const handleConfirmRelation = async (relation: Relation): Promise<void> => {
    setRelationActionBusy(relation.id);
    try {
      await graphApi.updateRelation(relation.id, { confirmed: true });
      await invalidateGraphScope(queryClient);
      notifySuccess('关系已确认为你的知识', '已确认');
    } catch (caught) {
      notifyError(caught, '确认关系失败');
    } finally {
      setRelationActionBusy(null);
    }
  };

  const handleEditRelationType = async (value: string): Promise<void> => {
    if (!editRelation) return;
    await graphApi.updateRelation(editRelation.id, { relationType: value });
    await invalidateGraphScope(queryClient);
    notifySuccess('关系类型已更新', '已保存');
  };

  const openEvidence = (relation: Relation): void => {
    const documentId = relation.evidenceDocumentId ?? relation.documentId ?? null;
    const chunkId = relation.evidenceChunkId ?? relation.chunkId ?? null;
    if (!documentId) return;
    navigate(documentPreviewPath(documentId, { tab: 'preview', chunkId }));
  };

  /* ---------- detail header helper ---------- */
  const closeButton = (
    <Tooltip label="关闭详情" withArrow>
      <ActionIcon variant="subtle" color="gray" aria-label="关闭详情" onClick={closeDetail}>
        <IconX size={18} />
      </ActionIcon>
    </Tooltip>
  );

  const renderOverview = (): ReactNode => (
    <div className="kf-graph-detail">
      <div className="kf-graph-detail-head">
        <div className="kf-graph-detail-titles">
          <div className="kf-eyebrow">图谱概览</div>
          <h2 className="kf-graph-detail-title">从一个节点开始探索</h2>
        </div>
        {wideDetail && target ? closeButton : null}
      </div>
      <p className="kf-graph-overview-text">
        点击图谱中的节点查看详情：资料节点可打开资料详情，实体节点可查看关系与证据，分类与标签节点可跳转到对应资料列表。
        拖动节点调整布局、拖动空白平移、滚轮缩放；下方「重新布局」会重置节点位置与视图。
      </p>
      <div className="kf-graph-overview-stats">
        <div>
          <span className="kf-graph-overview-num kf-tnum">{nodes.length}</span>
          <span className="kf-tiny kf-muted">当前节点</span>
        </div>
        <div>
          <span className="kf-graph-overview-num kf-tnum">{edges.length}</span>
          <span className="kf-tiny kf-muted">当前关系边</span>
        </div>
        <div>
          <span className="kf-graph-overview-num kf-tnum">{entities.length}</span>
          <span className="kf-tiny kf-muted">实体总数</span>
        </div>
      </div>
      <div className="kf-graph-legend">
        {(['document', 'entity', 'collection', 'tag'] as const).map((type) => (
          <span key={type} className="kf-graph-legend-item">
            <span className="kf-dot" style={{ background: GRAPH_NODE_COLORS[type] }} aria-hidden="true" />
            {GRAPH_NODE_TYPE_LABEL[type]}
            <span className="kf-tnum kf-muted">{nodeTypeCounts[type] ?? 0}</span>
          </span>
        ))}
      </div>
      <div className="kf-graph-overview-actions">
        <Button
          variant="light"
          leftSection={<IconGitMerge size={15} />}
          onClick={() => {
            setView('entities');
            setTarget(null);
            setDetailOpen(false);
          }}
        >
          管理实体与关系
        </Button>
        <Button
          variant="default"
          leftSection={<IconPlus size={15} />}
          onClick={() => setEntityModal({ mode: 'create' })}
        >
          新建实体
        </Button>
      </div>
      <p className="kf-tiny kf-muted" style={{ lineHeight: 1.7 }}>
        图谱由资料、AI 抽取或手动创建的实体、关系、分类与标签构成。AI 生成的关系会标记为「AI 建议」，
        需要你确认后才算正式知识；在实体管理中还可以合并重复实体、编辑或删除关系。
      </p>
    </div>
  );

  const renderEntityDetail = (): ReactNode => {
    if (!entityId) return null;
    if (!entity) {
      return (
        <div className="kf-graph-detail">
          <div className="kf-graph-detail-head">
            <div className="kf-graph-detail-titles">
              <span className="kf-pill kf-pill--amber">实体</span>
              <h2 className="kf-graph-detail-title">{node?.label ?? '实体'}</h2>
            </div>
            {wideDetail ? closeButton : null}
          </div>
          {entityLoading ? (
            <ListSkeleton rows={2} />
          ) : (
            <EmptyState
              compact
              icon={<IconTopologyStar3 size={24} stroke={1.6} />}
              title="实体详情未找到"
              description="该实体可能已被合并或删除，或者超出实体列表的加载范围。可以刷新图谱后再试。"
              action={
                <Button variant="light" size="sm" onClick={refreshAll}>
                  刷新图谱
                </Button>
              }
            />
          )}
        </div>
      );
    }
    const name = entity.name;
    return (
      <div className="kf-graph-detail" data-testid="entity-detail">
        <div className="kf-graph-detail-head">
          <div className="kf-graph-detail-titles">
            <div className="kf-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span className="kf-pill kf-pill--amber">实体</span>
              <span className="kf-pill kf-pill--gray">{entity.entityType}</span>
              {entity.origin === 'ai' && !entity.confirmed ? (
                <span className="kf-pill kf-pill--amber">AI 建议 · 待确认</span>
              ) : entity.origin === 'ai' ? (
                <span className="kf-pill kf-pill--violet">AI 提取</span>
              ) : (
                <span className="kf-pill kf-pill--jade">手动创建</span>
              )}
            </div>
            <h2 className="kf-graph-detail-title">{name}</h2>
            {node?.subtitle ? <span className="kf-tiny kf-muted">{node.subtitle}</span> : null}
          </div>
          {wideDetail ? closeButton : null}
        </div>

        <p className="kf-graph-entity-desc">
          {entity.description?.trim() ? entity.description : '这个实体暂时没有描述。可以在「编辑」中补充说明，帮助区分同名或相近概念。'}
        </p>
        {entity.aliases && entity.aliases.length > 0 ? (
          <div className="kf-graph-aliases">
            <span className="kf-tiny kf-muted">别名</span>
            <div className="kf-chip-list">
              {entity.aliases.map((alias) => (
                <span key={alias} className="kf-pill kf-pill--gray">
                  {alias}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <Group gap="sm" className="kf-graph-entity-actions">
          <Button
            size="xs"
            variant="default"
            leftSection={<IconPencil size={14} />}
            onClick={() => setEntityModal({ mode: 'edit', entity })}
            data-testid="edit-entity"
          >
            编辑
          </Button>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconGitMerge size={14} />}
            onClick={() => setMergeSource(entity)}
            data-testid="merge-entity"
          >
            合并到…
          </Button>
          <Button
            size="xs"
            variant="subtle"
            color="red"
            leftSection={<IconTrash size={14} />}
            onClick={() => setDeleteEntity(entity)}
            data-testid="delete-entity"
          >
            删除
          </Button>
        </Group>

        <section className="kf-graph-relations" aria-labelledby="entity-relations-title">
          <h3 id="entity-relations-title" className="kf-graph-section-title">
            关系
            <span className="kf-graph-count kf-tnum">{relations.length}</span>
          </h3>
          {relationsQuery.isPending ? (
            <ListSkeleton rows={2} />
          ) : relationsQuery.isError ? (
            <ErrorState compact error={relationsQuery.error} onRetry={() => void relationsQuery.refetch()} />
          ) : relations.length === 0 ? (
            <p className="kf-tiny kf-muted" style={{ lineHeight: 1.7 }}>
              这个实体还没有关系。可以在下方手动添加，或配置 AI 后重新处理相关文档，让 AI 抽取实体关系（需你确认）。
            </p>
          ) : (
            <ul className="kf-relation-list" aria-label="实体关系列表">
              {relations.map((relation) => {
                const outgoing = relation.sourceEntityId === entityId;
                const otherId = outgoing ? relation.targetEntityId : relation.sourceEntityId;
                const otherName =
                  (outgoing ? relation.targetEntityName : relation.sourceEntityName) ??
                  entities.find((item) => item.id === otherId)?.name ??
                  '未知实体';
                const evidenceText = relation.evidence ?? null;
                const evidenceDoc = relation.evidenceDocumentId ?? relation.documentId ?? null;
                const evidenceChunk = relation.evidenceChunkId ?? relation.chunkId ?? null;
                const confidence =
                  typeof relation.confidence === 'number' && Number.isFinite(relation.confidence)
                    ? Math.round(relation.confidence <= 1 ? relation.confidence * 100 : relation.confidence)
                    : null;
                const busy = relationActionBusy === relation.id;
                return (
                  <li key={relation.id} className="kf-relation-item">
                    <div className="kf-relation-direction">
                      <span className="kf-relation-arrow" aria-hidden="true">
                        {outgoing ? '→' : '←'}
                      </span>
                      <button
                        type="button"
                        className="kf-relation-entity"
                        onClick={() => selectEntity(otherId)}
                        aria-label={`查看实体「${otherName}」的详情`}
                      >
                        {otherName}
                      </button>
                      <span className="kf-pill kf-pill--amber">{relation.relationType}</span>
                    </div>
                    <div className="kf-relation-meta">
                      {relation.origin === 'ai' && !relation.confirmed ? (
                        <span className="kf-pill kf-pill--orange">AI 建议 · 待确认</span>
                      ) : relation.origin === 'ai' ? (
                        <span className="kf-pill kf-pill--violet">AI 已确认</span>
                      ) : (
                        <span className="kf-pill kf-pill--jade">手动关系</span>
                      )}
                      {confidence !== null ? (
                        <span className="kf-tiny kf-muted">AI 置信度 {confidence}%</span>
                      ) : null}
                      {relation.createdAt ? (
                        <span className="kf-tiny kf-muted" title={formatDateTime(relation.createdAt)}>
                          {formatDateTime(relation.createdAt).slice(0, 10)}
                        </span>
                      ) : null}
                    </div>
                    {evidenceText ? (
                      <blockquote className="kf-relation-evidence">“{evidenceText}”</blockquote>
                    ) : (
                      <p className="kf-tiny kf-muted kf-relation-noevidence">
                        {relation.origin === 'ai' ? 'AI 提取时未记录可展示的证据片段。' : '手动关系未关联证据片段。'}
                      </p>
                    )}
                    <div className="kf-relation-actions">
                      {evidenceDoc ? (
                        <Button
                          size="xs"
                          variant="subtle"
                          leftSection={<IconFileSearch size={14} />}
                          onClick={() => openEvidence(relation)}
                          aria-label={`查看关系证据：${evidenceDoc}`}
                        >
                          查看证据
                        </Button>
                      ) : evidenceChunk ? (
                        <span className="kf-tiny kf-muted">证据片段 {evidenceChunk.slice(0, 8)}…</span>
                      ) : null}
                      {relation.origin === 'ai' && !relation.confirmed ? (
                        <Button
                          size="xs"
                          variant="light"
                          leftSection={<IconCheck size={14} />}
                          loading={busy}
                          onClick={() => void handleConfirmRelation(relation)}
                          data-testid="confirm-relation"
                        >
                          确认
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="subtle"
                        leftSection={<IconPencil size={14} />}
                        onClick={() => setEditRelation(relation)}
                      >
                        改类型
                      </Button>
                      <Button
                        size="xs"
                        variant="subtle"
                        color="red"
                        leftSection={<IconTrash size={14} />}
                        onClick={() => setDeleteRelation(relation)}
                      >
                        删除
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="kf-add-relation">
            <h4 className="kf-add-relation-title">
              <IconLink size={15} aria-hidden="true" />
              添加关系
            </h4>
            <div className="kf-add-relation-row">
              <Select
                className="kf-add-relation-target"
                label="关联实体"
                placeholder="选择目标实体"
                data={entityOptions}
                value={relationTargetId}
                onChange={setRelationTargetId}
                searchable
                nothingFoundMessage="没有可关联的实体，请先新建"
                disabled={relationBusy}
                comboboxProps={{ withinPortal: true }}
                data-testid="relation-target"
              />
              <TextInput
                className="kf-add-relation-type"
                label="关系类型"
                placeholder="例如：属于、影响、依赖于"
                value={relationType}
                onChange={(event) => {
                  setRelationType(event.currentTarget.value);
                  if (relationError) setRelationError(null);
                }}
                disabled={relationBusy}
                maxLength={80}
                data-testid="relation-type"
              />
              <Button
                className="kf-add-relation-submit"
                onClick={() => void handleAddRelation()}
                loading={relationBusy}
                leftSection={<IconPlus size={15} />}
                data-testid="add-relation"
              >
                添加关系
              </Button>
            </div>
            <p className="kf-tiny kf-muted" style={{ marginTop: 6, lineHeight: 1.6 }}>
              手动添加的关系会立即成为正式知识（origin=user, confirmed=true）；AI 不会覆盖你确认过的关系。
            </p>
            {relationError ? (
              <Alert mt="sm" color="red" variant="light" role="alert">
                {relationError}
              </Alert>
            ) : null}
          </div>
        </section>
      </div>
    );
  };

  const renderDetail = (): ReactNode => {
    if (!target) return renderOverview();
    if (target.kind === 'entity') return renderEntityDetail();
    if (!node) {
      return (
        <div className="kf-graph-detail">
          <div className="kf-graph-detail-head">
            <div className="kf-graph-detail-titles">
              <div className="kf-eyebrow">节点详情</div>
              <h2 className="kf-graph-detail-title">节点已不在当前图谱中</h2>
            </div>
            {wideDetail ? closeButton : null}
          </div>
          <EmptyState
            compact
            icon={<IconTopologyStar3 size={24} stroke={1.6} />}
            title="节点已不存在"
            description="筛选条件或图谱数据已更新，这个节点不再显示。可以关闭详情，或调整筛选后重试。"
            action={
              <Button variant="light" size="sm" onClick={closeDetail}>
                关闭详情
              </Button>
            }
          />
        </div>
      );
    }

    const type = node.type;
    if (type === 'entity') return renderEntityDetail();
    if (type === 'document') {
      const documentId = node.documentId ?? stripNamespace(node.id);
      return (
        <div className="kf-graph-detail">
          <div className="kf-graph-detail-head">
            <div className="kf-graph-detail-titles">
              <span className="kf-pill kf-pill--jade">资料</span>
              <h2 className="kf-graph-detail-title">{node.label}</h2>
              {node.subtitle ? <span className="kf-tiny kf-muted">{node.subtitle}</span> : null}
            </div>
            {wideDetail ? closeButton : null}
          </div>
          <p className="kf-graph-overview-text">
            资料节点代表知识库中的一份资料。围绕它的边表示资料被归入的分类、拥有的标签、提及的实体，以及语义相关的其他资料。
          </p>
          <Button
            onClick={() => navigate(documentPath(documentId))}
            leftSection={<IconExternalLink size={16} />}
          >
            打开资料详情
          </Button>
          <p className="kf-tiny kf-muted" style={{ lineHeight: 1.7, marginTop: 12 }}>
            在资料详情中可查看摘要、原文预览、归类、版本与相关任务；实体关系可在「实体管理」中维护与确认。
          </p>
        </div>
      );
    }
    const isCollection = type === 'collection';
    const libraryLink = isCollection
      ? `/library?collectionId=${encodeURIComponent(node.collectionId ?? stripNamespace(node.id))}`
      : `/library?tagId=${encodeURIComponent(node.tagId ?? stripNamespace(node.id))}`;
    return (
      <div className="kf-graph-detail">
        <div className="kf-graph-detail-head">
          <div className="kf-graph-detail-titles">
            <span className={`kf-pill ${isCollection ? 'kf-pill--info' : 'kf-pill--violet'}`}>
              {GRAPH_NODE_TYPE_LABEL[type]}
            </span>
            <h2 className="kf-graph-detail-title">{node.label}</h2>
            {node.subtitle ? <span className="kf-tiny kf-muted">{node.subtitle}</span> : null}
          </div>
          {wideDetail ? closeButton : null}
        </div>
        <p className="kf-graph-overview-text">
          {isCollection
            ? '分类节点代表一个知识分类；与它相连的资料都已归入该分类。分类之间的关系表示层级。'
            : '标签节点代表一个跨分类的标签；与它相连的资料都带有这个标签。'}
        </p>
        <Group gap="sm">
          <Button component={Link} to={libraryLink} leftSection={<IconExternalLink size={16} />}>
            {isCollection ? '查看该分类的资料' : '查看该标签的资料'}
          </Button>
          {isCollection ? (
            <Button component={Link} to="/collections" variant="default" leftSection={<IconArrowRight size={15} />}>
              管理分类
            </Button>
          ) : (
            <Button component={Link} to="/tags" variant="default" leftSection={<IconArrowRight size={15} />}>
              管理标签
            </Button>
          )}
        </Group>
      </div>
    );
  };

  const detailPanel = (
    <div className="kf-graph-detail-wrap" data-testid="graph-detail">
      {renderDetail()}
    </div>
  );

  const viewToggle = (
    <div className="kf-view-switch" role="tablist" aria-label="图谱视图切换">
      <button
        type="button"
        role="tab"
        aria-selected={view === 'graph'}
        className={`kf-view-switch-btn ${view === 'graph' ? 'is-active' : ''}`}
        onClick={() => changeView('graph')}
      >
        <IconTopologyStar3 size={15} aria-hidden="true" />
        图谱视图
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'entities'}
        className={`kf-view-switch-btn ${view === 'entities' ? 'is-active' : ''}`}
        onClick={() => changeView('entities')}
      >
        <IconGitMerge size={15} aria-hidden="true" />
        实体管理
        <span className="kf-view-switch-count kf-tnum">{entities.length}</span>
      </button>
    </div>
  );

  return (
    <div className="kf-page kf-graph-page">
      <PageHeader
        eyebrow="智能洞察 · 知识图谱"
        title="知识图谱"
        description={
          <>
            以资料、实体、分类与标签为节点，展示它们之间的关系。点击节点查看详情、关系与证据；
            可以手动新建实体与关系、合并重复实体，或确认 AI 抽取的关系建议。图谱只来自真实数据，没有演示节点。
          </>
        }
        actions={
          <span className="kf-pill kf-pill--gray">
            <IconTopologyStar3 size={14} aria-hidden="true" />
            {graphQuery.data
              ? `${nodes.length} 个节点 · ${edges.length} 条关系`
              : '加载图谱中…'}
          </span>
        }
      />

      <div className="kf-graph-layout" data-side={wideDetail ? 'true' : 'false'}>
        <div className="kf-graph-main">
          <div className="kf-card kf-graph-toolbar-card">
            <div className="kf-graph-toolbar-top">
              {viewToggle}
              <span className="kf-grow" />
              <Button
                variant="light"
                size="sm"
                leftSection={<IconPlus size={15} />}
                onClick={() => setEntityModal({ mode: 'create' })}
                data-testid="new-entity"
              >
                新建实体
              </Button>
              <Tooltip label="刷新图谱与实体数据" withArrow>
                <ActionIcon
                  variant="default"
                  size="md"
                  aria-label="刷新图谱与实体数据"
                  loading={graphQuery.isFetching || entitiesQuery.isFetching}
                  onClick={refreshAll}
                >
                  <IconRefresh size={16} />
                </ActionIcon>
              </Tooltip>
            </div>

            {view === 'graph' ? (
              <div className="kf-graph-filters">
                <TextInput
                  className="kf-graph-filter-q"
                  aria-label="搜索图谱节点"
                  placeholder="搜索节点（资料标题、实体名、分类或标签）…"
                  leftSection={<IconSearch size={16} />}
                  value={qInput}
                  onChange={(event) => setQInput(event.currentTarget.value)}
                  data-testid="graph-search"
                />
                <Select
                  className="kf-graph-filter-select"
                  aria-label="按分类筛选图谱"
                  placeholder="全部分类"
                  data={collectionOptions}
                  value={collectionFilter}
                  onChange={setCollectionFilter}
                  clearable
                  searchable
                  nothingFoundMessage="没有匹配的分类"
                  comboboxProps={{ withinPortal: true }}
                />
                <Select
                  className="kf-graph-filter-select kf-graph-filter-select--wide"
                  aria-label="按资料筛选图谱"
                  placeholder="全部资料"
                  data={documentOptions}
                  value={documentFilter}
                  onChange={setDocumentFilter}
                  clearable
                  searchable
                  nothingFoundMessage="没有匹配的资料"
                  comboboxProps={{ withinPortal: true }}
                />
                <Select
                  className="kf-graph-filter-limit"
                  aria-label="节点数量上限"
                  data={[
                    { value: '60', label: '最多 60 个节点' },
                    { value: '120', label: '最多 120 个节点' },
                    { value: '200', label: '最多 200 个节点' },
                  ]}
                  value={String(limit)}
                  onChange={(value) => setLimit(value === '60' || value === '200' ? Number(value) : 120)}
                  allowDeselect={false}
                  comboboxProps={{ withinPortal: true }}
                />
                {hasGraphFilters || collectionFilter || documentFilter ? (
                  <Button variant="subtle" size="sm" color="gray" onClick={clearGraphFilters}>
                    清除筛选
                  </Button>
                ) : null}
                <Button
                  variant="default"
                  size="sm"
                  leftSection={<IconRefresh size={15} />}
                  onClick={() => setLayoutNonce((value) => value + 1)}
                  aria-label="重新布局图谱并重置视图"
                >
                  重新布局
                </Button>
              </div>
            ) : (
              <div className="kf-graph-filters">
                <TextInput
                  className="kf-graph-filter-q"
                  aria-label="搜索实体"
                  placeholder="搜索实体名称、类型、别名或描述…"
                  leftSection={<IconSearch size={16} />}
                  value={entitySearch}
                  onChange={(event) => setEntitySearch(event.currentTarget.value)}
                  data-testid="entity-search"
                />
                <span className="kf-tiny kf-muted kf-graph-entity-count">
                  共 {entities.length} 个实体
                  {entitySearch.trim() ? ` · 显示 ${filteredEntities.length} 个` : ''} ·
                  点击实体查看关系、证据与操作
                </span>
              </div>
            )}
          </div>

          {view === 'graph' ? (
            <section className="kf-graph-stage" aria-label="知识图谱">
              {graphQuery.isPending ? (
                <div className="kf-card kf-card--pad" aria-busy="true">
                  <ListSkeleton rows={4} />
                </div>
              ) : graphQuery.isError ? (
                <div className="kf-card" style={{ padding: 8 }}>
                  <ErrorState
                    error={graphQuery.error}
                    title="知识图谱加载失败"
                    onRetry={() => void graphQuery.refetch()}
                  />
                </div>
              ) : nodes.length === 0 ? (
                <div className="kf-card">
                  <EmptyState
                    icon={<IconTopologyStar3 size={28} stroke={1.6} />}
                    title={hasGraphFilters ? '当前筛选条件下没有节点' : '知识图谱尚未形成'}
                    description={
                      hasGraphFilters
                        ? '可以清除搜索词、分类或资料筛选后再查看，或者放宽节点数量上限。'
                        : entities.length > 0
                          ? '已存在实体，但当前图谱没有可显示的节点。可以刷新图谱，或在实体管理中查看已创建的实体。'
                          : '上传并处理资料后，文档、分类与标签之间的关系会出现在这里。配置对话模型后，AI 会抽取实体与关系建议（需要你确认）；也可以现在手动新建实体与关系。'
                    }
                    action={
                      hasGraphFilters ? (
                        <Button variant="light" onClick={clearGraphFilters}>
                          清除图谱筛选
                        </Button>
                      ) : (
                        <Group gap="sm">
                          <Button leftSection={<IconPlus size={16} />} onClick={() => setEntityModal({ mode: 'create' })}>
                            新建实体
                          </Button>
                          <Button component={Link} to="/library?upload=1" variant="light" leftSection={<IconCloudUpload size={16} />}>
                            上传资料
                          </Button>
                          <Button component={Link} to="/settings?tab=ai" variant="default" leftSection={<IconSettings size={16} />}>
                            配置对话模型
                          </Button>
                        </Group>
                      )
                    }
                  />
                </div>
              ) : (
                <div className="kf-card kf-graph-card">
                  <div className="kf-graph-meta">
                    <div className="kf-graph-legend">
                      {(['document', 'entity', 'collection', 'tag'] as const).map((type) => (
                        <span key={type} className="kf-graph-legend-item">
                          <span className="kf-dot" style={{ background: GRAPH_NODE_COLORS[type] }} aria-hidden="true" />
                          {GRAPH_NODE_TYPE_LABEL[type]}
                          <span className="kf-tnum kf-muted">{nodeTypeCounts[type] ?? 0}</span>
                        </span>
                      ))}
                    </div>
                    <span className="kf-tiny kf-muted kf-graph-meta-hint">
                      点击节点查看详情与证据 · 拖动节点 / 平移 / 缩放
                    </span>
                  </div>
                  {graphQuery.data?.truncated ? (
                    <Alert color="orange" variant="light" icon={<IconBulb size={17} />} mb="sm" role="status">
                      节点较多，当前显示已被截断（上限 {limit} 个节点）。可以通过搜索、分类或资料筛选缩小范围，或提高上限。
                    </Alert>
                  ) : null}
                  <GraphCanvas
                    nodes={nodes}
                    edges={edges}
                    selectedNodeId={target?.kind === 'node' ? target.nodeId : null}
                    onSelectNode={selectNode}
                    layoutNonce={layoutNonce}
                    height={isMobile ? 430 : 590}
                  />
                </div>
              )}
            </section>
          ) : (
            <section aria-label="实体管理">
              {entitiesQuery.isPending ? (
                <div className="kf-card kf-card--pad">
                  <ListSkeleton rows={5} />
                </div>
              ) : entitiesQuery.isError ? (
                <div className="kf-card" style={{ padding: 8 }}>
                  <ErrorState
                    error={entitiesQuery.error}
                    title="实体列表加载失败"
                    onRetry={() => void entitiesQuery.refetch()}
                  />
                </div>
              ) : entities.length === 0 ? (
                <div className="kf-card">
                  <EmptyState
                    icon={<IconGitMerge size={26} stroke={1.6} />}
                    title="还没有实体"
                    description="实体可以是概念、人物、组织、事件或术语。上传并配置 AI 后会自动抽取，也可以手动新建，再在图谱中与资料关联。"
                    action={
                      <Button leftSection={<IconPlus size={16} />} onClick={() => setEntityModal({ mode: 'create' })}>
                        新建第一个实体
                      </Button>
                    }
                  />
                </div>
              ) : filteredEntities.length === 0 ? (
                <div className="kf-card">
                  <EmptyState
                    icon={<IconSearch size={26} stroke={1.6} />}
                    title="没有匹配的实体"
                    description={`没有名称、类型、别名或描述包含「${entitySearch.trim()}」的实体。可以换个关键词，或清除搜索。`}
                    action={
                      <Button variant="light" onClick={() => setEntitySearch('')}>
                        清除搜索
                      </Button>
                    }
                  />
                </div>
              ) : (
                <div className="kf-card kf-entity-card">
                  <ul className="kf-entity-list" aria-label="实体列表">
                    {filteredEntities.map((item) => {
                      const active =
                        target?.kind === 'entity'
                          ? target.entityId === item.id
                          : entityId === item.id;
                      return (
                        <li key={item.id} className={`kf-entity-row ${active ? 'is-active' : ''}`}>
                          <button
                            type="button"
                            className="kf-entity-select"
                            onClick={() => selectEntity(item.id)}
                            aria-current={active ? 'true' : undefined}
                            aria-label={`查看实体「${item.name}」的详情与关系`}
                          >
                            <span className="kf-entity-main">
                              <span className="kf-entity-titleline">
                                <span className="kf-entity-name">{item.name}</span>
                                <span className="kf-pill kf-pill--amber">{item.entityType}</span>
                                {item.origin === 'ai' && !item.confirmed ? (
                                  <span className="kf-pill kf-pill--orange">AI 建议</span>
                                ) : item.origin === 'ai' ? (
                                  <span className="kf-pill kf-pill--violet">AI 提取</span>
                                ) : (
                                  <span className="kf-pill kf-pill--jade">手动创建</span>
                                )}
                              </span>
                              {item.description ? (
                                <span className="kf-entity-desc kf-clamp-2">{item.description}</span>
                              ) : null}
                              {item.aliases && item.aliases.length > 0 ? (
                                <span className="kf-entity-aliases kf-truncate">
                                  别名：{item.aliases.join('、')}
                                </span>
                              ) : null}
                            </span>
                            <IconArrowRight size={15} className="kf-entity-arrow" aria-hidden="true" />
                          </button>
                          <Menu position="bottom-end" width={168} shadow="md" withinPortal>
                            <Menu.Target>
                              <ActionIcon
                                variant="subtle"
                                color="gray"
                                size="md"
                                aria-label={`实体「${item.name}」的操作`}
                                className="kf-entity-action"
                              >
                                <IconDots size={17} />
                              </ActionIcon>
                            </Menu.Target>
                            <Menu.Dropdown>
                              <Menu.Item
                                leftSection={<IconPencil size={15} />}
                                onClick={() => setEntityModal({ mode: 'edit', entity: item })}
                              >
                                编辑实体
                              </Menu.Item>
                              <Menu.Item leftSection={<IconGitMerge size={15} />} onClick={() => setMergeSource(item)}>
                                合并到…
                              </Menu.Item>
                              <Menu.Divider />
                              <Menu.Item
                                color="red"
                                leftSection={<IconTrash size={15} />}
                                onClick={() => setDeleteEntity(item)}
                              >
                                删除实体
                              </Menu.Item>
                            </Menu.Dropdown>
                          </Menu>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </section>
          )}
        </div>

        {wideDetail ? (
          <aside className="kf-graph-side" aria-label="图谱详情">
            {detailPanel}
          </aside>
        ) : null}
      </div>

      {!wideDetail ? (
        <Drawer
          opened={detailOpen && target !== null}
          onClose={closeDetail}
          position="right"
          size={isMobile ? '100%' : 480}
          title="图谱详情"
          padding="md"
          overlayProps={{ backgroundOpacity: 0.5, blur: 2 }}
          classNames={{ body: 'kf-graph-drawer-body' }}
        >
          {detailPanel}
        </Drawer>
      ) : null}

      <EntityFormModal
        state={entityModal}
        onClose={() => setEntityModal(null)}
        onSaved={(saved, mode) => {
          if (mode === 'create') {
            setTarget({ kind: 'entity', entityId: saved.id });
            if (!wideDetail) setDetailOpen(true);
          }
        }}
      />

      <MergeEntityModal
        source={mergeSource}
        entities={entities}
        onClose={() => setMergeSource(null)}
        onMerged={(mergedIntoId) => {
          setTarget({ kind: 'entity', entityId: mergedIntoId });
          if (!wideDetail) setDetailOpen(true);
          setMergeSource(null);
        }}
      />

      <TextPromptModal
        opened={editRelation !== null}
        onClose={() => setEditRelation(null)}
        title="编辑关系类型"
        label="关系类型"
        description="修改后，这条关系会归为你的手动确认；AI 不会覆盖。"
        initialValue={editRelation?.relationType ?? ''}
        placeholder="例如：属于、影响、依赖于"
        confirmLabel="保存关系类型"
        maxLength={80}
        requiredMessage="请输入关系类型"
        onSubmit={handleEditRelationType}
        testId="relation-edit"
      />

      <ConfirmModal
        opened={deleteRelation !== null}
        onClose={() => setDeleteRelation(null)}
        title="删除关系"
        confirmLabel="删除关系"
        color="red"
        onConfirm={async () => {
          if (!deleteRelation) return;
          await graphApi.deleteRelation(deleteRelation.id);
          await invalidateGraphScope(queryClient);
          notifySuccess('关系已删除', '已删除');
        }}
      >
        <p>
          将删除关系「{deleteRelation?.sourceEntityName ?? deleteRelation?.sourceEntityId ?? '来源'} →{' '}
          {deleteRelation?.relationType ?? '关系'} →{' '}
          {deleteRelation?.targetEntityName ?? deleteRelation?.targetEntityId ?? '目标'}」。
          实体与资料本身不会被删除，相关证据引用一并解除。
        </p>
      </ConfirmModal>

      <ConfirmModal
        opened={deleteEntity !== null}
        onClose={() => setDeleteEntity(null)}
        title="删除实体"
        confirmLabel="删除实体"
        color="red"
        warning="删除实体不可恢复；如果你只是想合并重复项，请使用「合并到…」。"
        onConfirm={async () => {
          if (!deleteEntity) return;
          const deletingId = deleteEntity.id;
          const relatedNode = graphQuery.data?.nodes.find(
            (item) =>
              item.type === 'entity' && (item.entityId ?? stripNamespace(item.id)) === deletingId,
          );
          await graphApi.deleteEntity(deletingId);
          await invalidateGraphScope(queryClient);
          if (
            target?.kind === 'entity'
              ? target.entityId === deletingId
              : relatedNode && target?.kind === 'node' && target.nodeId === relatedNode.id
          ) {
            closeDetail();
          }
          notifySuccess('实体及其关系已删除', '已删除');
        }}
      >
        <p>
          将删除实体「{deleteEntity?.name ?? ''}」，以及它的提及和关系。关联的资料本身不会被删除，只是不再链接到这个实体。
        </p>
      </ConfirmModal>
    </div>
  );
}
