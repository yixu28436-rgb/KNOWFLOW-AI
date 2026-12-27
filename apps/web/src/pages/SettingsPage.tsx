import {
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  PasswordInput,
  Progress,
  SegmentedControl,
  Select,
  Skeleton,
  Switch,
  Table,
  Tabs,
  TextInput,
  Textarea,
  Tooltip,
} from '@mantine/core';
import {
  IconActivity,
  IconAlertTriangle,
  IconBooks,
  IconBulb,
  IconCards,
  IconCheck,
  IconClock,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconDownload,
  IconHeartbeat,
  IconHistory,
  IconInfoCircle,
  IconKey,
  IconLock,
  IconLogout,
  IconMessageCircle,
  IconMoon,
  IconPencil,
  IconPlayerStop,
  IconPlus,
  IconRefresh,
  IconRestore,
  IconRotateClockwise,
  IconSearch,
  IconServer,
  IconShieldCheck,
  IconShieldLock,
  IconSparkles,
  IconSun,
  IconTopologyStar3,
  IconTrash,
  IconUser,
} from '@tabler/icons-react';
import { useMantineColorScheme } from '@mantine/core';
import { useAuth } from '../auth/AuthContext';
import {
  backupsApi,
  jobsApi,
  modelsApi,
  settingsApi,
  systemApi,
} from '../api/endpoints';
import { getErrorMessage, isApiError } from '../api/client';
import type {
  AuditItem,
  BackupConfig,
  BackupRecord,
  JobSummary,
  LogItem,
  ModelConfig,
  ModelCreateInput,
  ModelProvider,
  ModelRole,
  ModelTestResult,
  ModelUpdateInput,
  SystemHealth,
} from '../api/types';
import { BrandMark } from '../components/BrandMark';
import { ConfirmModal } from '../components/ConfirmModal';
import { PageHeader } from '../components/PageHeader';
import { EmptyState, ErrorState, ListSkeleton } from '../components/States';
import { JobStatusBadge } from '../components/StatusBadge';
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  formatTime,
  formatUptime,
  shortHash,
} from '../lib/format';
import { hasActiveJobs, isActiveJobStatus, normalizeJobProgress } from '../lib/jobs';
import {
  AUDIT_ACTION_LABEL,
  auditActionLabel,
  JOB_STATUS_OPTIONS,
  JOB_TYPE_LABEL,
  JOB_TYPE_OPTIONS,
  MODEL_PLACEHOLDERS,
  MODEL_ROLE_DESCRIPTION,
  MODEL_ROLE_LABEL,
  PROVIDER_META,
} from '../lib/labels';
import { notifyError, notifySuccess } from '../lib/notify';
import { invalidateAiScope, invalidateKeys, QK } from '../lib/query';

type SettingsTab = 'ai' | 'backups' | 'jobs' | 'logs' | 'health' | 'account' | 'about';

const SETTINGS_TABS: { value: SettingsTab; label: string; icon: ComponentType<{ size?: number | string }> }[] = [
  { value: 'ai', label: 'AI 模型与授权', icon: IconSparkles },
  { value: 'backups', label: '备份与恢复', icon: IconDatabase },
  { value: 'jobs', label: '任务队列', icon: IconActivity },
  { value: 'logs', label: '日志与审计', icon: IconHistory },
  { value: 'health', label: '系统健康', icon: IconHeartbeat },
  { value: 'account', label: '账户与安全', icon: IconLock },
  { value: 'about', label: '关于', icon: IconInfoCircle },
];

function normalizeSettingsTab(value: string | null): SettingsTab {
  return SETTINGS_TABS.some((tab) => tab.value === value) ? (value as SettingsTab) : 'ai';
}

/* ================================================================== */
/* AI models & external consent                                        */
/* ================================================================== */

type ModelFormState =
  | { mode: 'create'; role: ModelRole; defaultIsDefault: boolean }
  | { mode: 'edit'; model: ModelConfig };

interface TestState {
  ok: boolean;
  message: string;
  latencyMs?: number;
}

const LOCAL_MODEL_ID = 'Xenova/bge-small-zh-v1.5';

function validateBaseUrl(value: string, required: boolean): string | null {
  const trimmed = value.trim();
  if (!trimmed) return required ? '请填写 Base URL' : null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'Base URL 只支持 http:// 或 https://';
    if (parsed.username || parsed.password) return 'Base URL 不能包含用户名或密码';
    if (!parsed.hostname) return 'Base URL 缺少主机名';
  } catch {
    return 'Base URL 格式不正确，例如 https://api.deepseek.com/v1';
  }
  return null;
}

function ModelFormModal({
  state,
  existingModels,
  onClose,
  onSaved,
}: {
  state: ModelFormState | null;
  existingModels: ModelConfig[];
  onClose: () => void;
  onSaved?: (model: ModelConfig) => void;
}) {
  const queryClient = useQueryClient();
  const editing = state?.mode === 'edit' ? state.model : null;
  const [role, setRole] = useState<ModelRole>('chat');
  const [provider, setProvider] = useState<ModelProvider>('deepseek');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [isExternal, setIsExternal] = useState(true);
  const [isDefault, setIsDefault] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const localExists = existingModels.some((item) => item.provider === 'local');

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'edit') {
      const current = state.model;
      setRole(current.role);
      setProvider(current.provider);
      setLabel(current.label);
      setBaseUrl(current.baseUrl ?? '');
      setModel(current.model);
      setApiKey('');
      setClearKey(false);
      setIsExternal(current.isExternal);
      setIsDefault(current.isDefault);
      setEnabled(current.enabled);
    } else {
      setRole(state.role);
      const initialProvider: ModelProvider = state.role === 'embedding' ? 'openai-compatible' : 'deepseek';
      setProvider(initialProvider);
      setLabel('');
      setBaseUrl(PROVIDER_META[initialProvider].defaultBaseUrl ?? '');
      setModel(state.role === 'embedding' ? '' : 'deepseek-chat');
      setApiKey('');
      setClearKey(false);
      setIsExternal(PROVIDER_META[initialProvider].defaultExternal);
      setIsDefault(state.defaultIsDefault);
      setEnabled(true);
    }
    setError(null);
    setBusy(false);
  }, [state]);

  if (!state) return null;

  const providerMeta = PROVIDER_META[provider];
  const providerOptions: { value: ModelProvider; label: string }[] = [
    { value: 'deepseek', label: 'DeepSeek（对话，外部）' },
    { value: 'openai-compatible', label: 'OpenAI 兼容（对话 / 向量）' },
    { value: 'ollama', label: 'Ollama（本地 / 内网）' },
    ...(!localExists || provider === 'local'
      ? [{ value: 'local' as const, label: '本地内置（向量，无需密钥）' }]
      : []),
  ];

  const changeProvider = (next: ModelProvider): void => {
    setProvider(next);
    const meta = PROVIDER_META[next];
    setBaseUrl(meta.defaultBaseUrl ?? '');
    setIsExternal(meta.defaultExternal);
    if (next === 'deepseek') {
      setRole('chat');
      setModel((prev) => prev || 'deepseek-chat');
    } else if (next === 'local') {
      setRole('embedding');
      setModel(LOCAL_MODEL_ID);
      setApiKey('');
      setClearKey(false);
      setIsExternal(false);
    } else if (next === 'openai-compatible' && role === 'embedding') {
      setModel((prev) => (prev === 'deepseek-chat' ? '' : prev));
    }
    setError(null);
  };

  const changeRole = (next: ModelRole): void => {
    setRole(next);
    if (next === 'embedding' && provider === 'deepseek') {
      setProvider('openai-compatible');
      setBaseUrl('');
      setIsExternal(true);
      setModel('');
    } else if (next === 'chat' && provider === 'local') {
      setProvider('openai-compatible');
      setBaseUrl('');
      setIsExternal(true);
      setModel('');
    } else if (next === 'embedding' && provider === 'openai-compatible') {
      setModel((prev) => (prev === 'deepseek-chat' ? '' : prev));
    } else if (next === 'chat' && provider === 'openai-compatible') {
      setModel((prev) => (prev === '' ? '' : prev));
    }
    setError(null);
  };

  const needsKey = provider === 'deepseek' || (provider === 'openai-compatible' && isExternal);
  const keyStored = Boolean(editing?.hasApiKey);
  const requiresNewKey = needsKey && !(keyStored && !clearKey);
  const baseUrlRequired = provider === 'openai-compatible';
  const isLocal = provider === 'local';

  const submit = async (): Promise<void> => {
    const trimmedLabel = label.trim();
    const trimmedModel = model.trim();
    if (!trimmedLabel) {
      setError('请填写模型名称（用于在界面中识别）。');
      return;
    }
    if (!trimmedModel) {
      setError(isLocal ? '本地内置模型标识已固定。' : '请填写模型 ID（例如 deepseek-chat 或 gpt-4o-mini）。');
      return;
    }
    if (!isLocal) {
      const urlError = validateBaseUrl(baseUrl, baseUrlRequired);
      if (urlError) {
        setError(urlError);
        return;
      }
    }
    const keyValue = apiKey.trim();
    if (requiresNewKey && !keyValue) {
      setError(
        isLocal
          ? '本地内置模型无需 API Key。'
          : '该提供方需要 API Key。请填写密钥；密钥只会发送到后端并加密保存。',
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const normalizedBaseUrl = isLocal ? null : baseUrl.trim() || null;
      let saved: ModelConfig;
      if (editing) {
        const payload: ModelUpdateInput = {
          label: trimmedLabel,
          baseUrl: normalizedBaseUrl,
          model: isLocal ? editing.model : trimmedModel,
          isExternal: provider === 'deepseek' ? true : isLocal ? false : isExternal,
          isDefault,
          enabled,
        };
        if (keyValue) payload.apiKey = keyValue;
        else if (clearKey && editing.hasApiKey) payload.apiKey = null;
        saved = await modelsApi.update(editing.id, payload);
        notifySuccess(`模型「${saved.label}」已更新`, '已保存');
      } else {
        const payload: ModelCreateInput = {
          role,
          provider,
          label: trimmedLabel,
          baseUrl: normalizedBaseUrl,
          model: isLocal ? LOCAL_MODEL_ID : trimmedModel,
          isExternal: provider === 'deepseek' ? true : isLocal ? false : isExternal,
          isDefault,
          enabled,
        };
        if (!isLocal && keyValue) payload.apiKey = keyValue;
        saved = await modelsApi.create(payload);
        notifySuccess(`模型「${saved.label}」已创建`, '已创建');
      }
      await invalidateAiScope(queryClient);
      onSaved?.(saved);
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '保存模型失败，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  };

  const roleOptions = [
    { value: 'chat', label: '对话模型（AI 助手、摘要与知识提取）' },
    { value: 'embedding', label: '向量模型（语义搜索与相关推荐）' },
  ];

  return (
    <Modal
      opened={Boolean(state)}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={<span style={{ fontWeight: 700 }}>{editing ? '编辑模型' : '新建模型'}</span>}
      size="lg"
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
    >
      <div className="kf-stack">
        <div className="kf-model-form-grid">
          {editing ? (
            <div className="kf-inset kf-tiny" style={{ gridColumn: '1 / -1' }}>
              提供方：<strong>{providerMeta.label}</strong> · 角色：
              <strong>{MODEL_ROLE_LABEL[role]}</strong>
              {editing.isBuiltin ? ' · 应用内置模型' : ''}。提供方与角色创建后不可修改；如需切换请新建模型。
            </div>
          ) : (
            <>
              <Select
                label="角色"
                data={roleOptions}
                value={role}
                onChange={(value) => changeRole(value === 'embedding' ? 'embedding' : 'chat')}
                allowDeselect={false}
                disabled={busy}
                comboboxProps={{ withinPortal: true }}
                data-testid="model-role-select"
              />
              <Select
                label="提供方"
                data={providerOptions}
                value={provider}
                onChange={(value) => changeProvider((value as ModelProvider) ?? 'deepseek')}
                allowDeselect={false}
                disabled={busy}
                comboboxProps={{ withinPortal: true }}
                data-testid="model-provider-select"
              />
            </>
          )}
          <TextInput
            label="显示名称"
            placeholder={`例如：${providerMeta.label} ${
              role === 'chat' ? '对话模型' : '向量模型'
            }`}
            value={label}
            onChange={(event) => setLabel(event.currentTarget.value)}
            required
            maxLength={60}
            disabled={busy}
            data-testid="model-label-input"
          />
          <TextInput
            label="模型 ID"
            placeholder={MODEL_PLACEHOLDERS[provider][role]}
            value={model}
            onChange={(event) => setModel(event.currentTarget.value)}
            required
            disabled={busy || isLocal || Boolean(editing)}
            description={
              isLocal
                ? '本地内置向量模型的标识固定，无需修改。'
                : editing
                  ? '模型 ID 修改会影响后续调用；请确认服务端提供该模型。'
                  : '由提供方定义的模型名，例如 deepseek-chat、gpt-4o-mini、qwen2.5:7b。'
            }
            data-testid="model-id-input"
          />
          {!isLocal ? (
            <TextInput
              label="Base URL"
              placeholder={providerMeta.defaultBaseUrl ?? 'https://your-service/v1'}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.currentTarget.value)}
              required={baseUrlRequired}
              disabled={busy}
              description={
                baseUrlRequired
                  ? 'OpenAI 兼容服务必须填写；可指向本机或内网服务。支持 http/https，不能包含用户名或密码。'
                  : provider === 'deepseek'
                    ? '留空使用 DeepSeek 默认地址 https://api.deepseek.com/v1。'
                    : '留空使用 Ollama 默认地址 http://127.0.0.1:11434。'
              }
              data-testid="model-baseurl-input"
            />
          ) : null}
          {!isLocal ? (
            <PasswordInput
              label="API Key"
              placeholder={
                keyStored && !clearKey
                  ? '已保存密钥（掩码显示）；留空表示保持不变'
                  : needsKey
                    ? '输入 API Key'
                    : '可选；本地 / 内网服务通常无需密钥'
              }
              value={apiKey}
              onChange={(event) => setApiKey(event.currentTarget.value)}
              autoComplete="new-password"
              disabled={busy || (clearKey && keyStored)}
              description={
                keyStored
                  ? '密钥已加密保存，界面不会回显明文。输入新值可替换，或勾选下方选项清除。'
                  : provider === 'ollama'
                    ? 'Ollama 通常无需 API Key；如你的网关需要鉴权可填写。'
                    : '密钥只保存在服务器端（AES-256-GCM 加密），不会出现在页面或日志中。'
              }
              data-testid="model-apikey-input"
            />
          ) : null}
          {keyStored && !isLocal ? (
            <Checkbox
              label="清除已保存的 API Key"
              checked={clearKey}
              onChange={(event) => setClearKey(event.currentTarget.checked)}
              disabled={busy}
              description="清除后，需要外部鉴权的模型调用会失败，直到重新填写密钥。"
            />
          ) : null}
        </div>

        {provider === 'deepseek' ? (
          <div className="kf-inset kf-tiny">
            <IconBulb size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
            DeepSeek 为外部服务，调用前必须开启「外部 AI 调用授权」；DeepSeek 不提供 Embedding，向量模型请选择其他提供方。
          </div>
        ) : null}
        {isLocal ? (
          <div className="kf-inset kf-tiny">
            <IconBulb size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
            本地内置向量模型由应用提供，无需 API Key 与外部授权；模型标识固定为 {LOCAL_MODEL_ID}。
          </div>
        ) : null}

        <div className="kf-model-switches">
          <Switch
            label="外部服务（需要外部 AI 授权）"
            description={
              provider === 'deepseek'
                ? 'DeepSeek 固定为外部服务。'
                : isLocal
                  ? '本地内置模型不联网。'
                  : '指向本机或内网服务（如本地 Ollama、自建兼容服务）时请关闭；关闭后调用不需要外部授权。'
            }
            checked={provider === 'deepseek' ? true : isLocal ? false : isExternal}
            onChange={(event) => setIsExternal(event.currentTarget.checked)}
            disabled={busy || provider === 'deepseek' || isLocal}
          />
          <Switch
            label="设为该角色的默认模型"
            description="同一角色只会有一个默认模型；设为默认会自动取消其他模型的默认状态。"
            checked={isDefault}
            onChange={(event) => setIsDefault(event.currentTarget.checked)}
            disabled={busy}
          />
          <Switch
            label="启用"
            description="停用后不会用于新的 AI 调用；已有数据与密钥保留。"
            checked={enabled}
            onChange={(event) => setEnabled(event.currentTarget.checked)}
            disabled={busy}
          />
        </div>

        {error ? (
          <Alert color="red" variant="light" icon={<IconAlertTriangle size={17} />} role="alert">
            {error}
          </Alert>
        ) : null}

        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => void submit()} loading={busy} data-testid="model-submit">
            {editing ? '保存修改' : '创建模型'}
          </Button>
        </Group>
      </div>
    </Modal>
  );
}


