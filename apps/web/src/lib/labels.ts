import type {
  AiStatus,
  JobStatus,
  JobType,
  MatchedBy,
  ModelProvider,
  ModelRole,
  ProcessingStatus,
  Rating,
  SearchMode,
} from '../api/types';

export interface StatusMeta {
  label: string;
  color: string;
  description?: string;
}

export const PROCESSING_STATUS: Record<ProcessingStatus, StatusMeta> = {
  queued: { label: '排队中', color: 'gray', description: '已入库，等待解析任务开始。' },
  processing: { label: '处理中', color: 'blue', description: '正在解析文本、切分片段并生成向量。' },
  ready: { label: '已就绪', color: 'jade', description: '解析与索引已完成，可检索、可预览。' },
  partial: { label: '部分完成', color: 'orange', description: '文本已保留，但 AI 分析或向量化未全部完成。' },
  failed: { label: '处理失败', color: 'red', description: '解析失败，原件已保留，可重试或更换文件。' },
};

export const AI_STATUS: Record<AiStatus, StatusMeta> = {
  not_configured: { label: '未配置 AI', color: 'gray', description: '未配置对话模型，未执行 AI 知识提取。' },
  pending: { label: '待分析', color: 'gray', description: '等待 AI 分析任务。' },
  processing: { label: 'AI 分析中', color: 'blue', description: '正在提取摘要、知识点与关系。' },
  ready: { label: 'AI 已完成', color: 'violet', description: 'AI 知识提取已完成。' },
  failed: { label: 'AI 失败', color: 'red', description: 'AI 分析失败，可在任务中重试。' },
  skipped: { label: '未执行 AI', color: 'gray', description: '未满足 AI 分析条件（模型或外部授权），已跳过。' },
};

export const JOB_STATUS: Record<JobStatus, StatusMeta> = {
  queued: { label: '排队中', color: 'gray' },
  running: { label: '运行中', color: 'blue' },
  succeeded: { label: '已完成', color: 'jade' },
  failed: { label: '失败', color: 'red' },
  canceled: { label: '已取消', color: 'gray' },
};

export const JOB_TYPE_LABEL: Record<JobType, string> = {
  ingest: '解析入库',
  ai: 'AI 知识提取',
  embedding: '向量化',
  backup: '备份',
  maintenance: '维护',
};

export const JOB_TYPE_OPTIONS: { value: JobType; label: string }[] = (
  Object.keys(JOB_TYPE_LABEL) as JobType[]
).map((value) => ({ value, label: JOB_TYPE_LABEL[value] }));

export const JOB_STATUS_OPTIONS: { value: JobStatus; label: string }[] = (
  Object.keys(JOB_STATUS) as JobStatus[]
).map((value) => ({ value, label: JOB_STATUS[value].label }));

export const SEARCH_MODE_META: Record<SearchMode, { label: string; description: string }> = {
  keyword: {
    label: '关键词',
    description: '标题、文件名与正文片段匹配；不依赖 Embedding 模型。',
  },
  semantic: {
    label: '语义',
    description: '通过向量理解相近含义；需要可用的 Embedding 模型。',
  },
  hybrid: {
    label: '混合',
    description: '融合关键词与语义结果（RRF + 重排）；没有 Embedding 时自动退化为关键词。',
  },
};

export const MATCHED_BY_LABEL: Record<MatchedBy, string> = {
  title: '标题命中',
  keyword: '关键词命中',
  semantic: '语义命中',
  hybrid: '混合命中',
};

export const MODEL_ROLE_LABEL: Record<ModelRole, string> = {
  chat: '对话模型',
  embedding: '向量模型',
};

export const MODEL_ROLE_DESCRIPTION: Record<ModelRole, string> = {
  chat: '用于 AI 知识助手、摘要与知识提取。',
  embedding: '用于语义搜索、混合检索与相关知识推荐。',
};

export interface ProviderMeta {
  label: string;
  defaultBaseUrl: string | null;
  defaultExternal: boolean;
  requiresKey: boolean;
  hint: string;
}

export const PROVIDER_META: Record<ModelProvider, ProviderMeta> = {
  deepseek: {
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultExternal: true,
    requiresKey: true,
    hint: 'DeepSeek 官方对话 API（OpenAI 兼容）。DeepSeek 不提供 Embedding，向量模型请选其他提供方。',
  },
  'openai-compatible': {
    label: 'OpenAI 兼容',
    defaultBaseUrl: '',
    defaultExternal: true,
    requiresKey: false,
    hint: '任何 OpenAI 兼容的 Chat / Embeddings 服务。指向本机或内网服务时，请关闭「外部服务」开关。',
  },
  ollama: {
    label: 'Ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    defaultExternal: false,
    requiresKey: false,
    hint: '本机或局域网的 Ollama 服务，无需 API Key。',
  },
  local: {
    label: '本地内置',
    defaultBaseUrl: null,
    defaultExternal: false,
    requiresKey: false,
    hint: '应用内置的本地模型，无需 API Key，也不联网。',
  },
};

export const PROVIDER_OPTIONS: { value: ModelProvider; label: string }[] = (
  Object.keys(PROVIDER_META) as ModelProvider[]
).map((value) => ({ value, label: PROVIDER_META[value].label }));

export const EXTENSION_META: Record<string, { label: string; color: string }> = {
  pdf: { label: 'PDF', color: '#d95c52' },
  docx: { label: 'Word', color: '#3b76c9' },
  xlsx: { label: 'Excel', color: '#2e9a68' },
  pptx: { label: 'PPT', color: '#dd7c38' },
  txt: { label: '文本', color: '#75837f' },
  md: { label: 'Markdown', color: '#0f7b66' },
  csv: { label: 'CSV', color: '#2a9d9a' },
  png: { label: '图片', color: '#8a63d2' },
  jpg: { label: '图片', color: '#8a63d2' },
  jpeg: { label: '图片', color: '#8a63d2' },
};

export function extensionMeta(ext: string): { label: string; color: string } {
  return EXTENSION_META[ext.toLowerCase()] ?? { label: ext.toUpperCase() || '文件', color: '#75837f' };
}

/** Accepted extensions per the API contract (also used for client-side pre-checks). */
export const ALLOWED_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'markdown', 'csv', 'png', 'jpg', 'jpeg'] as const;

export const DOCUMENT_TYPE_OPTIONS = [
  { value: 'pdf', label: 'PDF' },
  { value: 'docx', label: 'Word 文档' },
  { value: 'xlsx', label: 'Excel 表格' },
  { value: 'pptx', label: 'PPT 演示' },
  { value: 'txt', label: '纯文本' },
  { value: 'md', label: 'Markdown' },
  { value: 'csv', label: 'CSV 表格' },
  { value: 'png', label: 'PNG 图片' },
  { value: 'jpg', label: 'JPG 图片' },
];

export const DOCUMENT_STATUS_OPTIONS: { value: ProcessingStatus; label: string }[] = (
  Object.keys(PROCESSING_STATUS) as ProcessingStatus[]
).map((value) => ({ value, label: PROCESSING_STATUS[value].label }));

export const SORT_OPTIONS = [
  { value: 'recent', label: '最近更新' },
  { value: 'title', label: '按标题' },
  { value: 'size', label: '按大小' },
];

export const ENTITY_TYPE_OPTIONS = ['概念', '人物', '组织', '事件', '地点', '术语', '作品', '其他'];

export const RATING_META: Record<Rating, { label: string; english: string; hint: string; color: string }> = {
  1: { label: '重来', english: 'Again', hint: '完全忘记，稍后重新学习', color: 'red' },
  2: { label: '困难', english: 'Hard', hint: '回忆吃力，缩短间隔', color: 'orange' },
  3: { label: '良好', english: 'Good', hint: '正确回忆，正常推进', color: 'jade' },
  4: { label: '简单', english: 'Easy', hint: '轻松答对，延长间隔', color: 'blue' },
};

export const QUESTION_TYPE_LABEL: Record<string, string> = {
  qa: '问答',
  definition: '定义',
  concept: '概念',
  fact: '事实',
  application: '应用',
  comparison: '比较',
  'short-answer': '简答',
  cloze: '填空',
};

export const AUDIT_ACTION_LABEL: Record<string, string> = {
  'auth.login': '登录',
  'auth.logout': '退出登录',
  'auth.setup': '首次初始化',
  'auth.password_change': '修改密码',
  'auth.change_password': '修改密码',
  'document.upload': '上传资料',
  'document.update': '更新资料信息',
  'document.delete': '移入回收站',
  'document.restore': '恢复资料',
  'document.purge': '彻底删除资料',
  'document.permanent_delete': '彻底删除资料',
  'document.process': '重新处理资料',
  'document.version_upload': '上传新版本',
  'folder.create': '新建文件夹',
  'folder.update': '编辑文件夹',
  'folder.delete': '删除文件夹',
  'collection.create': '新建分类',
  'collection.update': '编辑分类',
  'collection.delete': '删除分类',
  'tag.create': '新建标签',
  'tag.update': '编辑标签',
  'tag.delete': '删除标签',
  'taxonomy.update': '更新归类',
  'model.create': '新建模型',
  'model.update': '更新模型',
  'model.delete': '删除模型',
  'model.test': '测试模型',
  'ai.external_consent': '外部 AI 授权变更',
  'backup.create': '创建备份',
  'backup.restore': '恢复备份',
  'backup.delete': '删除备份',
  'backup.config': '更新备份配置',
  'job.retry': '重试任务',
  'job.cancel': '取消任务',
  'review.card_review': '复习卡片',
  'review.card.create': '新建卡片',
  'review.card.update': '编辑卡片',
  'review.card.delete': '删除卡片',
  'graph.entity.create': '新建实体',
  'graph.entity.update': '编辑实体',
  'graph.entity.delete': '删除实体',
  'graph.entity.merge': '合并实体',
  'graph.relation.create': '新建关系',
  'graph.relation.update': '更新关系',
  'graph.relation.delete': '删除关系',
  'search.clear_history': '清除搜索历史',
  'conversation.delete': '删除对话',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABEL[action] ?? action;
}

/** Provider/model suggestion placeholders shown in the model form. */
export const MODEL_PLACEHOLDERS: Record<ModelProvider, { chat: string; embedding: string }> = {
  deepseek: { chat: 'deepseek-chat', embedding: '—' },
  'openai-compatible': { chat: '如 gpt-4o-mini / qwen-plus', embedding: '如 text-embedding-3-small' },
  ollama: { chat: '如 qwen2.5:7b', embedding: '如 nomic-embed-text' },
  local: { chat: '—', embedding: '应用内置' },
};