function ModelCard({
  model,
  testing,
  testState,
  onTest,
  onSetDefault,
  onToggleEnabled,
  onEdit,
  onDelete,
}: {
  model: ModelConfig;
  testing: boolean;
  testState?: TestState;
  onTest: () => void;
  onSetDefault: () => void;
  onToggleEnabled: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const providerLabel = PROVIDER_META[model.provider]?.label ?? model.provider;
  const roleLabel = MODEL_ROLE_LABEL[model.role] ?? model.role;
  return (
    <article className="kf-card kf-model-card" data-testid="model-card" data-model-id={model.id}>
      <div className="kf-model-head">
        <span className="kf-model-icon" aria-hidden="true">
          {model.role === 'chat' ? <IconMessageCircle size={19} /> : <IconSearch size={19} />}
        </span>
        <div className="kf-grow">
          <div className="kf-model-titleline">
            <h3 className="kf-model-name">{model.label}</h3>
            {model.isDefault ? <span className="kf-pill kf-pill--jade">默认</span> : null}
            {model.isBuiltin ? <span className="kf-pill kf-pill--gray">内置</span> : null}
            {!model.enabled ? <span className="kf-pill kf-pill--gray">已停用</span> : null}
            <span className="kf-pill kf-pill--gray">{providerLabel}</span>
            {model.isExternal ? (
              <span className="kf-pill kf-pill--amber">外部服务</span>
            ) : (
              <span className="kf-pill kf-pill--jade">本地 / 内网</span>
            )}
          </div>
          <div className="kf-model-sub">
            <span className="kf-mono">{model.model}</span>
            {model.baseUrl ? <span className="kf-mono kf-truncate"> · {model.baseUrl}</span> : null}
          </div>
        </div>
      </div>
      <div className="kf-model-meta">
        <span>
          <IconKey size={13} aria-hidden="true" /> 密钥：
          {model.provider === 'local' || model.provider === 'ollama'
            ? model.hasApiKey
              ? '已保存 ••••••••'
              : model.provider === 'local'
                ? '无需密钥'
                : '未设置（通常无需）'
            : model.hasApiKey
              ? '已保存 ••••••••（不回显明文）'
              : '未设置'}
        </span>
        <span>角色：{roleLabel}</span>
        <span>更新：{formatRelativeTime(model.updatedAt)}</span>
      </div>
      {testState ? (
        <div className={`kf-model-test ${testState.ok ? 'is-ok' : 'is-error'}`} role="status">
          {testState.ok ? <IconCheck size={15} aria-hidden="true" /> : <IconAlertTriangle size={15} aria-hidden="true" />}
          <span className="kf-wrap-anywhere">
            {testState.ok ? '测试通过' : '测试失败'}：{testState.message}
            {typeof testState.latencyMs === 'number' && testState.latencyMs > 0
              ? `（${testState.latencyMs} ms）`
              : ''}
          </span>
        </div>
      ) : null}
      <div className="kf-model-actions">
        <Button
          size="xs"
          variant="light"
          leftSection={<IconActivity size={14} />}
          loading={testing}
          onClick={onTest}
          data-testid="model-test"
        >
          测试
        </Button>
        {!model.isDefault ? (
          <Button size="xs" variant="default" onClick={onSetDefault} data-testid="model-set-default">
            设为默认
          </Button>
        ) : null}
        <Button size="xs" variant="default" leftSection={<IconPencil size={14} />} onClick={onEdit}>
          编辑
        </Button>
        <Button size="xs" variant="subtle" color="gray" onClick={onToggleEnabled}>
          {model.enabled ? '停用' : '启用'}
        </Button>
        {!model.isBuiltin ? (
          <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={onDelete}>
            删除
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function ModelsPanel() {
  const queryClient = useQueryClient();
  const modelsQuery = useQuery({ queryKey: QK.models, queryFn: modelsApi.list });
  const settingsQuery = useQuery({ queryKey: QK.settings, queryFn: settingsApi.get });
  const [formState, setFormState] = useState<ModelFormState | null>(null);
  const [deleteModel, setDeleteModel] = useState<ModelConfig | null>(null);
  const [consentAction, setConsentAction] = useState<'enable' | 'disable' | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testStates, setTestStates] = useState<Record<string, TestState>>({});

  const models = modelsQuery.data?.items ?? [];
  const chatModels = models.filter((model) => model.role === 'chat');
  const embeddingModels = models.filter((model) => model.role === 'embedding');
  const chatDefault =
    chatModels.find((model) => model.isDefault && model.enabled) ??
    chatModels.find((model) => model.enabled) ??
    null;
  const embeddingDefault =
    embeddingModels.find((model) => model.isDefault && model.enabled) ??
    embeddingModels.find((model) => model.enabled) ??
    null;
  const chatConfigured = Boolean(chatDefault);
  const embeddingConfigured = Boolean(embeddingDefault);
  const consent = settingsQuery.data?.externalAiConsent ?? false;
  const consentAt = settingsQuery.data?.externalAiConsentAt ?? null;
  const needsConsent = Boolean(chatDefault?.isExternal) && !consent;

  const runTest = async (model: ModelConfig): Promise<void> => {
    setTestingId(model.id);
    setTestStates((prev) => {
      const next = { ...prev };
      delete next[model.id];
      return next;
    });
    try {
      const result: ModelTestResult = await modelsApi.test(model.id);
      setTestStates((prev) => ({ ...prev, [model.id]: result }));
    } catch (caught) {
      setTestStates((prev) => ({
        ...prev,
        [model.id]: { ok: false, message: getErrorMessage(caught, '测试失败，请稍后重试。') },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const updateModel = async (
    model: ModelConfig,
    input: Parameters<typeof modelsApi.update>[1],
    successMessage: string,
  ): Promise<void> => {
    try {
      await modelsApi.update(model.id, input);
      await invalidateAiScope(queryClient);
      notifySuccess(successMessage, model.label);
    } catch (caught) {
      notifyError(caught, '更新模型失败');
    }
  };

  const setDefault = (model: ModelConfig): Promise<void> =>
    updateModel(model, { isDefault: true }, `已将「${model.label}」设为默认${MODEL_ROLE_LABEL[model.role]}`);

  const toggleEnabled = (model: ModelConfig): Promise<void> =>
    updateModel(
      model,
      { enabled: !model.enabled },
      model.enabled ? `已停用模型「${model.label}」` : `已启用模型「${model.label}」`,
    );

  const handleConsent = async (): Promise<void> => {
    if (!consentAction) return;
    const enabling = consentAction === 'enable';
    await settingsApi.update({ externalAiConsent: enabling });
    await invalidateAiScope(queryClient);
    notifySuccess(
      enabling
        ? '已开启外部 AI 调用授权，并记录授权时间；授权与撤销都会写入审计日志。'
        : '已撤销外部 AI 调用授权；之后不会再发起新的外部调用。',
      enabling ? '外部 AI 已授权' : '外部 AI 授权已撤销',
    );
  };

  const createModel = (role: ModelRole): void => {
    const sameRole = models.filter((model) => model.role === role);
    setFormState({
      mode: 'create',
      role,
      defaultIsDefault: role === 'chat' ? chatModels.length === 0 : embeddingModels.length === 0,
    });
    void sameRole;
  };

  return (
    <div className="kf-settings-panel">
      {/* Consent card */}
      <section className="kf-card kf-consent-card" aria-labelledby="consent-title">
        <div className="kf-consent-main">
          <span className={`kf-consent-icon ${consent ? 'is-on' : ''}`} aria-hidden="true">
            <IconShieldLock size={22} />
          </span>
          <div className="kf-grow">
            <div className="kf-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2 id="consent-title" className="kf-settings-section-title" style={{ margin: 0 }}>
                外部 AI 调用授权
              </h2>
              <span className={`kf-pill ${consent ? 'kf-pill--jade' : 'kf-pill--gray'}`}>
                {consent ? '已授权' : '未授权'}
              </span>
            </div>
            <p className="kf-settings-lede">
              外部 AI 默认关闭。只有你明确授权后，KnowFlow 才会调用外部服务商（如 DeepSeek、OpenAI 兼容服务）的模型。
              本机 Ollama 与本地内置模型不需要此授权。
            </p>
            <ul className="kf-consent-points">
              <li>
                <strong>只发送文本片段：</strong>发送检索到的片段与你输入的问题，绝不发送原始文件（PDF、Word、图片等）。
              </li>
              <li>
                <strong>可能产生费用：</strong>外部服务商可能按调用量收费，请自行确认价格与隐私政策。
              </li>
              <li>
                <strong>可随时撤销：</strong>撤销后立即停止发起新的外部调用；已保存的密钥不会被删除，本地模型不受影响。
              </li>
              <li>
                <strong>审计留痕：</strong>授权与撤销都会写入操作审计日志（不包含资料正文与密钥）。
              </li>
            </ul>
            <div className="kf-consent-status">
              <span>当前状态：{consent ? '允许调用外部模型' : '禁止调用外部模型'}</span>
              {consentAt ? <span>授权时间：{formatDateTime(consentAt)}</span> : null}
              {consent && !chatConfigured ? <span>提示：尚未配置对话模型</span> : null}
            </div>
          </div>
          <Button
            color={consent ? 'orange' : 'jade'}
            variant={consent ? 'light' : 'filled'}
            leftSection={consent ? <IconShieldLock size={16} /> : <IconShieldCheck size={16} />}
            onClick={() => setConsentAction(consent ? 'disable' : 'enable')}
            data-testid="consent-toggle"
          >
            {consent ? '撤销外部授权' : '授权外部 AI 调用'}
          </Button>
        </div>
      </section>

      {modelsQuery.isPending ? (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={3} />
        </div>
      ) : modelsQuery.isError ? (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState error={modelsQuery.error} title="模型配置加载失败" onRetry={() => void modelsQuery.refetch()} />
        </div>
      ) : (
        <>
          <div className="kf-settings-hints">
            {!chatConfigured ? (
              <Alert color="blue" variant="light" icon={<IconSparkles size={18} />} title="尚未配置对话模型">
                <div className="kf-between kf-settings-hint-row">
                  <span>
                    AI 知识助手、自动摘要、知识卡片与实体提取需要可用的对话模型。可添加 DeepSeek、OpenAI 兼容服务或本机 Ollama。
                  </span>
                  <Button size="xs" variant="light" color="blue" onClick={() => createModel('chat')} leftSection={<IconPlus size={14} />}>
                    新建对话模型
                  </Button>
                </div>
              </Alert>
            ) : null}
            {!embeddingConfigured ? (
              <Alert color="blue" variant="light" icon={<IconSearch size={18} />} title="未配置 Embedding 模型">
                <div className="kf-between kf-settings-hint-row">
                  <span>
                    语义搜索不可用，混合检索会退化为关键词检索，相关知识推荐也不可用。可使用本地内置向量模型（如可用）、Ollama 或 OpenAI 兼容的
                    Embedding 服务。
                  </span>
                  <Button size="xs" variant="light" color="blue" onClick={() => createModel('embedding')} leftSection={<IconPlus size={14} />}>
                    新建向量模型
                  </Button>
                </div>
              </Alert>
            ) : null}
            {needsConsent ? (
              <Alert color="orange" variant="light" icon={<IconShieldLock size={18} />} title="外部 AI 调用尚未授权">
                <div className="kf-between kf-settings-hint-row">
                  <span>
                    当前默认对话模型「{chatDefault?.label}」是外部服务，但外部 AI 授权尚未开启，AI 助手与外部模型测试会被拒绝（403
                    EXTERNAL_AI_CONSENT_REQUIRED）。请在页面上方开启授权。
                  </span>
                  <Button size="xs" variant="light" color="orange" onClick={() => setConsentAction('enable')}>
                    去授权
                  </Button>
                </div>
              </Alert>
            ) : null}
          </div>

          <section className="kf-card kf-card--pad" aria-labelledby="models-title">
            <div className="kf-between" style={{ marginBottom: 4 }}>
              <div>
                <h2 id="models-title" className="kf-settings-section-title">
                  AI 模型
                </h2>
                <p className="kf-settings-lede" style={{ marginBottom: 0 }}>
                  为对话与向量两种角色分别配置模型。每种角色有一个默认模型；API Key 只保存在服务器端并加密存储，界面仅显示是否已保存。
                </p>
              </div>
              <Button
                leftSection={<IconPlus size={16} />}
                onClick={() => setFormState({ mode: 'create', role: 'chat', defaultIsDefault: chatModels.length === 0 })}
                data-testid="model-add"
              >
                新建模型
              </Button>
            </div>

            <div className="kf-model-group">
              <div className="kf-model-group-head">
                <h3 className="kf-model-group-title">
                  <IconMessageCircle size={16} aria-hidden="true" />
                  对话模型
                  <span className="kf-pill kf-pill--gray kf-tnum">{chatModels.length}</span>
                </h3>
                <span className="kf-tiny kf-muted">{MODEL_ROLE_DESCRIPTION.chat}</span>
              </div>
              {chatModels.length === 0 ? (
                <EmptyState
                  compact
                  icon={<IconMessageCircle size={24} stroke={1.6} />}
                  title="还没有对话模型"
                  description="添加 DeepSeek、OpenAI 兼容服务或本机 Ollama 后，AI 知识助手与 AI 知识提取才能工作。没有模型时，资料管理、关键词搜索、手动卡片与图谱维护仍可使用。"
                  action={
                    <Button size="sm" leftSection={<IconPlus size={15} />} onClick={() => createModel('chat')}>
                      新建对话模型
                    </Button>
                  }
                />
              ) : (
                <div className="kf-model-list">
                  {chatModels.map((model) => (
                    <ModelCard
                      key={model.id}
                      model={model}
                      testing={testingId === model.id}
                      testState={testStates[model.id]}
                      onTest={() => void runTest(model)}
                      onSetDefault={() => void setDefault(model)}
                      onToggleEnabled={() => void toggleEnabled(model)}
                      onEdit={() => setFormState({ mode: 'edit', model })}
                      onDelete={() => setDeleteModel(model)}
                    />
                  ))}
                </div>
              )}
            </div>

            <div className="kf-model-group">
              <div className="kf-model-group-head">
                <h3 className="kf-model-group-title">
                  <IconSearch size={16} aria-hidden="true" />
                  向量模型（Embedding）
                  <span className="kf-pill kf-pill--gray kf-tnum">{embeddingModels.length}</span>
                </h3>
                <span className="kf-tiny kf-muted">{MODEL_ROLE_DESCRIPTION.embedding}</span>
              </div>
              {embeddingModels.length === 0 ? (
                <EmptyState
                  compact
                  icon={<IconSearch size={24} stroke={1.6} />}
                  title="还没有 Embedding 模型"
                  description="没有 Embedding 模型时，语义搜索不可用，混合检索会退化为关键词检索，AI 提取也不会生成向量。可以使用本地内置模型、Ollama 或 OpenAI 兼容的 Embedding 服务。"
                  action={
                    <Button size="sm" leftSection={<IconPlus size={15} />} onClick={() => createModel('embedding')}>
                      新建向量模型
                    </Button>
                  }
                />
              ) : (
                <div className="kf-model-list">
                  {embeddingModels.map((model) => (
                    <ModelCard
                      key={model.id}
                      model={model}
                      testing={testingId === model.id}
                      testState={testStates[model.id]}
                      onTest={() => void runTest(model)}
                      onSetDefault={() => void setDefault(model)}
                      onToggleEnabled={() => void toggleEnabled(model)}
                      onEdit={() => setFormState({ mode: 'edit', model })}
                      onDelete={() => setDeleteModel(model)}
                    />
                  ))}
                </div>
              )}
            </div>

            <div className="kf-inset kf-settings-help">
              <div className="kf-row" style={{ gap: 7, marginBottom: 4 }}>
                <IconBulb size={15} aria-hidden="true" />
                <strong className="kf-small">配置提示</strong>
              </div>
              <ul>
                <li>
                  <strong>DeepSeek</strong> 只提供对话模型；向量模型请使用 Ollama、OpenAI 兼容服务或本地内置模型。
                </li>
                <li>
                  <strong>Ollama</strong> 与<strong>本地内置</strong>默认属于本地/内网服务，无需外部授权与 API Key。
                </li>
                <li>
                  <strong>OpenAI 兼容</strong>服务若指向本机或内网，请关闭「外部服务」开关；指向公网服务时需开启外部授权并填写 API Key。
                </li>
                <li>
                  测试按钮会发起一次真实的极小模型调用：对话模型发送简短测试消息，向量模型生成测试向量。测试失败不会保存任何错误配置。
                </li>
                <li>修改密钥后，旧的密文会被覆盖；密钥不会回显，也不会写入日志或备份之外的位置。</li>
              </ul>
            </div>
          </section>
        </>
      )}

      <ModelFormModal
        state={formState}
        existingModels={models}
        onClose={() => setFormState(null)}
      />

      <ConfirmModal
        opened={deleteModel !== null}
        onClose={() => setDeleteModel(null)}
        title="删除模型"
        confirmLabel="删除模型"
        color="red"
        warning="删除模型配置后，使用该模型的 AI 功能会停止工作；已保存的密钥密文也会被移除。资料与卡片不受影响。"
        onConfirm={async () => {
          if (!deleteModel) return;
          await modelsApi.remove(deleteModel.id);
          await invalidateAiScope(queryClient);
          notifySuccess(`模型「${deleteModel.label}」已删除`, '已删除');
        }}
      >
        <p>
          将删除模型「{deleteModel?.label ?? ''}」（{deleteModel ? (PROVIDER_META[deleteModel.provider]?.label ?? deleteModel.provider) : ''} ·{' '}
          {deleteModel ? MODEL_ROLE_LABEL[deleteModel.role] : ''}）。如果它是当前默认模型，删除后该角色将没有默认模型。
        </p>
      </ConfirmModal>

      <ConfirmModal
        opened={consentAction !== null}
        onClose={() => setConsentAction(null)}
        title={consentAction === 'enable' ? '开启外部 AI 调用授权' : '撤销外部 AI 调用授权'}
        confirmLabel={consentAction === 'enable' ? '我已了解并授权' : '确认撤销授权'}
        color={consentAction === 'enable' ? 'jade' : 'orange'}
        onConfirm={handleConsent}
      >
        {consentAction === 'enable' ? (
          <div className="kf-disclosure">
            <p>
              开启后，KnowFlow 会把<strong>检索到的文本片段</strong>与你的问题发送给你配置的外部 AI 服务商（例如 DeepSeek 或 OpenAI
              兼容服务）。
            </p>
            <ul>
              <li>不会发送原始文件（PDF、Word、Excel、PPT、图片等）；</li>
              <li>外部服务商可能按调用量收取费用，请自行确认其价格与隐私政策；</li>
              <li>本机 Ollama 与本地内置模型不需要此授权，也不受此开关影响；</li>
              <li>你可以随时撤销授权；撤销后不再发起新的外部调用；</li>
              <li>本次授权会记录授权时间，并写入操作审计日志。</li>
            </ul>
          </div>
        ) : (
          <div className="kf-disclosure">
            <p>
              撤销后，使用外部服务商的所有模型（对话与向量）将无法被调用；相关 AI
              功能会返回授权错误。已保存的 API Key 不会被删除，本地模型不受影响。你可以随时重新授权。
            </p>
          </div>
        )}
      </ConfirmModal>
    </div>
  );
}

/* ================================================================== */
/* Backups                                                             */
/* ================================================================== */

function BackupStatusPill({ status }: { status: BackupRecord['status'] }) {
  const meta =
    status === 'completed'
      ? { label: '已完成', tone: 'jade' }
      : status === 'running'
        ? { label: '进行中', tone: 'info' }
        : { label: '失败', tone: 'danger' };
  return <span className={`kf-pill kf-pill--${meta.tone}`}>{meta.label}</span>;
}

function BackupsPanel() {
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);
  const [config, setConfig] = useState<BackupConfig | null>(null);
  const [configDirty, setConfigDirty] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  const backupsQuery = useQuery({
    queryKey: QK.backups,
    queryFn: backupsApi.list,
    refetchInterval: (query) =>
      query.state.data?.items.some((backup) => backup.status === 'running') ? 2000 : false,
  });
  const configQuery = useQuery({ queryKey: QK.backupConfig, queryFn: backupsApi.getConfig });

  useEffect(() => {
    if (configQuery.data && !configDirty) setConfig(configQuery.data);
  }, [configQuery.data, configDirty]);

  const backups = backupsQuery.data?.items ?? [];
  const runningCount = backups.filter((backup) => backup.status === 'running').length;
  const lastCompleted = backups.find((backup) => backup.status === 'completed') ?? null;

  const createBackup = async (): Promise<void> => {
    setCreating(true);
    try {
      const record = await backupsApi.create({ ...(note.trim() ? { note: note.trim() } : {}) });
      setNote('');
      await invalidateKeys(queryClient, [QK.backups, QK.backupConfig]);
      if (record.status === 'running') {
        notifySuccess('备份正在后台创建，列表会自动刷新。', '备份已开始');
      } else {
        notifySuccess(
          `备份已完成（${record.filename ?? '备份文件'}，${formatBytes(record.sizeBytes)}）。`,
          '备份完成',
        );
      }
    } catch (caught) {
      notifyError(caught, '创建备份失败');
    } finally {
      setCreating(false);
    }
  };

  const saveConfig = async (): Promise<void> => {
    if (!config) return;
    if (!Number.isFinite(config.intervalHours) || config.intervalHours < 1 || config.intervalHours > 168) {
      setConfigError('自动备份间隔需为 1–168 小时。');
      return;
    }
    if (!Number.isFinite(config.retentionCount) || config.retentionCount < 1 || config.retentionCount > 50) {
      setConfigError('自动备份保留数量需为 1–50 份。');
      return;
    }
    setConfigSaving(true);
    setConfigError(null);
    try {
      const updated = await backupsApi.updateConfig({
        enabled: config.enabled,
        intervalHours: Math.round(config.intervalHours),
        retentionCount: Math.round(config.retentionCount),
      });
      setConfig(updated);
      setConfigDirty(false);
      await invalidateKeys(queryClient, [QK.backupConfig, QK.backups]);
      notifySuccess('自动备份配置已保存', '已保存');
    } catch (caught) {
      setConfigError(getErrorMessage(caught, '保存自动备份配置失败，请稍后重试。'));
    } finally {
      setConfigSaving(false);
    }
  };

  const restoreBackup = async (): Promise<void> => {
    if (!restoreTarget) return;
    const targetId = restoreTarget.id;
    const result = await backupsApi.restore(targetId);
    notifySuccess(
      `已从备份恢复${result.restoredFrom ? `（${result.restoredFrom}）` : ''}。当前会话已失效，请重新登录。${
        result.preRestoreBackupId ? '恢复前快照已自动创建。' : ''
      }`,
      '恢复完成',
    );
    // Restore invalidates the server session. Do a full reload to /login so no
    // in-memory query/auth state or stale `from` route survives; the next login
    // then lands on the dashboard instead of the old settings screen.
    queryClient.clear();
    window.location.replace('/login');
  };

  return (
    <div className="kf-settings-panel">
      <Alert
        color="orange"
        variant="light"
        icon={<IconShieldLock size={18} />}
        title="备份包含全部私有数据，请妥善保管"
      >
        <div style={{ lineHeight: 1.7 }}>
          备份档案包含数据库内容（资料元数据、分类标签、卡片、复习记录、对话与引用、设置、模型配置及其加密后的 API Key）与
          <code>storage</code> 中的原件对象。它<strong>不包含</strong>加密主密钥（<code>APP_ENCRYPTION_KEY</code>）与 <code>.env</code>；
          把备份恢复到使用不同主密钥的环境后，已保存的 API Key 需要重新填写。不要把备份上传到公共位置或发送给 AI 服务商。
          恢复会使当前会话失效，需要重新登录。
        </div>
      </Alert>

      <section className="kf-card kf-card--pad" aria-labelledby="backup-manual-title">
        <div className="kf-card-head">
          <div>
            <h2 id="backup-manual-title" className="kf-settings-section-title">
              手动备份
            </h2>
            <p className="kf-settings-lede" style={{ marginBottom: 0 }}>
              为当前知识库创建一次完整备份。备份完成后会出现在下方列表，可下载、恢复或删除。
            </p>
          </div>
          <span className="kf-pill kf-pill--gray">
            <IconClock size={13} aria-hidden="true" />
            {lastCompleted
              ? `最近成功：${formatRelativeTime(lastCompleted.completedAt ?? lastCompleted.createdAt)}`
              : '还没有成功备份'}
          </span>
        </div>
        <div className="kf-backup-create">
          <TextInput
            className="kf-grow"
            aria-label="备份备注"
            placeholder="可选备注，例如：升级前备份 / 月度归档"
            value={note}
            onChange={(event) => setNote(event.currentTarget.value)}
            maxLength={200}
            disabled={creating || runningCount > 0}
            data-testid="backup-note"
          />
          <Button
            leftSection={<IconPlus size={16} />}
            onClick={() => void createBackup()}
            loading={creating}
            disabled={runningCount > 0}
            data-testid="backup-create"
          >
            立即备份
          </Button>
        </div>
        {runningCount > 0 ? (
          <p className="kf-tiny kf-muted" style={{ marginTop: 8 }}>
            有 {runningCount} 个备份正在进行，列表每 2 秒自动刷新；完成前暂不能创建新的备份。
          </p>
        ) : null}
      </section>

      <section className="kf-card kf-card--pad" aria-labelledby="backup-list-title">
        <div className="kf-card-head">
          <h2 id="backup-list-title" className="kf-settings-section-title">
            备份列表
          </h2>
          <Group gap="xs">
            <span className="kf-tiny kf-muted">共 {backups.length} 份备份</span>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={backupsQuery.isFetching && !backupsQuery.isPending}
              onClick={() => void backupsQuery.refetch()}
            >
              刷新
            </Button>
          </Group>
        </div>
        {backupsQuery.isPending ? (
          <ListSkeleton rows={3} />
        ) : backupsQuery.isError ? (
          <ErrorState compact error={backupsQuery.error} title="备份列表加载失败" onRetry={() => void backupsQuery.refetch()} />
        ) : backups.length === 0 ? (
          <EmptyState
            compact
            icon={<IconDatabase size={24} stroke={1.6} />}
            title="还没有备份"
            description="点击上方「立即备份」创建第一份备份；也可以在下方开启自动备份。"
          />
        ) : (
          <ul className="kf-backup-list" aria-label="备份列表">
            {backups.map((backup) => {
              const running = backup.status === 'running';
              const completed = backup.status === 'completed';
              return (
                <li key={backup.id} className="kf-backup-item">
                  <span className={`kf-backup-icon kf-backup-icon--${backup.status}`} aria-hidden="true">
                    {running ? <IconClock size={18} /> : backup.kind === 'auto' ? <IconHistory size={18} /> : <IconDatabase size={18} />}
                  </span>
                  <div className="kf-backup-main">
                    <div className="kf-backup-titleline">
                      <span className="kf-backup-name kf-truncate" title={backup.filename ?? undefined}>
                        {backup.filename ?? (running ? '正在生成备份…' : '未生成文件名')}
                      </span>
                      <span className={`kf-pill ${backup.kind === 'manual' ? 'kf-pill--jade' : 'kf-pill--info'}`}>
                        {backup.kind === 'manual' ? '手动' : '自动'}
                      </span>
                      <BackupStatusPill status={backup.status} />
                    </div>
                    <div className="kf-backup-meta">
                      <span>创建：{formatDateTime(backup.createdAt)}</span>
                      {backup.completedAt ? <span>完成：{formatDateTime(backup.completedAt)}</span> : null}
                      {typeof backup.sizeBytes === 'number' ? <span>大小：{formatBytes(backup.sizeBytes)}</span> : null}
                      {backup.sha256 ? (
                        <span title={backup.sha256} className="kf-mono">
                          SHA-256：{shortHash(backup.sha256, 12)}
                        </span>
                      ) : null}
                    </div>
                    {backup.note ? (
                      <div className="kf-backup-note">
                        <IconBulb size={13} aria-hidden="true" /> 备注：{backup.note}
                      </div>
                    ) : null}
                    {backup.error ? (
                      <div className="kf-backup-error" role="alert">
                        <IconAlertTriangle size={14} aria-hidden="true" />
                        <span className="kf-wrap-anywhere">{backup.error}</span>
                      </div>
                    ) : null}
                  </div>
                  <div className="kf-backup-actions">
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconDownload size={14} />}
                      disabled={!completed || !backup.filename}
                      onClick={() => {
                        if (backup.filename) triggerDownload(backupsApi.downloadUrl(backup.id));
                      }}
                      aria-label={`下载备份 ${backup.filename ?? backup.id}`}
                    >
                      下载
                    </Button>
                    <Button
                      size="xs"
                      variant="light"
                      color="orange"
                      leftSection={<IconRestore size={14} />}
                      disabled={!completed || runningCount > 0}
                      onClick={() => setRestoreTarget(backup)}
                      aria-label={`从备份 ${backup.filename ?? backup.id} 恢复`}
                    >
                      恢复
                    </Button>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="red"
                      leftSection={<IconTrash size={14} />}
                      disabled={running}
                      onClick={() => setDeleteTarget(backup)}
                      aria-label={`删除备份 ${backup.filename ?? backup.id}`}
                    >
                      删除
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="kf-card kf-card--pad" aria-labelledby="backup-auto-title">
        <div className="kf-card-head">
          <div>
            <h2 id="backup-auto-title" className="kf-settings-section-title">
              自动备份
            </h2>
            <p className="kf-settings-lede" style={{ marginBottom: 0 }}>
              由 API 内置任务队列按固定间隔自动创建备份；保留数量只作用于自动备份，手动备份永远不会被自动清理。
            </p>
          </div>
          {configQuery.data?.lastAutoBackupAt ? (
            <span className="kf-pill kf-pill--gray">
              <IconClock size={13} aria-hidden="true" />
              上次自动备份：{formatRelativeTime(configQuery.data.lastAutoBackupAt)}
            </span>
          ) : (
            <span className="kf-pill kf-pill--gray">尚未执行过自动备份</span>
          )}
        </div>
        {configQuery.isPending || !config ? (
          configQuery.isError ? (
            <ErrorState compact error={configQuery.error} title="自动备份配置加载失败" onRetry={() => void configQuery.refetch()} />
          ) : (
            <ListSkeleton rows={2} />
          )
        ) : (
          <div className="kf-backup-config">
            <Switch
              label="启用自动备份"
              description="开启后，任务队列会按下方间隔创建自动备份。"
              checked={config.enabled}
              onChange={(event) => {
                setConfig({ ...config, enabled: event.currentTarget.checked });
                setConfigDirty(true);
                setConfigError(null);
              }}
              disabled={configSaving}
              data-testid="backup-auto-enabled"
            />
            <NumberInput
              label="备份间隔（小时）"
              description="1–168 小时；例如 24 表示每天一次。"
              min={1}
              max={168}
              step={1}
              value={config.intervalHours}
              onChange={(value) => {
                setConfig({ ...config, intervalHours: typeof value === 'number' ? value : 24 });
                setConfigDirty(true);
                setConfigError(null);
              }}
              disabled={configSaving}
              data-testid="backup-interval"
            />
            <NumberInput
              label="自动备份保留数量"
              description="1–50 份；超出后自动删除最旧的自动备份，手动备份不受影响。"
              min={1}
              max={50}
              step={1}
              value={config.retentionCount}
              onChange={(value) => {
                setConfig({ ...config, retentionCount: typeof value === 'number' ? value : 7 });
                setConfigDirty(true);
                setConfigError(null);
              }}
              disabled={configSaving}
              data-testid="backup-retention"
            />
            {configError ? (
              <Alert color="red" variant="light" icon={<IconAlertTriangle size={17} />} role="alert" style={{ gridColumn: '1 / -1' }}>
                {configError}
              </Alert>
            ) : null}
            <div className="kf-backup-config-actions">
              <Button
                variant="default"
                disabled={!configDirty || configSaving}
                onClick={() => {
                  if (configQuery.data) {
                    setConfig(configQuery.data);
                    setConfigDirty(false);
                    setConfigError(null);
                  }
                }}
              >
                重置
              </Button>
              <Button
                onClick={() => void saveConfig()}
                loading={configSaving}
                disabled={!configDirty}
                data-testid="backup-config-save"
              >
                保存自动备份配置
              </Button>
            </div>
          </div>
        )}
      </section>

      <ConfirmModal
        opened={restoreTarget !== null}
        onClose={() => setRestoreTarget(null)}
        title="从备份恢复知识库"
        confirmLabel="确认恢复"
        color="red"
        requireText="RESTORE"
        requireLabel="请输入 RESTORE 以确认恢复（区分大小写）"
        requirePlaceholder="RESTORE"
        warning="恢复会覆盖当前知识库的数据库内容与文件对象（资料、分类、卡片、对话、设置与模型密钥等）。恢复前系统会自动创建一个恢复前备份；恢复完成后当前会话会失效，需要重新登录。"
        onConfirm={restoreBackup}
      >
        <div className="kf-disclosure">
          <p>
            即将从备份 <strong>{restoreTarget?.filename ?? restoreTarget?.id}</strong>（创建于{' '}
            {restoreTarget ? formatDateTime(restoreTarget.createdAt) : '—'}）恢复。
          </p>
          <ul>
            <li>当前知识库中在此备份之后新增或修改的内容会被备份中的版本覆盖；</li>
            <li>恢复前会自动创建一个「恢复前快照」备份，可在列表中下载；</li>
            <li>若备份清单、校验和或版本不兼容，服务器会拒绝恢复；</li>
            <li>备份中的 API Key 使用当时的加密主密钥保护；如果当前主密钥不同，恢复后需要重新填写 API Key。</li>
          </ul>
        </div>
      </ConfirmModal>

      <ConfirmModal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="删除备份"
        confirmLabel="删除备份"
        color="red"
        warning="删除备份文件后无法恢复。如果这是你唯一的备份，之后将无法从该时间点还原知识库。"
        onConfirm={async () => {
          if (!deleteTarget) return;
          await backupsApi.remove(deleteTarget.id);
          await invalidateKeys(queryClient, [QK.backups, QK.backupConfig]);
          notifySuccess('备份已删除', '已删除');
        }}
      >
        <p>
          将删除备份「{deleteTarget?.filename ?? deleteTarget?.id ?? ''}」（
          {deleteTarget ? (deleteTarget.kind === 'manual' ? '手动' : '自动') : ''}），包括磁盘上的备份档案与记录。
        </p>
      </ConfirmModal>
    </div>
  );
}

function triggerDownload(url: string): void {
  // Local import-free helper mirroring lib/download to avoid a circular-looking import list.
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.requestAnimationFrame(() => anchor.remove());
}

/* ================================================================== */
/* Jobs                                                                */
/* ================================================================== */

function JobsPanel() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [busyJob, setBusyJob] = useState<string | null>(null);

  const jobsQuery = useQuery({
    queryKey: ['jobs', { panel: true, status: statusFilter, type: typeFilter }],
    queryFn: () =>
      jobsApi.list({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(typeFilter ? { type: typeFilter } : {}),
        limit: 100,
      }),
    refetchInterval: (query) => (hasActiveJobs(query.state.data?.items ?? []) ? 3000 : 8000),
  });

  const jobs = jobsQuery.data?.items ?? [];
  const counts = useMemo(() => {
    const result = { queued: 0, running: 0, failed: 0, succeeded: 0, canceled: 0 };
    for (const job of jobs) result[job.status] += 1;
    return result;
  }, [jobs]);

  const invalidateJobScope = async (): Promise<void> => {
    await invalidateKeys(queryClient, [QK.jobs, QK.overview, QK.documents, QK.folders, QK.collections, QK.tags]);
    // Document details (which include a jobs tab) are keyed ['document', id]; invalidate any cached detail.
    await queryClient.invalidateQueries({ queryKey: ['document'] });
  };

  const retryJob = async (job: JobSummary): Promise<void> => {
    setBusyJob(job.id);
    try {
      await jobsApi.retry(job.id);
      notifySuccess('任务已重新加入队列，可在列表中查看进度。', '已重试');
      await invalidateJobScope();
    } catch (caught) {
      notifyError(caught, '重试任务失败');
    } finally {
      setBusyJob(null);
    }
  };

  const cancelJob = async (job: JobSummary): Promise<void> => {
    setBusyJob(job.id);
    try {
      await jobsApi.cancel(job.id);
      notifySuccess('已取消排队中的任务。', '已取消');
      await invalidateJobScope();
    } catch (caught) {
      notifyError(caught, '取消任务失败');
    } finally {
      setBusyJob(null);
    }
  };

  return (
    <div className="kf-settings-panel">
      <section className="kf-card kf-card--pad" aria-labelledby="jobs-title">
        <div className="kf-between" style={{ marginBottom: 12 }}>
          <div>
            <h2 id="jobs-title" className="kf-settings-section-title">
              处理任务
            </h2>
            <p className="kf-settings-lede" style={{ marginBottom: 0 }}>
              解析、向量化、AI 知识提取与备份都由 API 内置任务队列执行。失败任务可重试；排队中的任务可取消；运行中的任务不能直接取消。
            </p>
          </div>
          <Button
            variant="default"
            leftSection={<IconRefresh size={16} />}
            loading={jobsQuery.isFetching && !jobsQuery.isPending}
            onClick={() => {
              void jobsQuery.refetch();
              void queryClient.invalidateQueries({ queryKey: QK.overview });
            }}
          >
            刷新任务
          </Button>
        </div>

        <div className="kf-job-summary" aria-label="任务状态概览">
          <span className="kf-pill kf-pill--gray">排队 {counts.queued}</span>
          <span className="kf-pill kf-pill--info">运行中 {counts.running}</span>
          <span className={`kf-pill ${counts.failed > 0 ? 'kf-pill--danger' : 'kf-pill--gray'}`}>失败 {counts.failed}</span>
          <span className="kf-pill kf-pill--jade">已完成 {counts.succeeded}</span>
          <span className="kf-pill kf-pill--gray">已取消 {counts.canceled}</span>
          <span className="kf-tiny kf-muted kf-job-refreshed">
            {jobsQuery.dataUpdatedAt ? `更新于 ${formatTime(jobsQuery.dataUpdatedAt)} · 有活动任务时每 3 秒自动刷新` : ''}
          </span>
        </div>

        <div className="kf-jobs-filters">
          <Select
            aria-label="按任务状态筛选"
            placeholder="全部状态"
            data={JOB_STATUS_OPTIONS}
            value={statusFilter}
            onChange={setStatusFilter}
            clearable
            comboboxProps={{ withinPortal: true }}
          />
          <Select
            aria-label="按任务类型筛选"
            placeholder="全部类型"
            data={JOB_TYPE_OPTIONS}
            value={typeFilter}
            onChange={setTypeFilter}
            clearable
            comboboxProps={{ withinPortal: true }}
          />
          {(statusFilter || typeFilter) && (
            <Button
              variant="subtle"
              size="sm"
              color="gray"
              onClick={() => {
                setStatusFilter(null);
                setTypeFilter(null);
              }}
            >
              清除筛选
            </Button>
          )}
          <span className="kf-grow" />
          <span className="kf-tiny kf-muted">显示最近 {jobs.length} 条任务{statusFilter || typeFilter ? '（已筛选）' : ''}</span>
        </div>

        {jobsQuery.isPending ? (
          <ListSkeleton rows={4} />
        ) : jobsQuery.isError ? (
          <ErrorState compact error={jobsQuery.error} title="任务列表加载失败" onRetry={() => void jobsQuery.refetch()} />
        ) : jobs.length === 0 ? (
          <EmptyState
            compact
            icon={<IconActivity size={24} stroke={1.6} />}
            title={statusFilter || typeFilter ? '没有符合条件的任务' : '还没有任务记录'}
            description={
              statusFilter || typeFilter
                ? '可以清除状态或类型筛选后再查看。'
                : '上传资料、重新处理、上传新版本或创建备份后，任务会显示在这里；失败任务可以重试。'
            }
            action={
              statusFilter || typeFilter ? (
                <Button
                  variant="light"
                  size="sm"
                  onClick={() => {
                    setStatusFilter(null);
                    setTypeFilter(null);
                  }}
                >
                  清除筛选
                </Button>
              ) : (
                <Button component={Link} to="/library?upload=1" size="sm" variant="light">
                  去上传资料
                </Button>
              )
            }
          />
        ) : (
          <Table.ScrollContainer minWidth={920}>
            <Table verticalSpacing="sm" horizontalSpacing="sm" highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>类型</Table.Th>
                  <Table.Th>关联资料</Table.Th>
                  <Table.Th>状态</Table.Th>
                  <Table.Th>进度</Table.Th>
                  <Table.Th>尝试</Table.Th>
                  <Table.Th>时间</Table.Th>
                  <Table.Th>错误</Table.Th>
                  <Table.Th style={{ width: 150 }}>操作</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {jobs.map((job) => {
                  const percent = normalizeJobProgress(job.progress);
                  const active = isActiveJobStatus(job.status);
                  return (
                    <Table.Tr key={job.id} data-testid="job-row" data-job-id={job.id}>
                      <Table.Td>
                        <span className="kf-job-type">{JOB_TYPE_LABEL[job.type] ?? job.type}</span>
                      </Table.Td>
                      <Table.Td>
                        {job.documentId ? (
                          <Link to={`/library?doc=${encodeURIComponent(job.documentId)}`} className="kf-inline-link kf-small kf-truncate" title={job.documentTitle ?? job.documentId}>
                            {job.documentTitle || job.documentId.slice(0, 8)}
                          </Link>
                        ) : (
                          <span className="kf-tiny kf-muted">—</span>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <JobStatusBadge status={job.status} />
                      </Table.Td>
                      <Table.Td style={{ minWidth: 110 }}>
                        {active ? (
                          <>
                            <Progress value={percent} color={job.status === 'running' ? 'jade' : 'gray'} size="sm" radius="xl" aria-label={`任务进度 ${percent}%`} />
                            <span className="kf-tiny kf-muted kf-tnum">{percent}%</span>
                          </>
                        ) : (
                          <span className="kf-tiny kf-muted">—</span>
                        )}
                      </Table.Td>
                      <Table.Td className="kf-tnum">{job.attempts}</Table.Td>
                      <Table.Td>
                        <div className="kf-job-times">
                          <span>创建 {formatDateTime(job.createdAt)}</span>
                          {job.startedAt ? <span>开始 {formatDateTime(job.startedAt)}</span> : null}
                          {job.finishedAt ? <span>结束 {formatDateTime(job.finishedAt)}</span> : null}
                        </div>
                      </Table.Td>
                      <Table.Td style={{ maxWidth: 240 }}>
                        {job.error ? (
                          <Tooltip label={job.error} multiline w={360} withArrow>
                            <span className="kf-job-error-text kf-wrap-anywhere">{job.error}</span>
                          </Tooltip>
                        ) : (
                          <span className="kf-tiny kf-muted">—</span>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Group gap={4} wrap="nowrap">
                          {job.status === 'queued' ? (
                            <Button
                              size="xs"
                              variant="subtle"
                              color="gray"
                              leftSection={<IconPlayerStop size={14} />}
                              loading={busyJob === job.id}
                              onClick={() => void cancelJob(job)}
                              aria-label={`取消任务 ${job.id.slice(0, 8)}`}
                            >
                              取消
                            </Button>
                          ) : null}
                          {job.status === 'failed' || job.status === 'canceled' ? (
                            <Button
                              size="xs"
                              variant="light"
                              leftSection={<IconRotateClockwise size={14} />}
                              loading={busyJob === job.id}
                              onClick={() => void retryJob(job)}
                              aria-label={`重试任务 ${job.id.slice(0, 8)}`}
                            >
                              重试
                            </Button>
                          ) : null}
                          {job.documentId ? (
                            <Button
                              size="xs"
                              variant="subtle"
                              component={Link}
                              to={`/library?doc=${encodeURIComponent(job.documentId)}&tab=jobs`}
                            >
                              详情
                            </Button>
                          ) : null}
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </section>
    </div>
  );
}

/* ================================================================== */
/* Logs & audit                                                        */
/* ================================================================== */

function levelTone(level: string): string {
  const normalized = level.toLowerCase();
  if (normalized.includes('error') || normalized.includes('fatal')) return 'danger';
  if (normalized.includes('warn')) return 'amber';
  if (normalized.includes('debug')) return 'gray';
  return 'info';
}

function safeMetadata(metadata: unknown): string | null {
  if (metadata === null || metadata === undefined) return null;
  if (typeof metadata === 'string') return metadata || null;
  if (typeof metadata === 'object' && Object.keys(metadata as Record<string, unknown>).length === 0) return null;
  try {
    return JSON.stringify(metadata, null, 2);
  } catch {
    return String(metadata);
  }
}

function LogsPanel() {
  const [section, setSection] = useState<'audit' | 'logs'>('audit');
  const auditQuery = useQuery({
    queryKey: QK.audit,
    queryFn: () => systemApi.audit(100),
    refetchInterval: 30_000,
    enabled: section === 'audit',
  });
  const logsQuery = useQuery({
    queryKey: QK.logs,
    queryFn: () => systemApi.logs(200),
    refetchInterval: 15_000,
    enabled: section === 'logs',
    retry: false,
  });

  const audit = auditQuery.data?.items ?? [];
  const logs = logsQuery.data?.items ?? [];
  const logsUnavailable =
    logsQuery.isError && isApiError(logsQuery.error) && (logsQuery.error.status === 404 || logsQuery.error.code === 'NOT_FOUND');
  const auditUnavailable =
    auditQuery.isError && isApiError(auditQuery.error) && (auditQuery.error.status === 404 || auditQuery.error.code === 'NOT_FOUND');

  return (
    <div className="kf-settings-panel">
      <div className="kf-card kf-card--pad">
        <div className="kf-between kf-logs-head">
          <div>
            <h2 className="kf-settings-section-title">日志与审计</h2>
            <p className="kf-settings-lede" style={{ marginBottom: 0 }}>
              审计日志记录操作类型、对象 ID、时间与最小元数据；运行日志记录脱敏后的服务事件。两者都不会记录资料正文、提示词、API Key
              或 Cookie。运行日志可能包含内部路径或服务信息，请勿公开分享。
            </p>
          </div>
          <Group gap="sm">
            <SegmentedControl
              value={section}
              onChange={(value) => setSection(value === 'logs' ? 'logs' : 'audit')}
              data={[
                { value: 'audit', label: '操作审计' },
                { value: 'logs', label: '运行日志' },
              ]}
              aria-label="日志类型"
            />
            <Button
              variant="default"
              leftSection={<IconRefresh size={16} />}
              loading={section === 'audit' ? auditQuery.isFetching && !auditQuery.isPending : logsQuery.isFetching && !logsQuery.isPending}
              onClick={() => {
                if (section === 'audit') void auditQuery.refetch();
                else void logsQuery.refetch();
              }}
              data-testid="logs-refresh"
            >
              刷新
            </Button>
          </Group>
        </div>

        {section === 'audit' ? (
          auditQuery.isPending ? (
            <ListSkeleton rows={5} />
          ) : auditQuery.isError ? (
            auditUnavailable ? (
              <EmptyState
                compact
                icon={<IconHistory size={24} stroke={1.6} />}
                title="当前后端未提供审计日志接口"
                description="接口返回 404。升级后端或确认版本后，这里会显示最近的审计记录。"
                action={<Button size="sm" variant="light" onClick={() => void auditQuery.refetch()}>重试</Button>}
              />
            ) : (
              <ErrorState compact error={auditQuery.error} title="审计日志加载失败" onRetry={() => void auditQuery.refetch()} />
            )
          ) : audit.length === 0 ? (
            <EmptyState
              compact
              icon={<IconHistory size={24} stroke={1.6} />}
              title="还没有审计记录"
              description="登录、上传资料、修改归类、创建模型、授权外部 AI、备份与恢复等操作都会记录在这里。"
            />
          ) : (
            <>
              <div className="kf-logs-meta kf-tiny kf-muted">
                最近 {audit.length} 条审计记录 · 只记录最小元数据 · 每 30 秒自动刷新
              </div>
              <ul className="kf-audit-list" aria-label="操作审计记录">
                {audit.map((item: AuditItem) => {
                  const metadata = safeMetadata(item.metadata);
                  return (
                    <li key={item.id} className="kf-audit-item">
                      <div className="kf-audit-head">
                        <span className="kf-audit-action">{auditActionLabel(item.action)}</span>
                        <span className="kf-pill kf-pill--gray kf-mono kf-tiny">{item.action}</span>
                        <span className="kf-tiny kf-muted kf-audit-time">{formatDateTime(item.createdAt)}</span>
                      </div>
                      <div className="kf-audit-entity kf-tiny kf-muted">
                        对象：{item.entityType || '—'}
                        {item.entityId ? ` · ${item.entityId}` : ''}
                        {!AUDIT_ACTION_LABEL[item.action] ? ' · 未映射的动作' : ''}
                      </div>
                      {metadata ? (
                        <details className="kf-audit-details">
                          <summary>查看元数据</summary>
                          <pre className="kf-pre">{metadata}</pre>
                        </details>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </>
          )
        ) : logsQuery.isPending ? (
          <ListSkeleton rows={5} />
        ) : logsQuery.isError ? (
          logsUnavailable ? (
            <EmptyState
              compact
              icon={<IconActivity size={24} stroke={1.6} />}
              title="当前后端未提供运行日志接口"
              description="接口返回 404。该接口在契约中是可选的；后端提供后，这里会显示脱敏后的运行日志。"
              action={<Button size="sm" variant="light" onClick={() => void logsQuery.refetch()}>重试</Button>}
            />
          ) : (
            <ErrorState compact error={logsQuery.error} title="运行日志加载失败" onRetry={() => void logsQuery.refetch()} />
          )
        ) : logs.length === 0 ? (
          <EmptyState
            compact
            icon={<IconActivity size={24} stroke={1.6} />}
            title="暂无运行日志"
            description="服务运行、任务执行或错误发生时，脱敏后的日志行会出现在这里。"
          />
        ) : (
          <>
            <div className="kf-logs-meta kf-tiny kf-muted">
              最近 {logs.length} 条脱敏日志 · 每 15 秒自动刷新 · 不包含请求体与密钥
            </div>
            <ul className="kf-log-list" aria-label="运行日志">
              {logs.map((item: LogItem) => (
                <li key={item.id} className="kf-log-item">
                  <span className="kf-log-time kf-mono kf-tiny">{formatDateTime(item.createdAt)}</span>
                  <span className={`kf-pill kf-pill--${levelTone(item.level)} kf-log-level`}>{item.level}</span>
                  <span className="kf-log-message kf-wrap-anywhere">{item.message}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

/* ================================================================== */
/* System health                                                       */
/* ================================================================== */

function HealthPanel() {
  const healthQuery = useQuery({
    queryKey: QK.systemHealth,
    queryFn: systemApi.systemHealth,
    refetchInterval: 15_000,
  });
  const publicHealthQuery = useQuery({
    queryKey: QK.publicHealth,
    queryFn: systemApi.health,
    refetchInterval: 30_000,
    retry: false,
  });
  const settingsQuery = useQuery({ queryKey: QK.settings, queryFn: settingsApi.get, staleTime: 60_000 });

  const health: SystemHealth | undefined = healthQuery.data;

  const refresh = (): void => {
    void healthQuery.refetch();
    void publicHealthQuery.refetch();
    void settingsQuery.refetch();
  };

  return (
    <div className="kf-settings-panel">
      <div className="kf-between" style={{ marginBottom: 12 }}>
        <p className="kf-tiny kf-muted" style={{ lineHeight: 1.65, maxWidth: '72ch' }}>
          健康检查只返回运行状态与计数，不包含密钥、数据库连接串或文件内容。系统健康需要登录；公开健康接口仅返回服务与数据库状态。
          每 15 秒自动刷新。
        </p>
        <Button
          variant="default"
          leftSection={<IconRefresh size={16} />}
          loading={healthQuery.isFetching && !healthQuery.isPending}
          onClick={refresh}
          data-testid="health-refresh"
        >
          刷新
        </Button>
      </div>

      {healthQuery.isPending ? (
        <div className="kf-card kf-card--pad">
          <ListSkeleton rows={4} />
        </div>
      ) : healthQuery.isError || !health ? (
        <div className="kf-card" style={{ padding: 8 }}>
          <ErrorState error={healthQuery.error} title="系统健康检查失败" onRetry={refresh} />
        </div>
      ) : (
        <>
          <section className={`kf-card kf-health-banner ${health.status === 'ok' ? 'is-ok' : 'is-degraded'}`} aria-live="polite">
            <span className="kf-health-banner-icon" aria-hidden="true">
              {health.status === 'ok' ? <IconCheck size={22} /> : <IconAlertTriangle size={22} />}
            </span>
            <div className="kf-grow">
              <div className="kf-health-banner-title">
                {health.status === 'ok' ? '系统运行正常' : '部分服务降级'}
                <span className="kf-pill kf-pill--gray">v{health.version}</span>
              </div>
              <div className="kf-health-banner-sub">
                已运行 {formatUptime(health.uptimeSec)} · 检查时间 {formatDateTime(Date.now())}
                {publicHealthQuery.data
                  ? ` · 公开健康检查：${publicHealthQuery.data.status === 'ok' ? '正常' : '降级'}（数据库 ${
                      publicHealthQuery.data.database === 'ok' ? '正常' : '异常'
                    }）`
                  : publicHealthQuery.isError
                    ? ' · 公开健康检查不可用'
                    : ''}
              </div>
            </div>
          </section>

          <div className="kf-health-grid">
            <section className="kf-card kf-card--pad kf-health-card" aria-labelledby="health-db-title">
              <h2 id="health-db-title" className="kf-card-title">
                <span className={`kf-card-title-icon ${health.database.ok ? '' : 'is-danger'}`}>
                  <IconDatabase size={17} />
                </span>
                数据库
              </h2>
              <div className="kf-health-value">
                <span className={`kf-pill ${health.database.ok ? 'kf-pill--jade' : 'kf-pill--danger'}`}>
                  {health.database.ok ? '连接正常' : '连接异常'}
                </span>
              </div>
              <dl className="kf-health-dl">
                <div>
                  <dt>延迟</dt>
                  <dd className="kf-tnum">{health.database.latencyMs} ms</dd>
                </div>
                <div>
                  <dt>引擎</dt>
                  <dd>PostgreSQL（由 API 内部管理）</dd>
                </div>
              </dl>
            </section>

            <section className="kf-card kf-card--pad kf-health-card" aria-labelledby="health-storage-title">
              <h2 id="health-storage-title" className="kf-card-title">
                <span className={`kf-card-title-icon ${health.storage.ok ? '' : 'is-danger'}`}>
                  <IconServer size={17} />
                </span>
                存储
              </h2>
              <div className="kf-health-value">
                <span className={`kf-pill ${health.storage.ok ? 'kf-pill--jade' : 'kf-pill--danger'}`}>
                  {health.storage.ok ? '存储可用' : '存储异常'}
                </span>
                <span className="kf-pill kf-pill--gray">驱动：{health.storage.driver}</span>
              </div>
              <dl className="kf-health-dl">
                <div>
                  <dt>可写</dt>
                  <dd>{health.storage.writable ? '是' : '否'}</dd>
                </div>
                {settingsQuery.data ? (
                  <>
                    <div>
                      <dt>单文件上限</dt>
                      <dd className="kf-tnum">{settingsQuery.data.maxUploadMb} MB</dd>
                    </div>
                    <div>
                      <dt>单批文件数</dt>
                      <dd className="kf-tnum">{settingsQuery.data.maxBatchFiles}</dd>
                    </div>
                    {settingsQuery.data.dataDir ? (
                      <div>
                        <dt>数据目录</dt>
                        <dd className="kf-mono kf-tiny kf-wrap-anywhere">{settingsQuery.data.dataDir}</dd>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </dl>
            </section>

            <section className="kf-card kf-card--pad kf-health-card" aria-labelledby="health-queue-title">
              <h2 id="health-queue-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconActivity size={17} />
                </span>
                任务队列
              </h2>
              <div className="kf-health-counts">
                <div>
                  <span className="kf-health-num kf-tnum">{health.queue.queued}</span>
                  <span className="kf-tiny kf-muted">排队</span>
                </div>
                <div>
                  <span className="kf-health-num kf-tnum">{health.queue.running}</span>
                  <span className="kf-tiny kf-muted">运行中</span>
                </div>
                <div>
                  <span className={`kf-health-num kf-tnum ${health.queue.failed > 0 ? 'kf-text-danger' : ''}`}>
                    {health.queue.failed}
                  </span>
                  <span className="kf-tiny kf-muted">失败</span>
                </div>
              </div>
              <Button
                component={Link}
                to="/settings?tab=jobs"
                variant="subtle"
                size="xs"
                rightSection={<IconRestore size={13} />}
                style={{ alignSelf: 'flex-start' }}
              >
                打开任务队列
              </Button>
            </section>

            <section className="kf-card kf-card--pad kf-health-card" aria-labelledby="health-ai-title">
              <h2 id="health-ai-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconSparkles size={17} />
                </span>
                AI 配置
              </h2>
              <div className="kf-health-value">
                <span className={`kf-pill ${health.ai.chatConfigured ? 'kf-pill--jade' : 'kf-pill--amber'}`}>
                  {health.ai.chatConfigured ? '对话模型已配置' : '对话模型未配置'}
                </span>
                <span className={`kf-pill ${health.ai.embeddingConfigured ? 'kf-pill--jade' : 'kf-pill--gray'}`}>
                  {health.ai.embeddingConfigured ? '向量模型已配置' : '向量模型未配置'}
                </span>
                <span className={`kf-pill ${health.ai.externalAiConsent ? 'kf-pill--jade' : 'kf-pill--gray'}`}>
                  外部 AI {health.ai.externalAiConsent ? '已授权' : '未授权'}
                </span>
              </div>
              <p className="kf-tiny kf-muted" style={{ lineHeight: 1.65 }}>
                AI 配置不代表模型可用；请在「AI 模型与授权」中对具体模型执行测试。
              </p>
              <Button component={Link} to="/settings?tab=ai" variant="subtle" size="xs" style={{ alignSelf: 'flex-start' }}>
                管理 AI 模型
              </Button>
            </section>

            <section className="kf-card kf-card--pad kf-health-card" aria-labelledby="health-memory-title">
              <h2 id="health-memory-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconCpu size={17} />
                </span>
                内存与版本
              </h2>
              <dl className="kf-health-dl">
                <div>
                  <dt>常驻内存（RSS）</dt>
                  <dd className="kf-tnum">{formatBytes(health.memory.rssBytes)}</dd>
                </div>
                <div>
                  <dt>堆内存（Heap）</dt>
                  <dd className="kf-tnum">{formatBytes(health.memory.heapUsedBytes)}</dd>
                </div>
                <div>
                  <dt>应用版本</dt>
                  <dd className="kf-tnum">{health.version}</dd>
                </div>
                <div>
                  <dt>运行时长</dt>
                  <dd>{formatUptime(health.uptimeSec)}</dd>
                </div>
              </dl>
            </section>

            <section className="kf-card kf-card--pad kf-health-card" aria-labelledby="health-pwa-title">
              <h2 id="health-pwa-title" className="kf-card-title">
                <span className="kf-card-title-icon">
                  <IconShieldCheck size={17} />
                </span>
                客户端与 PWA
              </h2>
              <dl className="kf-health-dl">
                <div>
                  <dt>Service Worker</dt>
                  <dd>{'serviceWorker' in navigator ? '浏览器支持' : '浏览器不支持'}</dd>
                </div>
                <div>
                  <dt>当前联网状态</dt>
                  <dd>{typeof navigator === 'undefined' ? '—' : navigator.onLine ? '在线' : '离线'}</dd>
                </div>
                <div>
                  <dt>缓存策略</dt>
                  <dd>仅缓存静态应用外壳；/api 请求永不缓存</dd>
                </div>
              </dl>
              <p className="kf-tiny kf-muted" style={{ lineHeight: 1.65 }}>
                离线时已加载的应用外壳仍可打开，但列表、搜索、AI 与下载需要重新联网。
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

/* ================================================================== */
/* Account & security                                                  */
/* ================================================================== */

function AccountPanel() {
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const user = auth.user;

  const handleChangePassword = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const errors: { current?: string; next?: string; confirm?: string } = {};
    if (!currentPassword) errors.current = '请输入当前密码';
    if (newPassword.length < 10) errors.next = '新密码至少需要 10 个字符';
    if (newPassword && newPassword === currentPassword) errors.next = '新密码不能与当前密码相同';
    if (confirmPassword !== newPassword) errors.confirm = '两次输入的新密码不一致';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    setSubmitError(null);
    try {
      await auth.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFieldErrors({});
      notifySuccess('密码已修改。其他设备上的会话已失效，当前会话保持登录；后续请求会使用新的 CSRF 令牌。', '密码已修改');
    } catch (caught) {
      if (isApiError(caught) && (caught.status === 401 || caught.status === 403) && caught.code !== 'CSRF_FAILED') {
        setSubmitError(caught.message || '当前密码不正确，请重新输入。');
        setFieldErrors({ current: caught.message || '当前密码不正确' });
      } else if (isApiError(caught) && caught.status === 429) {
        setSubmitError(caught.message || '尝试次数过多，请稍后再试。');
      } else {
        setSubmitError(getErrorMessage(caught, '修改密码失败，请稍后重试。'));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    setLogoutBusy(true);
    try {
      await auth.logout();
      queryClient.clear();
      navigate('/login', { replace: true });
    } catch (caught) {
      notifyError(caught, '退出登录失败');
    } finally {
      setLogoutBusy(false);
    }
  };

  return (
    <div className="kf-settings-panel kf-account-panel">
      <section className="kf-card kf-card--pad" aria-labelledby="account-profile-title">
        <div className="kf-account-head">
          <span className="kf-account-avatar" aria-hidden="true">
            <IconUser size={26} />
          </span>
          <div className="kf-grow">
            <div className="kf-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2 id="account-profile-title" className="kf-settings-section-title" style={{ margin: 0 }}>
                {user?.username ?? '管理员'}
              </h2>
              <span className="kf-pill kf-pill--jade">{user?.role === 'owner' || user?.role === 'admin' ? '管理员' : (user?.role ?? '管理员')}</span>
              <span className="kf-pill kf-pill--gray">单用户本地部署</span>
            </div>
            <p className="kf-settings-lede" style={{ marginBottom: 0 }}>
              KnowFlow AI 为单用户自托管应用：这个账户拥有全部权限。{user?.createdAt ? `账户创建于 ${formatDateTime(user.createdAt)}。` : ''}
            </p>
          </div>
          <Button
            variant="light"
            color="red"
            leftSection={<IconLogout size={16} />}
            loading={logoutBusy}
            onClick={() => void handleLogout()}
            data-testid="account-logout"
          >
            退出登录
          </Button>
        </div>
        <div className="kf-account-meta">
          <span>
            <IconUser size={13} aria-hidden="true" /> 用户 ID：<span className="kf-mono kf-tiny">{user?.id ?? '—'}</span>
          </span>
          <span>
            <IconKey size={13} aria-hidden="true" /> 会话：HttpOnly Cookie（kf_session），默认 30 天；登出或修改密码会撤销会话。
          </span>
          <span>
            <IconShieldCheck size={13} aria-hidden="true" /> 密码：Argon2id 哈希存储；浏览器不会把密码或令牌写入 localStorage。
          </span>
        </div>
      </section>

      <div className="kf-account-grid">
        <section className="kf-card kf-card--pad" aria-labelledby="account-password-title">
          <h2 id="account-password-title" className="kf-settings-section-title">
            修改密码
          </h2>
          <p className="kf-settings-lede">
            密码至少 10 个字符。修改成功后，其他设备上的会话会被撤销，当前会话保持登录；之后请使用新密码登录。
          </p>
          <form onSubmit={(event) => void handleChangePassword(event)} noValidate data-testid="change-password-form">
            <div className="kf-account-form">
              <PasswordInput
                label="当前密码"
                placeholder="输入当前使用的密码"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => {
                  setCurrentPassword(event.currentTarget.value);
                  setFieldErrors((prev) => ({ ...prev, current: undefined }));
                  if (submitError) setSubmitError(null);
                }}
                error={fieldErrors.current}
                required
                disabled={busy}
                data-testid="current-password"
              />
              <PasswordInput
                label="新密码"
                placeholder="至少 10 个字符"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => {
                  setNewPassword(event.currentTarget.value);
                  setFieldErrors((prev) => ({ ...prev, next: undefined }));
                }}
                error={fieldErrors.next}
                description="建议混合大小写字母、数字与符号，并妥善保管。"
                required
                disabled={busy}
                data-testid="new-password"
              />
              <PasswordInput
                label="确认新密码"
                placeholder="再次输入新密码"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.currentTarget.value);
                  setFieldErrors((prev) => ({ ...prev, confirm: undefined }));
                }}
                error={fieldErrors.confirm}
                required
                disabled={busy}
                data-testid="confirm-password"
              />
              {submitError ? (
                <Alert color="red" variant="light" icon={<IconAlertTriangle size={17} />} role="alert">
                  {submitError}
                </Alert>
              ) : null}
              <Group justify="flex-end" gap="sm">
                <Button
                  variant="default"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setCurrentPassword('');
                    setNewPassword('');
                    setConfirmPassword('');
                    setFieldErrors({});
                    setSubmitError(null);
                  }}
                >
                  清空
                </Button>
                <Button type="submit" loading={busy} leftSection={<IconLock size={15} />} data-testid="change-password-submit">
                  修改密码
                </Button>
              </Group>
            </div>
          </form>
        </section>

        <div className="kf-account-side">
          <section className="kf-card kf-card--pad" aria-labelledby="account-appearance-title">
            <h2 id="account-appearance-title" className="kf-settings-section-title">
              外观主题
            </h2>
            <p className="kf-settings-lede">
              主题偏好只保存在当前浏览器（localStorage），属于界面设置，不包含账户或资料信息，也不会同步到其他设备。
            </p>
            <SegmentedControl
              fullWidth
              value={colorScheme}
              onChange={(value) => setColorScheme(value === 'dark' ? 'dark' : value === 'light' ? 'light' : 'auto')}
              data={[
                { value: 'light', label: <span className="kf-row" style={{ gap: 5, justifyContent: 'center' }}><IconSun size={15} /> 浅色</span> },
                { value: 'dark', label: <span className="kf-row" style={{ gap: 5, justifyContent: 'center' }}><IconMoon size={15} /> 深色</span> },
                { value: 'auto', label: <span className="kf-row" style={{ gap: 5, justifyContent: 'center' }}><IconDeviceDesktop size={15} /> 跟随系统</span> },
              ]}
              aria-label="外观主题"
            />
          </section>

          <section className="kf-card kf-card--pad" aria-labelledby="account-security-title">
            <h2 id="account-security-title" className="kf-settings-section-title">
              安全说明
            </h2>
            <ul className="kf-security-list">
              <li>
                <IconShieldCheck size={15} aria-hidden="true" />
                <span>会话保存在 HttpOnly、SameSite=Lax 的 Cookie 中，页面脚本无法读取。</span>
              </li>
              <li>
                <IconShieldLock size={15} aria-hidden="true" />
                <span>所有写操作需要与 status 返回一致的 X-CSRF-Token；令牌只保存在内存中，刷新后自动重新获取。</span>
              </li>
              <li>
                <IconKey size={15} aria-hidden="true" />
                <span>API Key 仅保存在服务器端并以 AES-256-GCM 加密；页面只显示是否已保存，不显示明文或密文。</span>
              </li>
              <li>
                <IconDatabase size={15} aria-hidden="true" />
                <span>Service Worker 只缓存静态应用外壳；API 响应、原文、预览、备份与 AI 会话不会被缓存。</span>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

/* ================================================================== */
/* About                                                               */
/* ================================================================== */

function AboutPanel() {
  const auth = useAuth();
  const settingsQuery = useQuery({ queryKey: QK.settings, queryFn: settingsApi.get, staleTime: 60_000 });
  const healthQuery = useQuery({ queryKey: QK.systemHealth, queryFn: systemApi.systemHealth, staleTime: 30_000 });
  const version = auth.status?.version ?? healthQuery.data?.version ?? '0.1.0';

  const features = [
    { icon: IconDatabase, title: '资料管理', desc: '多格式文件解析、文件夹、版本、回收站与重复检测；原件不可变。' },
    { icon: IconSearch, title: '检索', desc: '关键词、语义与混合检索，结果带来源定位，点击回到原文。' },
    { icon: IconSparkles, title: 'AI 知识助手', desc: '带引用的问答与多文档对比；事实与推断分开，资料不足会明确说明。' },
    { icon: IconTopologyStar3, title: '知识图谱', desc: '从资料、实体、分类与标签构建可交互图谱，支持手动维护与合并实体。' },
    { icon: IconCards, title: '学习与复习', desc: 'AI 生成或手动创建卡片，按 SM-2 间隔复习，并按分类制定复习计划。' },
    { icon: IconShieldCheck, title: '本地优先', desc: '外部 AI 默认关闭；API Key 加密保存；支持手动与自动备份、恢复。' },
  ];

  return (
    <div className="kf-settings-panel kf-about-panel">
      <section className="kf-card kf-about-hero">
        <div className="kf-about-hero-deco" aria-hidden="true" />
        <div className="kf-about-brand">
          <BrandMark size={58} title="KnowFlow AI" />
          <div>
            <div className="kf-about-kicker">Personal Knowledge Hub</div>
            <h2 className="kf-about-name">KnowFlow AI</h2>
            <div className="kf-about-version">
              版本 {version} · 个人知识中枢 · AGPL-3.0-only 开源
            </div>
          </div>
        </div>
        <p className="kf-about-desc">
          一个独立、开源的本地优先个人知识中枢：把资料管理、检索、带引用的 AI 问答、知识图谱与间隔复习放在同一个私有空间里。
          数据、密钥与索引默认只保存在你自己的服务器上，没有遥测，也不加载任何 CDN 或外部字体。
        </p>
        <div className="kf-about-tags">
          <span className="kf-pill kf-pill--jade">本地优先</span>
          <span className="kf-pill kf-pill--jade">单用户自托管</span>
          <span className="kf-pill kf-pill--jade">无遥测</span>
          <span className="kf-pill kf-pill--jade">PWA 离线外壳</span>
          <span className="kf-pill kf-pill--amber">外部 AI 默认关闭</span>
        </div>
      </section>

      <section className="kf-card kf-card--pad" aria-labelledby="about-features-title">
        <h2 id="about-features-title" className="kf-settings-section-title">
          功能一览
        </h2>
        <div className="kf-about-features">
          {features.map((feature) => {
            const Icon = feature.icon;
            return (
              <div key={feature.title} className="kf-about-feature">
                <span className="kf-about-feature-icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <div>
                  <div className="kf-about-feature-title">{feature.title}</div>
                  <p>{feature.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="kf-about-grid">
        <section className="kf-card kf-card--pad" aria-labelledby="about-runtime-title">
          <h2 id="about-runtime-title" className="kf-settings-section-title">
            运行信息
          </h2>
          <dl className="kf-about-dl">
            <div>
              <dt>应用版本</dt>
              <dd className="kf-tnum">{version}</dd>
            </div>
            <div>
              <dt>系统状态</dt>
              <dd>
                {healthQuery.data ? (
                  <span className={`kf-pill ${healthQuery.data.status === 'ok' ? 'kf-pill--jade' : 'kf-pill--amber'}`}>
                    {healthQuery.data.status === 'ok' ? '运行正常' : '部分降级'}
                  </span>
                ) : (
                  <span className="kf-tiny kf-muted">未获取</span>
                )}
              </dd>
            </div>
            <div>
              <dt>存储驱动</dt>
              <dd>{settingsQuery.data?.storageDriver ?? healthQuery.data?.storage.driver ?? '—'}</dd>
            </div>
            <div>
              <dt>单文件上限</dt>
              <dd className="kf-tnum">{settingsQuery.data ? `${settingsQuery.data.maxUploadMb} MB` : '—'}</dd>
            </div>
            <div>
              <dt>单批文件数</dt>
              <dd className="kf-tnum">{settingsQuery.data?.maxBatchFiles ?? '—'}</dd>
            </div>
            <div>
              <dt>部署方式</dt>
              <dd>单用户 · 本地 / 自托管</dd>
            </div>
          </dl>
        </section>

        <section className="kf-card kf-card--pad" aria-labelledby="about-privacy-title">
          <h2 id="about-privacy-title" className="kf-settings-section-title">
            隐私与数据
          </h2>
          <ul className="kf-security-list">
            <li>
              <IconShieldCheck size={15} aria-hidden="true" />
              <span>默认不向任何第三方发送资料。只有配置并授权外部 AI 后，才会发送检索到的文本片段与问题，不发送原件。</span>
            </li>
            <li>
              <IconDatabase size={15} aria-hidden="true" />
              <span>原始文件以内容哈希保存在本地对象存储；重命名、移动与归类只修改元数据，不修改原件。</span>
            </li>
            <li>
              <IconShieldLock size={15} aria-hidden="true" />
              <span>API Key 使用 AES-256-GCM 加密保存；前端永远拿不到密钥或密文；备份包含密文但不含主密钥。</span>
            </li>
            <li>
              <IconCards size={15} aria-hidden="true" />
              <span>PWA 只缓存静态应用外壳；离线时不会显示缓存的私有内容，重新联网后自动恢复。</span>
            </li>
          </ul>
        </section>
      </div>

      <section className="kf-card kf-card--pad kf-about-foot">
        <div className="kf-about-foot-main">
          <strong>KnowFlow AI</strong> 以 AGPL-3.0-only 许可证开源；这是一个独立项目，不依赖 DeepSeek Harness 或任何特定 AI 服务。
          需要帮助时，请查看部署文档或系统设置中的健康检查与日志。
        </div>
        <Group gap="sm">
          <Button component={Link} to="/settings?tab=health" variant="light" size="sm" leftSection={<IconHeartbeat size={15} />}>
            系统健康
          </Button>
          <Button component={Link} to="/settings?tab=backups" variant="light" size="sm" leftSection={<IconDatabase size={15} />}>
            备份与恢复
          </Button>
          <Button component={Link} to="/settings?tab=ai" variant="light" size="sm" leftSection={<IconSparkles size={15} />}>
            AI 模型配置
          </Button>
        </Group>
      </section>
    </div>
  );
}

/* ================================================================== */
/* Page                                                                */
/* ================================================================== */

function SettingsIntro() {
  return (
    <div className="kf-settings-intro">
      <span className="kf-settings-intro-item">
        <IconShieldCheck size={14} aria-hidden="true" /> API Key 仅保存在服务器端，界面只显示是否已保存
      </span>
      <span className="kf-settings-intro-item">
        <IconSparkles size={14} aria-hidden="true" /> 外部 AI 默认关闭，需显式授权
      </span>
      <span className="kf-settings-intro-item">
        <IconDatabase size={14} aria-hidden="true" /> 备份与恢复可随时导出、下载
      </span>
    </div>
  );
}

/**
 * 系统设置 — AI models & external consent, backups/restore, jobs, logs/audit,
 * health, account/password and about. Tabs are URL-driven (?tab=ai|…).
 */
export function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = normalizeSettingsTab(searchParams.get('tab'));

  const changeTab = (value: string | null): void => {
    const nextTab = normalizeSettingsTab(value);
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (nextTab === 'ai') params.delete('tab');
        else params.set('tab', nextTab);
        return params;
      },
      { replace: true },
    );
  };

  const tabIcons: Record<SettingsTab, ReactNode> = {
    ai: <IconSparkles size={15} />,
    backups: <IconDatabase size={15} />,
    jobs: <IconActivity size={15} />,
    logs: <IconHistory size={15} />,
    health: <IconHeartbeat size={15} />,
    account: <IconLock size={15} />,
    about: <IconInfoCircle size={15} />,
  };

  return (
    <div className="kf-page kf-settings-page">
      <PageHeader
        eyebrow="系统 · 系统设置"
        title="系统设置"
        description={
          <>
            管理 AI 模型与外部授权、备份恢复、任务队列、日志审计、系统健康与账户安全。
            所有配置都保存在你的服务器上；模型密钥只会在服务器端加密保存，页面不会回显。
          </>
        }
      />
      <SettingsIntro />

      <Tabs
        value={tab}
        onChange={changeTab}
        variant="default"
        className="kf-settings-tabs"
        classNames={{
          list: 'kf-settings-tabs-list',
          tab: 'kf-settings-tabs-tab',
          panel: 'kf-settings-tabs-panel',
        }}
        keepMounted={false}
      >
        <Tabs.List aria-label="设置分类">
          {SETTINGS_TABS.map((item) => (
            <Tabs.Tab key={item.value} value={item.value} leftSection={tabIcons[item.value]}>
              {item.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <div className="kf-settings-tab-body">
          <Tabs.Panel value="ai">
            <ModelsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="backups">
            <BackupsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="jobs">
            <JobsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="logs">
            <LogsPanel />
          </Tabs.Panel>
          <Tabs.Panel value="health">
            <HealthPanel />
          </Tabs.Panel>
          <Tabs.Panel value="account">
            <AccountPanel />
          </Tabs.Panel>
          <Tabs.Panel value="about">
            <AboutPanel />
          </Tabs.Panel>
        </div>
      </Tabs>
    </div>
  );
}
